// 영상 재생 화면: 두 손가락 확대·이동, 확대한 장면을 사진으로 저장(번호판 확인용)
import { Capacitor, registerPlugin } from '@capacitor/core';
import { playableSrc, clipUri, marksIn } from './store.js';
import { toast } from './ui.js';
import { pinch } from './pinch.js';

const Device = registerPlugin('Device');
const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');
const mmss = (t) => { t = Math.max(0, Math.floor(t || 0)); return `${pad(Math.floor(t / 60))}:${pad(t % 60)}`; };
const stamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const fileStamp = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

let playing = null;
let s = 1, tx = 0, ty = 0; // 확대 배율과 이동량(화면 픽셀)
let seeking = false;
let tin = null, tout = null; // 신고할 구간(초)
const MAX = 8;

const box = () => $('pv-box');
const v = () => $('player-video');

function apply() {
  const W = box().clientWidth, H = box().clientHeight;
  // 화면 밖으로 빈 곳이 보이지 않게 이동 범위를 제한
  tx = Math.min(0, Math.max(W - W * s, tx));
  ty = Math.min(0, Math.max(H - H * s, ty));
  v().style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
  const z = $('pv-zoom');
  z.textContent = s.toFixed(1) + '배';
  z.classList.toggle('hidden', s <= 1.01);
}

/** (px, py) 지점을 중심으로 배율을 f배 */
function zoomAt(f, px, py) {
  const ns = Math.min(MAX, Math.max(1, s * f));
  const r = box().getBoundingClientRect();
  const x = px - r.left, y = py - r.top;
  tx = x - (x - tx) * (ns / s);
  ty = y - (y - ty) * (ns / s);
  s = ns;
  apply();
}
function resetZoom() { s = 1; tx = 0; ty = 0; apply(); }

async function openExternal(c) {
  if (!Capacitor.isNativePlatform()) return;
  await Device.openVideo({ path: await clipUri(c) });
}

export async function openPlayer(c, opts = {}) {
  playing = c;
  tin = null; tout = null;
  // 신고 표시가 있는 영상이면 그 순간 앞뒤 10초를 미리 골라 둠
  const mk = !opts.src && c.start ? marksIn(c)[0] : undefined;
  if (mk != null) { tin = Math.max(0, mk - 10); tout = mk + 10; }
  // 편집기에서 번호판 캡처용으로 연 경우에는 구간 자르기를 숨김
  const trim = !opts.src;
  $('pv-trim').classList.toggle('hidden', !trim);
  $('pv-report').classList.toggle('hidden', !trim);
  renderTrim();
  resetZoom();
  const el = v();
  $('player-msg').classList.add('hidden');
  $('pv-title').textContent = `${stamp(new Date(c.start))}${c.addr ? ' · ' + c.addr : ''}`;
  el.onerror = () => { // 앱 안 재생이 안 되면 휴대폰 플레이어로
    $('player-msg').classList.remove('hidden');
    openExternal(c).catch((err) => { $('player-msg').textContent = '재생할 수 없어요: ' + err.message; });
  };
  el.src = opts.src || await playableSrc(c);
  $('player').classList.remove('hidden');
  if (opts.t != null) { // 특정 장면에서 멈춘 채로 열기(번호판 캡처용)
    el.addEventListener('loadedmetadata', () => { try { el.currentTime = opts.t; } catch {} }, { once: true });
    el.pause();
  } else if (tin != null) {
    el.addEventListener('loadedmetadata', () => { if (tout > dur()) tout = dur(); try { el.currentTime = tin; } catch {} renderTrim(); }, { once: true });
    el.play().catch(() => {});
    toast('위반 표시한 순간 앞뒤 10초를 골라 뒀어요');
  } else el.play().catch(() => {});
}

export function closePlayer() {
  const el = v();
  el.pause(); el.removeAttribute('src'); el.load();
  $('player').classList.add('hidden');
  playing = null;
}

const dur = () => { const d = v().duration; return isFinite(d) && d > 0 ? d : (playing?.dur || 0); };
function togglePlay() { const el = v(); if (el.paused) el.play().catch(() => {}); else el.pause(); }

/* ---------- 신고할 구간 ---------- */
function renderTrim() {
  const d = dur();
  const a = tin ?? 0, b = tout ?? d;
  $('pv-in-t').textContent = mmss(a);
  $('pv-out-t').textContent = mmss(b);
  $('pv-len').textContent = tin == null && tout == null ? '전체' : `${Math.max(0, Math.round(b - a))}초`;
  const r = $('pv-range');
  if (d > 0 && (tin != null || tout != null)) { r.style.left = (a / d) * 100 + '%'; r.style.width = ((b - a) / d) * 100 + '%'; }
  else { r.style.left = '0'; r.style.width = '0'; }
}
function setIn() { const t = v().currentTime; tin = t; if (tout != null && tout <= t + 0.5) tout = null; renderTrim(); toast(`시작 ${mmss(t)}`); }
function setOut() { const t = v().currentTime; if (t < 0.5) { toast('조금 재생한 뒤 끝을 눌러 주세요'); return; } tout = t; if (tin != null && tin >= t - 0.5) tin = null; renderTrim(); toast(`끝 ${mmss(t)}`); }
function report() {
  if (!playing) return;
  const c = playing, a = tin ?? 0, b = tout ?? dur();
  closePlayer();
  window.dispatchEvent(new CustomEvent('go-tab', { detail: 'editor' }));
  window.dispatchEvent(new CustomEvent('report-clip', { detail: { id: c.id, a, b } }));
}

/** 지금 화면에 보이는(확대된) 부분을 원본 화질로 잘라 사진으로 저장 */
async function saveShot() {
  const el = v();
  const vw = el.videoWidth, vh = el.videoHeight;
  if (!vw || !vh) { toast('영상이 아직 준비되지 않았어요'); return; }
  el.pause();
  const W = box().clientWidth, H = box().clientHeight;
  const k = Math.min(W / vw, H / vh);
  const ox = (W - vw * k) / 2, oy = (H - vh * k) / 2;
  // 화면에 보이는 영역(요소 좌표) → 영상 픽셀 좌표
  let x0 = (-tx / s - ox) / k, y0 = (-ty / s - oy) / k;
  let x1 = ((W - tx) / s - ox) / k, y1 = ((H - ty) / s - oy) / k;
  x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(vw, x1); y1 = Math.min(vh, y1);
  const cw = x1 - x0, ch = y1 - y0;
  if (cw < 4 || ch < 4) { toast('저장할 장면이 없어요'); return; }
  // 작게 잘린 경우 보기 좋게 키움(긴 변 1280px 정도, 최대 4배)
  const up = Math.min(4, Math.max(1, 1280 / Math.max(cw, ch)));
  const ow = Math.round(cw * up), oh = Math.round(ch * up);
  const foot = Math.max(36, Math.round(ow / 28));
  const c = document.createElement('canvas');
  c.width = ow; c.height = oh + foot;
  const g = c.getContext('2d');
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  g.drawImage(el, x0, y0, cw, ch, 0, 0, ow, oh);
  // 아래 띠: 촬영 시각(재생 위치 기준)과 장소
  const at = new Date(playing.start + Math.round(el.currentTime * 1000));
  g.fillStyle = '#000'; g.fillRect(0, oh, ow, foot);
  g.fillStyle = '#fff';
  g.font = `bold ${Math.round(foot * 0.5)}px sans-serif`;
  g.textBaseline = 'middle';
  g.fillText(`${stamp(at)}${playing.addr ? '  ' + playing.addr : ''}${s > 1.01 ? '  (' + s.toFixed(1) + '배 확대)' : ''}`, Math.round(foot * 0.3), oh + foot / 2, ow - foot * 0.6);
  const dataUrl = c.toDataURL('image/jpeg', 0.92);
  const name = `blackbox_${fileStamp(at)}.jpg`;
  if (Capacitor.isNativePlatform()) {
    await Device.saveImage({ data: dataUrl.slice(dataUrl.indexOf('base64,') + 7), name });
    toast('갤러리의 "블랙박스" 앨범에 사진을 저장했어요');
  } else {
    const a = document.createElement('a'); a.href = dataUrl; a.download = name; a.click();
    toast('사진을 내려받았어요');
  }
}

export function initPlayer() {
  const el = v();
  pinch(box(), {
    onPinch: (f, x, y) => zoomAt(f, x, y),
    onPan: (dx, dy) => { if (s > 1.01) { tx += dx; ty += dy; apply(); } },
    onDoubleTap: (x, y) => (s > 1.01 ? resetZoom() : zoomAt(2.5, x, y)),
    onTap: () => togglePlay(),
  });
  $('pv-play').onclick = togglePlay;
  $('pv-reset').onclick = resetZoom;
  $('pv-in').onclick = setIn;
  $('pv-out').onclick = setOut;
  $('pv-report').onclick = report;
  $('pv-shot').onclick = () => saveShot().catch((e) => toast('사진 저장 오류: ' + e.message));
  $('player-ext').onclick = () => playing && openExternal(playing).catch((err) => toast('열 수 없어요: ' + err.message));
  $('player-close').onclick = closePlayer;
  const seek = $('pv-seek');
  el.addEventListener('play', () => ($('pv-play').textContent = '❚❚'));
  el.addEventListener('pause', () => ($('pv-play').textContent = '▶'));
  el.addEventListener('loadedmetadata', () => { $('pv-dur').textContent = mmss(dur()); apply(); renderTrim(); });
  el.addEventListener('timeupdate', () => {
    $('pv-time').textContent = mmss(el.currentTime);
    if (!seeking && dur() > 0) seek.value = Math.min(1000, Math.round((el.currentTime / dur()) * 1000));
  });
  seek.addEventListener('input', () => {
    seeking = true;
    if (dur() > 0) { el.currentTime = (seek.value / 1000) * dur(); $('pv-time').textContent = mmss(el.currentTime); }
  });
  seek.addEventListener('change', () => (seeking = false));
  window.addEventListener('resize', () => playing && apply());
}
