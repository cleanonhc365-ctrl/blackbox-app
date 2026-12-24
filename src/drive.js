// 주행 녹화: 카메라 → 캔버스 합성(타임스탬프·속도·주소) → 분할 연속 녹화 + 충격 잠금
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Geolocation } from '@capacitor/geolocation';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { settings, QUALITY, SENS_G } from './settings.js';
import { createWriter, setLocked, getClips, usage, onClips, addMark } from './store.js';
import { toast } from './ui.js';
import { pinch } from './pinch.js';

const Geocoder = registerPlugin('Geocoder');
const Rec = registerPlugin('Rec');
// 설치된 앱에서는 휴대폰 카메라 엔진(네이티브)으로 녹화한다. 화면을 꺼도 녹화되고 표준 mp4로 바로 저장된다
const NATIVE = Capacitor.isNativePlatform();
let nat = {};             // 네이티브 엔진 상태(1초마다 갱신)
let nativeReady = false;  // 카메라 권한을 받은 뒤에만 미리보기를 연다
const Device = registerPlugin('Device');
const applyOrientation = () => { if (Capacitor.isNativePlatform()) Device.setOrientation({ mode: { '자동': 'auto', '가로': 'landscape', '세로': 'portrait' }[settings.get('orient')] || 'auto' }).catch(() => {}); };
const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const mmss = (s) => `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;

const canvas = $('cam');
const ctx = canvas.getContext('2d', { alpha: false });
const video = document.createElement('video');
video.playsInline = true; video.muted = true;

let camStream = null;      // 카메라+마이크
let canvasTrack = null;    // 캔버스 영상 트랙(녹화용)
let recording = false;
let seg = null;            // { rec, writer, meta, startedAt, lockRequested }
let prevClipId = null;     // 직전 구간(충격 시 같이 잠금)
let segTimer = null;
let gps = { lat: null, lon: null, kmh: null, addr: '', ok: false };
let lastGeo = { t: 0, lat: 0, lon: 0 };
let lastShock = 0;
let idleSince = Date.now();

const MIME = ['video/mp4;codecs=avc1,mp4a', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm']
  .find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';

/* ---------- 카메라 ---------- */
let micStream = null;      // 마이크는 따로 잡아 두어 렌즈를 바꿔도 소리가 끊기지 않게
let lensOptions = [];      // [{label, deviceId?, zoom?}]
let lensIdx = 0;

async function ensureMic() {
  if (!settings.get('mic')) { releaseMic(); return; } // 음성 OFF면 마이크를 아예 열지 않음(블루투스 음악 보호)
  if (micStream) return;
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } });
    keepMusic();
  } catch (e) { toast('마이크 권한이 없어서 소리 없이 녹화해요'); }
}
function releaseMic() {
  micStream?.getTracks().forEach((t) => t.stop());
  micStream = null;
}
let musicTimer = null;
function keepMusic() {
  if (!Capacitor.isNativePlatform()) return;
  clearInterval(musicTimer);
  const fix = () => Device.normalAudio().catch(() => {});
  fix(); setTimeout(fix, 500); setTimeout(fix, 1500);
  musicTimer = setInterval(() => { if (micStream) fix(); else clearInterval(musicTimer); }, 4000);
}

async function openVideo(opt) {
  const q = QUALITY[settings.get('quality')];
  const base = { width: { ideal: q.w }, height: { ideal: q.h }, frameRate: { ideal: 30 } };
  const video = opt?.deviceId ? { ...base, deviceId: { exact: opt.deviceId } } : { ...base, facingMode: { ideal: 'environment' } };
  const st = await navigator.mediaDevices.getUserMedia({ video });
  if (opt?.zoom) {
    const tr = st.getVideoTracks()[0];
    try { await tr.applyConstraints({ advanced: [{ zoom: opt.zoom }] }); } catch {}
  }
  return st;
}

/** 뒷면 카메라 목록(기종마다 광각·망원이 따로 보이거나, 0.6배 줌으로 보임) */
async function findLenses() {
  const list = [{ label: '기본' }];
  try {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    const back = devs.filter((d) => /back|rear|environment|후면/i.test(d.label));
    const tr = camStream?.getVideoTracks()[0];
    const curId = tr?.getSettings().deviceId;
    back.filter((d) => d.deviceId !== curId).forEach((d, i) => list.push({ label: `렌즈 ${i + 2}`, deviceId: d.deviceId }));
    const caps = tr?.getCapabilities?.();
    if (caps?.zoom && caps.zoom.min < 1) list.push({ label: `광각 ${caps.zoom.min}배`, zoom: caps.zoom.min });
  } catch {}
  lensOptions = list;
  const saved = settings.get('lens');
  lensIdx = Math.max(0, list.findIndex((o) => o.label === saved));
  $('btn-lens').classList.toggle('hidden', list.length < 2);
}

export async function startCamera() {
  if (NATIVE) {
    const p = await Rec.ensurePermissions().catch(() => ({}));
    if (!p.camera) { $('cam-msg').textContent = '카메라 권한을 허용해 주세요'; throw new Error('카메라 권한 없음'); }
    await pushOptions();
    $('cam-msg').classList.add('hidden');
    nativeReady = true;
    updatePreview();
    applyMic();
    return;
  }
  try {
    await ensureMic();
    const next = await openVideo(lensOptions[lensIdx]);
    camStream?.getTracks().forEach((t) => t.stop());
    camStream = next;
  } catch (e) {
    $('cam-msg').textContent = '카메라 권한을 허용해 주세요. (' + e.message + ')';
    throw e;
  }
  video.srcObject = camStream;
  await video.play();
  fitCanvas();
  $('cam-msg').classList.add('hidden');
  applyMic();
  initZoomRange();
  if (!lensOptions.length) { await findLenses(); if (lensIdx > 0) return startCamera(); }
}

async function nextLens() {
  if (NATIVE) { // 광각(최소 배율) ↔ 1배
    const wide = nat.zoomMin && nat.zoomMin < 1 ? nat.zoomMin : null;
    if (!wide) { toast('이 휴대폰에서는 광각 렌즈를 찾지 못했어요'); return; }
    const to = (nat.zoom ?? 1) > wide + 0.05 ? wide : 1;
    setZoom(to);
    toast(to < 1 ? `광각 ${to.toFixed(1)}배로 바꿨어요` : '기본 렌즈로 바꿨어요');
    return;
  }
  if (lensOptions.length < 2) { toast('이 휴대폰에서는 다른 렌즈를 찾지 못했어요'); return; }
  lensIdx = (lensIdx + 1) % lensOptions.length;
  settings.set('lens', lensOptions[lensIdx].label);
  try { await startCamera(); toast(`${lensOptions[lensIdx].label} 렌즈로 바꿨어요`); }
  catch { lensIdx = 0; settings.set('lens', '기본'); startCamera().catch(() => {}); toast('이 렌즈는 쓸 수 없어서 기본으로 돌아왔어요'); }
}

/** 휴대폰을 돌려 영상 방향이 바뀌면 캔버스 크기를 맞추고, 녹화 중이면 새 구간으로 넘긴다 */
function fitCanvas() {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh || (vw === canvas.width && vh === canvas.height)) return;
  canvas.width = vw; canvas.height = vh;
  if (recording && seg) rollSegment();
}

async function applyMic() {
  const on = settings.get('mic');
  if (NATIVE) {
    Rec.setOptions({ mic: on }).catch(() => {});
    $('mic-badge').textContent = on ? '음성 ON' : '음성 OFF';
    $('btn-mic').classList.toggle('off', !on);
    return;
  }
  const had = !!micStream;
  await ensureMic();
  if (recording && seg && had !== !!micStream) rollSegment(); // 소리 있음/없음이 바뀌면 새 구간으로
  $('mic-badge').textContent = on ? '음성 ON' : '음성 OFF';
  $('btn-mic').classList.toggle('off', !on);
}

/* ---------- 확대·축소(두 손가락) ---------- */
// 카메라가 광학/하드웨어 줌을 지원하면 그걸 쓰고(화질 좋음), 아니면 화면을 잘라 키운다(디지털 줌)
let zoom = 1;
let zr = { min: 1, max: 4, hw: false };
let zoomWant = null, zoomBusy = false, badgeTimer = null;
function initZoomRange() {
  const tr = camStream?.getVideoTracks()[0];
  const caps = tr?.getCapabilities?.();
  if (caps?.zoom && caps.zoom.max > caps.zoom.min) {
    zr = { min: caps.zoom.min, max: Math.min(caps.zoom.max, 10), hw: true };
    zoom = tr.getSettings().zoom || 1;
  } else { zr = { min: 1, max: 4, hw: false }; zoom = 1; }
  showZoom(false);
}
const fmtZoom = (z) => (z < 1 ? z.toFixed(1) : z >= 10 ? Math.round(z) : z.toFixed(1)) + '배';
function showZoom(big = true) {
  const b = $('zoom-badge'), h = $('zoom-hint');
  b.textContent = h.textContent = fmtZoom(zoom);
  h.classList.toggle('hidden', Math.abs(zoom - 1) < 0.05);
  if (!big) return;
  b.classList.remove('hidden');
  clearTimeout(badgeTimer); badgeTimer = setTimeout(() => b.classList.add('hidden'), 900);
}
function setZoom(z) {
  if (NATIVE) {
    zr = { min: nat.zoomMin || 1, max: nat.zoomMax || 8, hw: true };
    zoom = Math.min(zr.max, Math.max(zr.min, z));
    if (Math.abs(zoom - 1) < 0.05) zoom = 1;
    showZoom();
    if (!zoomBusy) {
      zoomBusy = true;
      const go = () => { const w = zoom; Rec.setZoom({ ratio: w }).then((r) => { nat.zoom = r.zoom; }).catch(() => {}).finally(() => { if (Math.abs(w - zoom) > 0.01) go(); else zoomBusy = false; }); };
      go();
    }
    return;
  }
  zoom = Math.min(zr.max, Math.max(zr.min, z));
  if (Math.abs(zoom - 1) < 0.05) zoom = 1;
  showZoom();
  if (!zr.hw) return;
  zoomWant = zoom;
  if (zoomBusy) return;
  const tr = camStream?.getVideoTracks()[0];
  if (!tr) return;
  zoomBusy = true;
  (async () => {
    while (zoomWant != null) { const w = zoomWant; zoomWant = null; try { await tr.applyConstraints({ advanced: [{ zoom: w }] }); } catch {} }
    zoomBusy = false;
  })();
}

/* ---------- 화면 합성 ---------- */
let lastDraw = 0;
function draw(t) {
  requestAnimationFrame(draw);
  if (t - lastDraw < 30) return; // 약 30fps
  lastDraw = t;
  if (video.readyState < 2) return;
  fitCanvas();
  const W = canvas.width, H = canvas.height;
  if (!zr.hw && zoom > 1) {
    const sw = W / zoom, sh = H / zoom;
    ctx.drawImage(video, (W - sw) / 2, (H - sh) / 2, sw, sh, 0, 0, W, H);
  } else ctx.drawImage(video, 0, 0, W, H);
  const s = H / 720;
  const line1 = stamp(new Date());
  const parts = [];
  if (settings.get('gps')) {
    if (gps.kmh != null) parts.push(`${gps.kmh} km/h`);
    if (gps.addr) parts.push(gps.addr);
  }
  const line2 = parts.join(' · ');
  ctx.font = `bold ${Math.round(30 * s)}px monospace`;
  const w1 = ctx.measureText(line1).width;
  ctx.font = `${Math.round(20 * s)}px sans-serif`;
  const w2 = line2 ? ctx.measureText(line2).width : 0;
  const boxW = Math.max(w1, w2) + 24 * s;
  const boxH = (line2 ? 74 : 46) * s;
  const x = 16 * s, y = H - boxH - 16 * s;
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  ctx.fillRect(x, y, boxW, boxH);
  ctx.fillStyle = '#fff';
  ctx.font = `bold ${Math.round(30 * s)}px monospace`;
  ctx.fillText(line1, x + 12 * s, y + 34 * s);
  if (line2) { ctx.font = `${Math.round(20 * s)}px sans-serif`; ctx.fillText(line2, x + 12 * s, y + 62 * s); }
}

/* ---------- 과열 보호 ---------- */
// 휴대폰 열 상태(0 정상 ~ 6 위험)를 30초마다 확인. 심하면 화질을 낮추고, 식으면 되돌린다
let hot = false, coolSince = 0;
async function checkHeat() {
  if (NATIVE || !recording) return; // 네이티브 엔진은 스스로 과열을 확인한다
  if (!Capacitor.isNativePlatform()) return;
  let st = 0;
  try { st = (await Device.thermal()).status || 0; } catch { return; }
  if (!hot && st >= 3) {
    hot = true; coolSince = 0;
    toast('휴대폰이 뜨거워서 화질을 낮췄어요. 식으면 다시 올려요');
    camStream?.getVideoTracks()[0]?.applyConstraints({ width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24 } }).catch(() => {});
    rollSegment();
  } else if (hot) {
    if (st <= 1) { coolSince ||= Date.now(); } else coolSince = 0;
    if (coolSince && Date.now() - coolSince > 3 * 60_000) {
      hot = false;
      toast('휴대폰 온도가 내려가서 화질을 되돌렸어요');
      const q = QUALITY[settings.get('quality')];
      camStream?.getVideoTracks()[0]?.applyConstraints({ width: { ideal: q.w }, height: { ideal: q.h }, frameRate: { ideal: 30 } }).catch(() => {});
      rollSegment();
    }
  }
  $('st-heat')?.classList.toggle('hidden', !hot);
}

/* ---------- 충전 연결 시 자동 녹화 ---------- */
let battery = null, autoStarted = false, unplugTimer = null;
async function initCharging() {
  try { battery = await navigator.getBattery?.(); } catch {}
  if (!battery) return;
  const onChange = () => {
    if (!settings.get('autoCharge')) return;
    if (battery.charging) {
      clearTimeout(unplugTimer); unplugTimer = null;
      if (!recording) startRecording().then(() => { autoStarted = true; toast('충전이 연결되어 녹화를 시작했어요'); }).catch(() => {});
    } else if (recording && autoStarted && !unplugTimer) {
      toast('충전이 끊겼어요. 1분 뒤 녹화를 멈춰요');
      unplugTimer = setTimeout(() => { unplugTimer = null; if (battery.charging) return; stopRecording(); autoStarted = false; toast('충전이 끊겨서 녹화를 멈췄어요'); }, 60_000);
    }
  };
  battery.addEventListener('chargingchange', onChange);
  onChange(); // 앱을 켤 때 이미 충전 중이면 바로 시작
}

/* ---------- 분할 녹화 ---------- */
function newSegment() {
  if (!canvasTrack || canvasTrack.readyState === 'ended') canvasTrack = canvas.captureStream(30).getVideoTracks()[0];
  const outStream = new MediaStream([canvasTrack, ...(micStream ? micStream.getAudioTracks() : [])]);
  const q = hot ? QUALITY['절약'] : QUALITY[settings.get('quality')];
  const start = Date.now();
  const meta = { id: String(start), start, mime: MIME, tag: '주행', locked: false };
  const writer = createWriter(meta);
  const rec = new MediaRecorder(outStream, { mimeType: MIME || undefined, videoBitsPerSecond: q.bps, audioBitsPerSecond: 96_000 });
  const s = { rec, writer, meta, startedAt: start, lockRequested: false, tag: '주행', addr: gps.addr, lat: gps.lat, lon: gps.lon };
  rec.ondataavailable = (e) => { if (e.data && e.data.size) writer.append(e.data); };
  rec.onstop = async () => {
    const dur = Math.round((Date.now() - s.startedAt) / 1000);
    const clip = await writer.finish({ dur, locked: s.lockRequested, tag: s.tag, addr: s.addr || gps.addr, lat: s.lat ?? gps.lat, lon: s.lon ?? gps.lon });
    if (clip) prevClipId = clip.id;
  };
  rec.start(1000);
  return s;
}

function rollSegment() {
  const old = seg;
  seg = newSegment();     // 새 구간을 먼저 시작해서 끊김 없이
  old?.rec.state !== 'inactive' && old.rec.stop();
}

export async function startRecording() {
  if (recording) return;
  if (NATIVE) {
    await pushOptions();
    const st = await Rec.start(nativeOpts());
    nat = { ...nat, ...st };
    recording = true;
    autoStarted = false;
    if (settings.get('wake')) KeepAwake.keepAwake().catch(() => {});
    idleSince = Date.now();
    updateRecUI();
    return;
  }
  if (!camStream) await startCamera();
  if (!window.MediaRecorder) { toast('이 기기에서는 녹화를 지원하지 않아요'); return; }
  recording = true;
  seg = newSegment();
  segTimer = setInterval(tick, 1000);
  autoStarted = false;
  if (settings.get('wake')) KeepAwake.keepAwake().catch(() => {});
  idleSince = Date.now();
  updateRecUI();
}

export async function stopRecording() {
  if (!recording) return;
  if (NATIVE) {
    recording = false;
    nat = { ...nat, ...(await Rec.stop().catch(() => ({}))) };
    KeepAwake.allowSleep().catch(() => {});
    updateRecUI();
    return;
  }
  recording = false;
  clearInterval(segTimer);
  seg?.rec.state !== 'inactive' && seg.rec.stop();
  seg = null;
  KeepAwake.allowSleep().catch(() => {});
  updateRecUI();
}

function tick() {
  if (!recording || !seg) return;
  const len = settings.get('seg');
  const el = Math.floor((Date.now() - seg.startedAt) / 1000);
  if (el >= len) rollSegment();
  if (el % 30 === 15) checkHeat();
  updateRecUI();
  if (settings.get('oledAuto') && Date.now() - idleSince > 5 * 60_000 && document.getElementById('oled').classList.contains('hidden')) {
    window.dispatchEvent(new CustomEvent('oled-open'));
  }
}

function updateRecUI() {
  const b = $('rec-badge');
  const len = settings.get('seg');
  $('btn-rec').classList.toggle('on', recording);
  const segStartedAt = NATIVE ? nat.segStart : seg?.startedAt;
  if (recording && segStartedAt) {
    const el = Math.max(0, Math.min(len, Math.floor((Date.now() - segStartedAt) / 1000)));
    b.innerHTML = `<span class="dot"></span>REC ${mmss(el)} / ${mmss(len)}`;
    $('seg-fill').style.width = `${(el / len) * 100}%`;
  } else {
    b.textContent = '대기 중';
    $('seg-fill').style.width = '0';
  }
  $('st-seg').textContent = `분할 ${len === 15 ? '15초' : len === 60 ? '1분' : '3분'}`;
  $('oled-rec').textContent = recording ? '● 녹화 중' : '녹화 꺼짐';
}

/* ---------- 신고 표시: 위반 순간을 기록하고 그 영상을 잠금 ---------- */
async function markViolation() {
  if (!recording) { toast('녹화 중일 때 누르면 그 순간이 표시돼요'); return; }
  addMark(Date.now());
  const b = $('btn-mark'); b.classList.add('flash'); setTimeout(() => b.classList.remove('flash'), 600);
  navigator.vibrate?.([80, 60, 80]);
  if (NATIVE) await Rec.protect({ kind: 'mark' }); else if (seg) { seg.lockRequested = true; seg.tag = '위반'; }
  toast("위반 순간을 표시했어요. 보관함의 '위반' 목록에서 찾을 수 있어요");
}

/* ---------- 잠금(충격/수동) ---------- */
async function protect(kind) {
  if (NATIVE) {
    if (!recording) { toast('녹화 중일 때만 보호할 수 있어요'); return; }
    await Rec.protect({ kind });
    showLockBanner(kind);
    return;
  }
  if (!recording || !seg) { toast('녹화 중일 때만 보호할 수 있어요'); return; }
  seg.lockRequested = true;
  seg.tag = kind === 'shock' ? '충격 감지' : '수동 보호';
  // 직전 구간도 함께 잠금(사고가 구간 경계에 걸리는 경우 대비)
  const prev = getClips().find((c) => c.id === prevClipId);
  if (prev && Date.now() - prev.start < (settings.get('seg') + 5) * 1000 * 2) await setLocked(prev.id, true);
  showLockBanner(kind);
}
function showLockBanner(kind) {
  const banner = $('lock-banner');
  $('lock-text').textContent = (kind === 'shock' ? '충격 감지' : '수동 보호') + ' · 직전 구간과 현재 구간을 잠갔어요';
  banner.classList.remove('hidden');
  clearTimeout(protect.t);
  protect.t = setTimeout(() => banner.classList.add('hidden'), 6000);
  navigator.vibrate?.(200);
}

function onMotion(e) {
  if (NATIVE) return; // 네이티브 엔진이 충격을 감지한다
  const a = e.acceleration;
  let g;
  if (a && a.x != null) g = Math.hypot(a.x, a.y, a.z) / 9.81;
  else if (e.accelerationIncludingGravity) { const b = e.accelerationIncludingGravity; g = Math.abs(Math.hypot(b.x, b.y, b.z) / 9.81 - 1); }
  else return;
  $('chip-g').textContent = `G ${g.toFixed(2)}`;
  if (g >= SENS_G[settings.get('sens')] && Date.now() - lastShock > 5000) {
    lastShock = Date.now();
    if (recording) protect('shock');
  }
}

/* ---------- GPS · 주소 ---------- */
async function startGps() {
  if (!settings.get('gps')) return;
  if (NATIVE) return; // 네이티브 엔진이 위치를 받는다(상태는 pollNative에서 표시)
  try {
    if (Capacitor.isNativePlatform()) {
      const p = await Geolocation.checkPermissions();
      if (p.location !== 'granted') await Geolocation.requestPermissions({ permissions: ['location'] });
    }
    await Geolocation.watchPosition({ enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 }, (pos, err) => {
      if (err || !pos) { setGpsChip(false); return; }
      const { latitude: lat, longitude: lon, speed } = pos.coords;
      gps.lat = lat; gps.lon = lon; gps.ok = true;
      gps.kmh = speed != null && speed >= 0 ? Math.round(speed * 3.6) : gps.kmh;
      setGpsChip(true);
      maybeGeocode(lat, lon);
    });
  } catch (e) { setGpsChip(false, '위치 권한 필요'); }
}

function setGpsChip(ok, text) {
  const el = $('st-gps');
  el.className = 'schip' + (ok ? ' ok' : '');
  el.textContent = text || (ok ? `GPS ${gps.kmh ?? 0} km/h` : 'GPS 찾는 중');
}

function distM(a1, o1, a2, o2) {
  const R = 6371000, r = Math.PI / 180;
  const x = (o2 - o1) * r * Math.cos(((a1 + a2) / 2) * r), y = (a2 - a1) * r;
  return Math.hypot(x, y) * R;
}

async function maybeGeocode(lat, lon) {
  const now = Date.now();
  if (now - lastGeo.t < 30_000 && distM(lat, lon, lastGeo.lat, lastGeo.lon) < 100) return;
  lastGeo = { t: now, lat, lon };
  if (!Capacitor.isNativePlatform()) { gps.addr = `${lat.toFixed(4)}, ${lon.toFixed(4)}`; showAddr(); return; }
  try {
    const r = await Geocoder.reverse({ lat, lon });
    gps.addr = r.short || gps.addr;
  } catch { if (!gps.addr) gps.addr = `${lat.toFixed(4)}, ${lon.toFixed(4)}`; }
  showAddr();
}
function showAddr() { const el = $('st-addr'); el.textContent = gps.addr || '주소 -'; el.className = 'schip neutral'; }

/* ---------- 네이티브 엔진 연결 ---------- */
const nativeOpts = () => ({
  seg: settings.get('seg'), quality: settings.get('quality'), mic: settings.get('mic'), gps: settings.get('gps'),
  shockG: SENS_G[settings.get('sens')], limitMB: settings.get('limitMB'), fifo: settings.get('fifo'),
  heatGuard: settings.get('heatGuard'), floatBadge: settings.get('floatBadge'),
});
async function pushOptions() { try { nat = { ...nat, ...(await Rec.setOptions(nativeOpts())) }; } catch {} }

/** 미리보기(네이티브 화면)를 영상 칸 위치에 맞추고, 주행 화면이 보일 때만 켠다 */
function updatePreview() {
  if (!NATIVE || !nativeReady) return;
  const stage = canvas.parentElement;
  const r = stage.getBoundingClientRect();
  const visible = $('screen-drive').classList.contains('active') && document.visibilityState === 'visible'
    && $('oled').classList.contains('hidden') && $('player').classList.contains('hidden') && r.width > 0;
  Rec.preview({ x: r.left, y: r.top, w: r.width, h: r.height, visible }).then((st) => { nat = { ...nat, ...st }; }).catch(() => {});
}

async function pollNative() {
  if (!NATIVE) return;
  let st;
  try { st = await Rec.status(); } catch { return; }
  nat = { ...nat, ...st };
  if (recording !== !!st.recording) { // 알림에서 정지했거나 다른 곳에서 바뀜
    recording = !!st.recording;
    if (!recording) KeepAwake.allowSleep().catch(() => {});
  }
  $('chip-g').textContent = `G ${(st.g || 0).toFixed(2)}`;
  gps.kmh = st.kmh >= 0 ? st.kmh : null; gps.ok = !!st.gpsOk;
  if (st.addr) { gps.addr = st.addr; showAddr(); }
  if (settings.get('gps')) setGpsChip(gps.ok);
  $('st-heat').classList.toggle('hidden', !st.hot);
  if (st.zoom && !zoomBusy) { zoom = st.zoom; zr = { min: st.zoomMin || 1, max: st.zoomMax || 8, hw: true }; showZoom(false); }
  $('btn-lens').classList.toggle('hidden', !(st.zoomMin && st.zoomMin < 1));
  updateRecUI();
  if (recording && settings.get('oledAuto') && Date.now() - idleSince > 5 * 60_000 && $('oled').classList.contains('hidden')) {
    window.dispatchEvent(new CustomEvent('oled-open'));
  }
}

function initNative() {
  setInterval(pollNative, 1000);
  Rec.addListener('locked', (e) => { if (e.kind === 'shock') showLockBanner('shock'); });
  Rec.addListener('heat', (e) => toast(e.hot ? '휴대폰이 뜨거워서 화질을 낮췄어요. 식으면 다시 올려요' : '휴대폰 온도가 내려가서 화질을 되돌렸어요'));
  Rec.addListener('error', (e) => toast(e.message || '카메라 오류'));
  const again = () => requestAnimationFrame(updatePreview);
  window.addEventListener('resize', again);
  window.addEventListener('orientationchange', () => setTimeout(updatePreview, 300));
  document.addEventListener('visibilitychange', again);
  new ResizeObserver(again).observe(canvas.parentElement);
  const mo = new MutationObserver(again);
  [$('screen-drive'), $('oled'), $('player')].forEach((el) => mo.observe(el, { attributes: true, attributeFilter: ['class'] }));
  canvas.classList.add('hidden');
  document.body.classList.add('native-cam');
}

/* ---------- 연결 ---------- */
export function initDrive() {
  if (NATIVE) initNative(); else requestAnimationFrame(draw);
  $('btn-rec').onclick = () => (recording ? stopRecording() : startRecording()).catch((e) => toast('녹화 오류: ' + e.message));
  $('btn-mic').onclick = () => { settings.set('mic', !settings.get('mic')); };
  $('btn-lock').onclick = () => protect('manual');
  $('btn-mark').onclick = () => markViolation().catch((e) => toast('오류: ' + e.message));
  $('btn-lens').onclick = () => nextLens();
  pinch(canvas.parentElement, {
    onPinch: (f) => setZoom(zoom * f),
    onDoubleTap: () => setZoom(1),
  });
  applyOrientation();
  $('chip-g').onclick = () => recording && protect('shock');
  window.addEventListener('devicemotion', onMotion);
  document.addEventListener('pointerdown', () => (idleSince = Date.now()), true);
  settings.onChange((k) => {
    if (k === 'mic') applyMic();
    if (NATIVE && ['seg', 'quality', 'gps', 'sens', 'limitMB', 'fifo', 'heatGuard', 'floatBadge'].includes(k)) pushOptions();
    if (k === 'quality' && !recording && !NATIVE) startCamera().catch(() => {});
    if (k === 'orient') applyOrientation();
    if (k === 'gps' && settings.get('gps')) startGps();
    updateRecUI();
  });
  onClips(() => {
    const u = usage();
    const used = u.all / 1048576;
    $('chip-storage').textContent = `저장 ${used >= 1024 ? (used / 1024).toFixed(1) + 'GB' : (used < 10 ? used.toFixed(1) : Math.round(used)) + 'MB'} / ${settings.get('limitMB') >= 1024 ? settings.get('limitMB') / 1024 + 'GB' : settings.get('limitMB') + 'MB'}`;
  });
  updateRecUI();
  startCamera().then(() => { startGps(); initCharging(); }).catch(() => {});
}

export const isRecording = () => recording;
