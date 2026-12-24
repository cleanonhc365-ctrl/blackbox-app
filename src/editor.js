// 2단계: 안전신문고 신고 편집기
// 영상 불러오기(보관함/갤러리) → 앞뒤 구간 붙이기 → 시작·끝 자르기 → 화질 + 130MB 게이지 → 만들기 → 공유/저장
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { getClips, onClips, playableSrc, clipUri } from './store.js';
import { exportClips, absUri, shareName } from './media.js';
import { openPlayer } from './player.js';
import { toast, esc } from './ui.js';
import { settings } from './settings.js';

const Device = registerPlugin('Device');
const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');
const mmss = (t) => { t = Math.max(0, t || 0); const s = Math.floor(t); return `${pad(Math.floor(s / 60))}:${pad(s % 60)}.${Math.floor((t - s) * 10)}`; };
const mmssShort = (t) => { const s = Math.max(0, Math.round(t || 0)); return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`; };
const stamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

const LIMIT_MB = 130;
const AUDIO_BPS = 128_000;
// 화질 선택지. bps가 null이면 원본 화질(원본 비트레이트 유지)
const QUALITIES = [
  { id: 'orig', label: '원본', sub: '그대로', height: 0, bps: null },
  { id: 'fit', label: '자동 맞춤', sub: '한도에 맞춤', height: 0, bps: 'fit' },
  { id: 'hd', label: '표준', sub: '720p', height: 720, bps: 3_500_000 },
  { id: 'low', label: '고압축', sub: '480p', height: 480, bps: 1_200_000 },
];
const KINDS = ['신호위반', '중앙선 침범', '끼어들기', '불법 유턴', '진로변경 위반', '꼬리물기', '안전띠 미착용', '휴대폰 사용', '기타'];

// 편집 상태
let parts = [];      // [{key, clip?, src, input, dur, start, addr, size}]
let total = 0;       // 전체 길이(초)
let a = 0, b = 0;    // 자른 구간(초, 전체 기준)
let pos = 0;         // 미리보기 위치(초, 전체 기준)
let cur = -1;        // 미리보기 중인 구간 번호
let quality = 'fit';
let kind = '';
let made = null;     // { key, uri, size } 마지막으로 만든 파일
let busy = false;
let draftEdited = false;

const v = () => $('ed-video');

/* ---------- 불러오기 ---------- */
async function partFromClip(c) {
  return { key: 'c' + c.id, clip: c, src: await playableSrc(c), input: Capacitor.isNativePlatform() ? await clipUri(c) : null, dur: c.dur || 0, start: c.start, addr: c.addr || '', size: c.size || 0 };
}

async function loadClip(c) {
  parts = [await partFromClip(c)];
  await afterLoad();
}

function parseDate(s) {
  // 예: 20261216T084100.000Z
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/.exec(s || '');
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  return t > 946684800000 ? t : null; // 2000년 이전 값은 무시(기본값인 경우)
}

async function pickGallery() {
  if (!Capacitor.isNativePlatform()) { $('ed-file').click(); return; }
  toast('영상을 불러오는 중이에요…');
  const r = await Device.pickVideo();
  const dur = (r.durationMs || 0) / 1000;
  const start = parseDate(r.date) || Date.now() - dur * 1000;
  parts = [{ key: 'g' + Date.now(), src: Capacitor.convertFileSrc(r.path), input: r.path, dur, start, addr: '', size: r.size || 0, name: r.name }];
  await afterLoad();
}

function onWebFile(e) {
  const f = e.target.files?.[0]; if (!f) return;
  parts = [{ key: 'w' + Date.now(), src: URL.createObjectURL(f), input: null, dur: 0, start: f.lastModified || Date.now(), addr: '', size: f.size, name: f.name }];
  e.target.value = '';
  afterLoad();
}

/** 각 구간의 실제 길이를 영상에서 읽어 맞춤 */
function probeDur(p) {
  return new Promise((ok) => {
    const t = document.createElement('video');
    t.preload = 'metadata'; t.muted = true;
    const done = (d) => { t.removeAttribute('src'); t.load(); ok(d); };
    t.onloadedmetadata = () => done(isFinite(t.duration) && t.duration > 0 ? t.duration : p.dur);
    t.onerror = () => done(p.dur);
    setTimeout(() => done(p.dur), 4000);
    t.src = p.src;
  });
}

async function afterLoad() {
  for (const p of parts) { const d = await probeDur(p); if (d > 0) p.dur = d; }
  recalc();
  a = 0; b = total; pos = 0; made = null;
  if (!kind) kind = '';
  draftEdited = false;
  $('ed-empty').classList.add('hidden');
  $('ed-main').classList.remove('hidden');
  await showAt(0);
  renderAll();
}

function recalc() { total = parts.reduce((s, p) => s + (p.dur || 0), 0); }

/* 앞/뒤 구간(분할 녹화의 이웃 파일) 붙이기 */
function neighbors() {
  const first = parts[0]?.clip, last = parts[parts.length - 1]?.clip;
  const all = [...getClips()].sort((x, y) => x.start - y.start);
  const prev = first ? all.filter((c) => c.start < first.start).pop() : null;
  const next = last ? all.find((c) => c.start > last.start) : null;
  return { prev, next };
}
async function join(dir) {
  const { prev, next } = neighbors();
  const c = dir < 0 ? prev : next;
  if (!c) return;
  const p = await partFromClip(c);
  const d = await probeDur(p); if (d > 0) p.dur = d;
  const oldTotal = total;
  if (dir < 0) { parts.unshift(p); recalc(); a += p.dur; b += p.dur; pos += p.dur; cur = -1; }
  else { parts.push(p); recalc(); if (b >= oldTotal - 0.05) b = total; }
  made = null;
  await showAt(pos);
  renderAll();
  toast(dir < 0 ? '앞 구간을 붙였어요' : '뒤 구간을 붙였어요');
}

/* ---------- 미리보기(여러 구간을 하나처럼) ---------- */
function locate(t) {
  let off = 0;
  for (let i = 0; i < parts.length; i++) {
    if (t < off + parts[i].dur || i === parts.length - 1) return { i, local: Math.max(0, Math.min(parts[i].dur, t - off)), off };
    off += parts[i].dur;
  }
  return { i: 0, local: 0, off: 0 };
}
const offsetOf = (i) => parts.slice(0, i).reduce((s, p) => s + p.dur, 0);

async function showAt(t) {
  pos = Math.max(0, Math.min(total, t));
  const { i, local } = locate(pos);
  const el = v();
  if (cur !== i) {
    cur = i;
    el.src = parts[i].src;
    await new Promise((ok) => { el.onloadedmetadata = ok; el.onerror = ok; setTimeout(ok, 3000); });
  }
  try { el.currentTime = local; } catch {}
  renderPos();
}

let previewing = false;
async function togglePreview() {
  const el = v();
  if (previewing) { previewing = false; el.pause(); $('ed-play').textContent = '▶'; return; }
  if (pos < a || pos >= b - 0.1) await showAt(a);
  previewing = true; $('ed-play').textContent = '❚❚';
  el.play().catch(() => {});
}
function stopPreview() { previewing = false; v().pause(); $('ed-play').textContent = '▶'; }

function onTime() {
  if (cur < 0) return;
  const el = v();
  pos = offsetOf(cur) + el.currentTime;
  if (previewing && pos >= b) { stopPreview(); return; }
  renderPos();
}
async function onEnded() {
  if (previewing && cur < parts.length - 1) { await showAt(offsetOf(cur + 1)); v().play().catch(() => {}); }
  else stopPreview();
}

/* ---------- 화면 ---------- */
const pct = (t) => (total ? (t / total) * 100 : 0) + '%';
const clock = (t) => { const { i, local } = locate(t); if (!parts[i]) return '--:--:--'; const d = new Date(parts[i].start + local * 1000); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };

function renderPos() {
  $('ed-pos').textContent = mmss(pos);
  $('ed-thead').style.left = pct(pos);
  const { i, local } = locate(pos);
  $('ed-stamp').textContent = parts[i] ? stamp(new Date(parts[i].start + local * 1000)) : '';
}

function srcBps() {
  const withSize = parts.filter((p) => p.size && p.dur);
  if (!withSize.length) return 6_000_000;
  const bits = withSize.reduce((s, p) => s + p.size * 8, 0);
  const secs = withSize.reduce((s, p) => s + p.dur, 0);
  return Math.max(500_000, bits / secs - AUDIO_BPS);
}

/** 고른 화질의 실제 설정(높이, 비트레이트) */
function plan(qid = quality) {
  const q = QUALITIES.find((x) => x.id === qid);
  const len = Math.max(0.1, b - a);
  const src = srcBps();
  if (q.bps === null) return { height: 0, bps: Math.round(src) };
  if (q.bps === 'fit') {
    const target = Math.floor(((LIMIT_MB - 6) * 1_000_000 * 8) / len - AUDIO_BPS); // 여유 6MB
    const bps = Math.max(400_000, Math.min(src, target));
    const height = bps >= 4_000_000 ? 0 : bps >= 1_800_000 ? 720 : 480;
    return { height, bps: Math.round(bps) };
  }
  return { height: q.height, bps: Math.min(q.bps, Math.round(src)) };
}
const estMB = (p) => ((b - a) * (p.bps + AUDIO_BPS)) / 8 / 1_000_000 * 1.03;

function renderAll() {
  const len = Math.max(0, b - a);
  $('ed-range').textContent = `${Math.round(len)}초`;
  { // 맨 위 요약: 실제 시각으로 보여 줌
    const ta = locate(a), tb = locate(b);
    const hm = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
    $('ed-sum-range').textContent = parts.length ? `${hm(parts[ta.i].start + ta.local * 1000)} ~ ${hm(parts[tb.i].start + tb.local * 1000)}` : '';
    $('ed-sum-len').textContent = `${Math.round(len)}초`;
  }
  $('ed-ha').style.left = pct(a); $('ed-hb').style.left = pct(b);
  $('ed-tsel').style.left = pct(a); $('ed-tsel').style.width = total ? ((b - a) / total) * 100 + '%' : '0';
  $('ed-start-t').textContent = clock(a); $('ed-end-t').textContent = clock(b);
  const { prev, next } = neighbors();
  $('ed-prev').disabled = !prev; $('ed-next').disabled = !next;
  $('ed-parts').textContent = parts.length > 1 ? `${parts.length}개 구간 연결 · 총 ${mmssShort(total)}` : `총 ${mmssShort(total)}`;
  // 신고 기한(보통 위반 후 7일)
  const startDay = new Date(parts[0]?.start || Date.now()); startDay.setHours(0, 0, 0, 0);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const limitDays = settings.get('deadline') || 7;
  const left = limitDays - Math.round((today - startDay) / 86400000);
  const dlEl = $('ed-deadline');
  dlEl.className = 'ed-deadline' + (left <= 0 ? ' over' : left <= 2 ? ' late' : '');
  dlEl.textContent = left <= 0 ? `촬영 후 ${limitDays}일이 지났어요. 신고 기한이 지났을 수 있어요.` : `신고 기한(${limitDays}일)까지 ${left}일 남았어요. 기한은 위반 종류·지역마다 달라 설정에서 바꿀 수 있어요`;
  // 화질
  $('ed-quality').innerHTML = QUALITIES.map((q) => {
    const mb = estMB(plan(q.id));
    return `<button class="ed-q ${q.id === quality ? 'on' : ''}" data-q="${q.id}">${q.label}<span>${q.sub} · 약 ${mb.toFixed(0)}MB</span></button>`;
  }).join('');
  const mb = made && made.key === exportKey() ? made.size / 1_000_000 : estMB(plan());
  const over = mb > LIMIT_MB, near = !over && mb > LIMIT_MB * 0.85;
  $('ed-size').textContent = (made && made.key === exportKey() ? '' : '약 ') + mb.toFixed(1) + 'MB';
  const fill = $('ed-gauge-fill');
  fill.style.width = Math.min(100, (mb / LIMIT_MB) * 100) + '%';
  fill.style.background = over ? 'var(--red)' : near ? 'var(--amber)' : 'var(--green)';
  const msg = $('ed-msg');
  msg.className = 'ed-msg' + (over ? ' over' : '');
  msg.textContent = over ? '한도를 넘었어요. 구간을 줄이거나 자동 맞춤·표준 화질을 골라 주세요.' : near ? '한도에 가까워요. 실제 크기는 조금 다를 수 있어요.' : '안전신문고에 바로 올릴 수 있는 크기예요.';
  $('ed-share').disabled = over || busy; $('ed-save').disabled = busy; $('ed-other').disabled = busy;
  // 신고 초안
  $('ed-kinds').innerHTML = KINDS.map((k) => `<button data-k="${esc(k)}" class="${k === kind ? 'on' : ''}">${esc(k)}</button>`).join('');
  if (!draftEdited) $('ed-draft').value = draftText();
}

function draftText() {
  const { i, local } = locate(a);
  const p = parts[i];
  const d = p ? new Date(p.start + local * 1000) : new Date();
  const when = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}경`;
  const where = parts.find((x) => x.addr)?.addr;
  const plate = $('ed-plate').value.trim();
  const k = kind || '(위반 내용)';
  return [
    `[위반 내용] ${k}`,
    `[발생 일시] ${when}`,
    `[발생 장소] ${where ? where + ' 부근' : '(장소를 적어 주세요)'}`,
    `[차량 번호] ${plate || '(차량 번호)'}`,
    '',
    `위 일시와 장소에서 ${plate || '해당'} 차량이 ${k}하는 장면을 블랙박스로 촬영하여 영상을 첨부합니다. 확인 후 조치 부탁드립니다.`,
  ].join('\n');
}

async function copyDraft() {
  const text = $('ed-draft').value;
  try { await navigator.clipboard.writeText(text); }
  catch {
    const t = $('ed-draft'); t.select(); document.execCommand('copy'); t.blur();
  }
  toast('신고 내용을 복사했어요. 안전신문고 내용 칸에 붙여 넣으세요');
}

/* ---------- 만들기 · 공유 · 저장 ---------- */
function exportKey() {
  const p = plan();
  return JSON.stringify([parts.map((x) => x.key), a.toFixed(1), b.toFixed(1), p.height, p.bps]);
}

function items() {
  const out = [];
  let off = 0;
  for (const p of parts) {
    const s = Math.max(0, a - off), e = Math.min(p.dur, b - off);
    if (e - s > 0.05) {
      const it = { input: p.input };
      if (s > 0.05) it.startMs = Math.round(s * 1000);
      if (e < p.dur - 0.05) it.endMs = Math.round(e * 1000);
      out.push(it);
    }
    off += p.dur;
  }
  return out;
}

async function make() {
  const key = exportKey();
  if (made && made.key === key) return made;
  if (!Capacitor.isNativePlatform()) throw new Error('신고용 영상은 설치된 앱에서 만들 수 있어요');
  if (parts.some((p) => !p.input)) throw new Error('이 영상은 다시 불러와 주세요');
  const list = items();
  if (!list.length) throw new Error('구간이 너무 짧아요');
  const { i, local } = locate(a);
  const name = shareName(parts[i].start + local * 1000).replace('blackbox_', 'report_');
  try { await Filesystem.rmdir({ path: 'report', directory: Directory.Cache, recursive: true }); } catch {}
  await Filesystem.mkdir({ path: 'report', directory: Directory.Cache, recursive: true });
  const out = await absUri(`report/${name}`, Directory.Cache);
  const p = plan();
  busy = true; renderAll();
  const bar = $('ed-progress'); bar.classList.remove('hidden');
  const setP = (x) => { $('ed-progress-fill').style.width = x + '%'; $('ed-progress-text').textContent = `신고용 영상 만드는 중… ${x}%`; };
  setP(0);
  try {
    const r = await exportClips(list, out, { height: p.height || undefined, videoBitrate: p.bps }, setP);
    made = { key, uri: out, size: r.size, name };
    return made;
  } finally {
    busy = false; bar.classList.add('hidden'); renderAll();
  }
}

const SAFE_PKG = 'kr.go.safepeople'; // 안전신문고 앱(행정안전부)

/** 안전신문고로 신고: 영상을 만들어 안전신문고 앱으로 바로 보낸다. 앱이 영상 받기를 지원하지 않으면 갤러리에 저장하고 앱을 연다 */
async function doReport() {
  stopPreview();
  const m = await make();
  if (m.size > LIMIT_MB * 1_000_000) { toast(`만든 파일이 ${(m.size / 1e6).toFixed(0)}MB라 한도를 넘어요. 자동 맞춤을 골라 주세요`); return; }
  const text = $('ed-draft').value;
  try { await navigator.clipboard.writeText(text); } catch {}
  if (!Capacitor.isNativePlatform()) return;
  const r = await Device.sendToApp({ pkg: SAFE_PKG, path: m.uri, text });
  if (r.mode === 'sent') { toast('안전신문고로 영상을 보냈어요. 신고 내용은 복사되어 있어요'); return; }
  if (r.mode === 'notInstalled') { toast('안전신문고 앱이 없어서 설치 화면을 열어요'); await Device.openApp({ pkg: SAFE_PKG }); return; }
  // 앱이 영상 받기를 지원하지 않으면: 갤러리에 저장해 두고 앱만 연다
  await Device.saveVideo({ path: m.uri, name: m.name });
  toast("영상을 갤러리 '블랙박스' 앨범에 저장했어요. 안전신문고에서 첨부해 주세요 (신고 내용은 복사됨)");
  setTimeout(() => Device.openApp({ pkg: SAFE_PKG }).catch(() => {}), 1200);
}

/** 다른 앱(카카오톡 등)으로 공유 */
async function doShare() {
  stopPreview();
  const m = await make();
  await Share.share({ title: '안전신문고 신고 영상', files: [m.uri] });
}

async function doSave() {
  stopPreview();
  const m = await make();
  if (!Capacitor.isNativePlatform()) return;
  await Device.saveVideo({ path: m.uri, name: m.name });
  toast(`갤러리 '블랙박스' 앨범에 저장했어요 (${(m.size / 1e6).toFixed(1)}MB)`);
}

/* ---------- 보관함 선택 창 ---------- */
function openPicker() {
  const list = [...getClips()].sort((x, y) => y.start - x.start).slice(0, 60);
  $('ed-picker-list').innerHTML = list.length ? list.map((c) => {
    const d = new Date(c.start);
    return `<button class="ed-pick" data-id="${esc(c.id)}"><b>${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}</b><span>${mmssShort(c.dur)} · ${c.locked ? '잠금 · ' : ''}${esc(c.addr || c.tag || '')}</span></button>`;
  }).join('') : '<div class="empty">보관함에 영상이 없어요</div>';
  $('ed-picker').classList.remove('hidden');
}

/** 영상 비율에 맞게 미리보기 칸 크기 맞춤(세로 영상도 크게) */
function fitView() {
  const el = v();
  if (el.videoWidth && el.videoHeight) el.style.aspectRatio = `${el.videoWidth} / ${el.videoHeight}`;
}

/** 보관함에서 '신고' 버튼으로 바로 열기 */
export async function editClip(id, range) {
  const c = getClips().find((x) => x.id === id);
  if (!c) return;
  stopPreview();
  await loadClip(c);
  if (range && (range.a > 0.3 || range.b < total - 0.3)) {
    a = Math.max(0, Math.min(range.a, total)); b = Math.max(a + 0.5, Math.min(range.b, total));
    $('ed-adjust').open = false;
    await showAt(a);
    renderAll();
  }
}

export function initEditor() {
  const run = (f) => () => Promise.resolve().then(f).catch((e) => { if (!String(e?.message).includes('cancel')) toast('오류: ' + e.message); });
  $('ed-from-lib').onclick = openPicker;
  $('ed-picker-close').onclick = () => $('ed-picker').classList.add('hidden');
  $('ed-picker').onclick = (e) => { if (e.target.id === 'ed-picker') $('ed-picker').classList.add('hidden'); };
  $('ed-picker-list').onclick = (e) => {
    const btn = e.target.closest('.ed-pick'); if (!btn) return;
    $('ed-picker').classList.add('hidden');
    editClip(btn.dataset.id).catch((err) => toast('오류: ' + err.message));
  };
  $('ed-from-gal').onclick = run(pickGallery);
  $('ed-file').onchange = onWebFile;
  $('ed-prev').onclick = run(() => join(-1));
  $('ed-next').onclick = run(() => join(1));
  $('ed-play').onclick = run(togglePreview);
  const el = v();
  el.addEventListener('timeupdate', onTime);
  el.addEventListener('loadedmetadata', fitView);
  window.addEventListener('report-clip', (e) => editClip(e.detail.id, e.detail).catch((err) => toast('오류: ' + err.message)));
  el.addEventListener('ended', () => onEnded());
  // 구간 막대: 손잡이 근처를 잡으면 시작/끝을 끌고, 다른 곳은 재생 위치 이동. 끄는 동안 영상이 그 장면을 보여 줌
  const bar = $('ed-tbar');
  let drag = null, busy = false, want = null;
  const timeAt = (x) => { const r = bar.getBoundingClientRect(); return Math.max(0, Math.min(1, (x - r.left) / r.width)) * total; };
  const show = (t) => { want = t; if (busy) return; busy = true; showAt(want).finally(() => { busy = false; if (want !== pos && want != null) show(want); }); };
  const move = (x) => {
    const t = timeAt(x);
    if (drag === 'a') { a = Math.max(0, Math.min(t, b - 0.5)); show(a); renderAll(); }
    else if (drag === 'b') { b = Math.min(total, Math.max(t, a + 0.5)); show(b); renderAll(); }
    else show(t);
  };
  bar.addEventListener('pointerdown', (e) => {
    if (!total) return;
    stopPreview();
    const r = bar.getBoundingClientRect();
    const xa = r.left + (a / total) * r.width, xb = r.left + (b / total) * r.width;
    const da = Math.abs(e.clientX - xa), db = Math.abs(e.clientX - xb);
    drag = Math.min(da, db) <= 28 ? (da <= db ? 'a' : 'b') : 'seek';
    bar.setPointerCapture(e.pointerId); bar.classList.add('dragging');
    move(e.clientX);
  });
  bar.addEventListener('pointermove', (e) => { if (drag) move(e.clientX); });
  const end = () => { drag = null; bar.classList.remove('dragging'); };
  bar.addEventListener('pointerup', end); bar.addEventListener('pointercancel', end);
  $('ed-set-start').onclick = () => { a = Math.min(pos, b - 0.5); if (a < 0) a = 0; renderAll(); toast('지금 장면을 시작으로 정했어요'); };
  $('ed-set-end').onclick = () => { b = Math.max(pos, a + 0.5); if (b > total) b = total; renderAll(); toast('지금 장면을 끝으로 정했어요'); };
  $('ed-quality').onclick = (e) => { const q = e.target.closest('[data-q]'); if (!q) return; quality = q.dataset.q; renderAll(); };
  $('ed-kinds').onclick = (e) => { const k = e.target.closest('[data-k]'); if (!k) return; kind = kind === k.dataset.k ? '' : k.dataset.k; draftEdited = false; renderAll(); };
  $('ed-plate').oninput = () => { draftEdited = false; $('ed-draft').value = draftText(); };
  $('ed-draft').oninput = () => { draftEdited = true; };
  $('ed-copy').onclick = run(copyDraft);
  $('ed-capture').onclick = run(async () => {
    stopPreview();
    const { i, local } = locate(pos);
    const p = parts[i];
    await openPlayer(p.clip || { id: p.key, start: p.start, addr: p.addr, dur: p.dur }, { src: p.src, t: local });
    toast('두 손가락으로 번호판을 확대한 뒤 "장면 사진 저장"을 누르세요');
  });
  $('ed-share').onclick = run(doReport);
  $('ed-other').onclick = run(doShare);
  $('ed-save').onclick = run(doSave);
  // 보관함에서 지워진 영상이 편집 중이면 비우기
  onClips((list) => {
    if (parts.some((p) => p.clip && !list.some((c) => c.id === p.clip.id))) {
      parts = []; stopPreview(); $('ed-main').classList.add('hidden'); $('ed-empty').classList.remove('hidden');
    }
  });
}
