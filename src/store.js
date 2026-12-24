// 녹화 파일 저장소: 앱 전용 폴더(Directory.Data)/rec/*.mp4 + index.json
import { Capacitor, registerPlugin } from '@capacitor/core';
const Rec = registerPlugin('Rec');
import { Filesystem, Directory } from '@capacitor/filesystem';
import { settings } from './settings.js';
import { toStandardMp4, absUri } from './media.js';

const DIR = Directory.Data;
const INDEX = 'rec/index.json';
let clips = [];          // [{id,name,start,dur,size,locked,tag,addr,lat,lon,mime}]
const subs = new Set();
let saveChain = Promise.resolve();

const emit = () => subs.forEach((f) => f(clips));
export const onClips = (f) => { subs.add(f); f(clips); };
export const getClips = () => clips;

export async function initStore() {
  try { await Filesystem.mkdir({ path: 'rec', directory: DIR, recursive: true }); } catch {}
  try {
    const r = await Filesystem.readFile({ path: INDEX, directory: DIR, encoding: 'utf8' });
    clips = JSON.parse(r.data);
  } catch { clips = []; }
  emit();
  if (Capacitor.isNativePlatform()) {
    await dropEmpty();
    await syncNative();
    recoverOrphans();
    Rec.addListener('clip', (m) => addClip(m));
    Rec.addListener('deleted', (e) => { const ids = new Set(e.ids || []); if (ids.size) { clips = clips.filter((c) => !ids.has(c.id)); saveIndex(); } });
    Rec.addListener('locked', (e) => { const ids = new Set(e.ids || []); let ch = false; clips = clips.map((c) => (ids.has(c.id) && !c.locked ? ((ch = true), { ...c, locked: true, tag: c.tag === '주행' ? ({ shock: '충격 감지', mark: '위반' }[e.kind] || '수동 보호') : c.tag }) : c)); if (ch) saveIndex(); });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNative(); });
  }
}

function addClip(m) {
  if (!m || !m.id || clips.some((c) => c.id === m.id)) return;
  clips = [{ ...m, name: m.name || `rec/${m.id}.mp4` }, ...clips];
  saveIndex();
}

/** 네이티브 엔진이 화면 꺼진 동안 저장한 영상(메타 파일 .json)을 목록에 반영 */
async function syncNative() {
  let files = [];
  try { files = (await Filesystem.readdir({ path: 'rec', directory: DIR })).files.map((f) => f.name); } catch { return; }
  const names = new Set(files);
  let changed = false;
  // 파일이 없어진 기록 정리(보관 한도 정리 등)
  const keep = clips.filter((c) => names.has(c.name.replace('rec/', '')));
  if (keep.length !== clips.length) { clips = keep; changed = true; }
  for (const f of files.filter((n) => n.endsWith('.json') && n !== 'index.json')) {
    const id = f.replace('.json', '');
    if (!names.has(id + '.mp4')) continue;
    try {
      const m = JSON.parse((await Filesystem.readFile({ path: `rec/${f}`, directory: DIR, encoding: 'utf8' })).data);
      const i = clips.findIndex((c) => c.id === id);
      if (i < 0) { clips = [{ ...m, name: `rec/${id}.mp4` }, ...clips]; changed = true; }
      else if (m.locked && !clips[i].locked) { clips[i] = { ...clips[i], locked: true, tag: m.tag || clips[i].tag }; changed = true; }
    } catch {}
  }
  // 예전 영상에도 메타 파일을 만들어 두어 네이티브 보관 한도 정리가 잠금을 지키게
  for (const c of clips) if (!names.has(c.id + '.json')) Rec.writeMeta({ id: c.id, meta: c }).catch(() => {});
  if (changed) { clips.sort((a, b) => b.start - a.start); await saveIndex(); }
}

/** 예전 버전(0.3.4 이하)에서 내용 없이 저장된 빈 영상 기록을 정리 */
async function dropEmpty() {
  const keep = [];
  let dropped = 0;
  for (const c of clips) {
    let size = -1;
    try { size = (await Filesystem.stat({ path: c.name, directory: DIR })).size; } catch { size = 0; }
    if (size < 1024) { dropped++; try { await Filesystem.deleteFile({ path: c.name, directory: DIR }); } catch {} continue; }
    keep.push(size !== c.size ? { ...c, size } : c);
  }
  if (dropped || keep.some((c, i) => c !== clips[i])) { clips = keep; await saveIndex(); }
  emptyDropped = dropped;
}
export let emptyDropped = 0;

/** 앱이 녹화 중에 강제로 꺼졌을 때 남은 임시 파일을 영상으로 살려 낸다 */
async function recoverOrphans() {
  let files = [];
  try { files = (await Filesystem.readdir({ path: 'rec', directory: DIR })).files.map((f) => f.name); } catch { return; }
  for (const f of files.filter((n) => n.endsWith('.raw.mp4'))) {
    const id = f.replace('.raw.mp4', '');
    if (clips.some((c) => c.id === id)) continue;
    const raw = `rec/${f}`, name = `rec/${id}.mp4`;
    let size = 0, std = false, dur = 0;
    try {
      const r = await toStandardMp4(await absUri(raw, DIR), await absUri(name, DIR));
      size = r.size; std = true; dur = Math.round((r.durationMs || 0) / 1000);
      await Filesystem.deleteFile({ path: raw, directory: DIR }).catch(() => {});
    } catch {
      try { size = (await Filesystem.stat({ path: raw, directory: DIR })).size; await Filesystem.rename({ from: raw, to: name, directory: DIR, toDirectory: DIR }); } catch { continue; }
    }
    if (!size) continue;
    clips = [{ id, name, start: Number(id), dur, size, std, mime: 'video/mp4', tag: '복구됨', locked: false }, ...clips];
    await saveIndex();
  }
}

function saveIndex() {
  const snapshot = JSON.stringify(clips);
  saveChain = saveChain.then(() => Filesystem.writeFile({ path: INDEX, directory: DIR, data: snapshot, encoding: 'utf8' })).catch(() => {});
  emit();
  return saveChain;
}

// 주의: 녹화 형식 이름에 쉼표가 들어 있어(video/mp4;codecs=avc1,opus) 'base64,' 뒤를 잘라야 한다
const toB64 = (blob) => new Promise((ok, no) => {
  const r = new FileReader();
  r.onload = () => { const s = String(r.result); const i = s.indexOf('base64,'); ok(i >= 0 ? s.slice(i + 7) : ''); };
  r.onerror = no;
  r.readAsDataURL(blob);
});

/** 녹화 중인 한 구간을 파일로 조금씩(1초 단위) 이어 쓰는 작성기 */
export function createWriter(meta) {
  const name = `rec/${meta.id}.mp4`;
  const raw = `rec/${meta.id}.raw.mp4`; // 녹화 중 임시 파일(조각 mp4)
  const native = Capacitor.isNativePlatform();
  let chain = native ? Filesystem.writeFile({ path: raw, directory: DIR, data: '' }).catch(() => {}) : Promise.resolve();
  let size = 0;
  let appendErrors = 0, lastAppendError = '';
  const webParts = []; // 웹(개발용)에서는 모았다가 한 번에 저장
  return {
    name,
    append(blob) {
      size += blob.size;
      if (!native) { webParts.push(blob); return; }
      chain = chain.then(async () => {
        const data = await toB64(blob);
        if (data) await Filesystem.appendFile({ path: raw, directory: DIR, data });
      }).catch((e) => { appendErrors++; lastAppendError = String(e?.message || e); console.error('append', e); });
    },
    async finish(extra) {
      await chain;
      if (!native && size) await Filesystem.writeFile({ path: name, directory: DIR, data: await toB64(new Blob(webParts, { type: meta.mime })) });
      if (size === 0) { try { await Filesystem.deleteFile({ path: native ? raw : name, directory: DIR }); } catch {} return null; }
      let std = false, convertError = '';
      if (native) {
        // 표준 mp4(H.264 + AAC)로 변환해야 카카오톡·안전신문고에서 열린다
        try {
          const r = await toStandardMp4(await absUri(raw, DIR), await absUri(name, DIR));
          size = r.size || size; std = true;
          await Filesystem.deleteFile({ path: raw, directory: DIR }).catch(() => {});
        } catch (e) {
          convertError = String(e?.message || e);
          console.error('convert', e);
          await Filesystem.rename({ from: raw, to: name, directory: DIR, toDirectory: DIR }).catch(() => {});
        }
      }
      const clip = { ...meta, ...extra, name, size, std, mime: std ? 'video/mp4' : meta.mime, convertError, appendErrors, lastAppendError };
      clips = [clip, ...clips];
      await saveIndex();
      await enforceLimit();
      return clip;
    },
  };
}

export async function setLocked(id, locked) {
  clips = clips.map((c) => (c.id === id ? { ...c, locked } : c));
  const c = clips.find((x) => x.id === id);
  if (c && Capacitor.isNativePlatform()) Rec.writeMeta({ id, meta: c }).catch(() => {});
  await saveIndex();
}

export async function deleteClip(id) {
  const c = clips.find((x) => x.id === id);
  if (!c) return;
  try { await Filesystem.deleteFile({ path: c.name, directory: DIR }); } catch {}
  try { await Filesystem.deleteFile({ path: `rec/${id}.json`, directory: DIR }); } catch {}
  clips = clips.filter((x) => x.id !== id);
  await saveIndex();
}

/** 보관 한도를 넘으면 잠금 안 된 가장 오래된 영상부터 삭제(FIFO) */
export async function enforceLimit() {
  if (!settings.get('fifo')) return;
  if (Capacitor.isNativePlatform()) { await Rec.enforceLimit({ limitMB: settings.get('limitMB'), fifo: true }).catch(() => {}); return; }
  const limit = settings.get('limitMB') * 1048576;
  let total = clips.reduce((s, c) => s + c.size, 0);
  const oldestFirst = [...clips].filter((c) => !c.locked).sort((a, b) => a.start - b.start);
  for (const c of oldestFirst) {
    if (total <= limit) break;
    total -= c.size;
    await deleteClip(c.id);
  }
}

export const usage = () => {
  const locked = clips.filter((c) => c.locked).reduce((s, c) => s + c.size, 0);
  const all = clips.reduce((s, c) => s + c.size, 0);
  return { locked, normal: all - locked, all };
};

/** 재생/공유용 주소 */
export async function clipUri(c) {
  const { uri } = await Filesystem.getUri({ path: c.name, directory: DIR });
  return uri;
}
export async function playableSrc(c) {
  if (Capacitor.isNativePlatform()) return Capacitor.convertFileSrc(await clipUri(c));
  const r = await Filesystem.readFile({ path: c.name, directory: DIR });
  const bin = atob(r.data); const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([u8], { type: c.mime || 'video/mp4' }));
}

/** 문제 진단: 최근 영상 파일의 실제 상태를 글로 정리 */
export async function diagnose() {
  const lines = [`기록된 영상 ${clips.length}개`];
  try {
    const files = (await Filesystem.readdir({ path: 'rec', directory: DIR })).files;
    lines.push('폴더: ' + files.map((f) => `${f.name}(${Math.round((f.size || 0) / 1024)}KB)`).slice(0, 8).join(', '));
  } catch (e) { lines.push('폴더 읽기 실패: ' + e.message); }
  for (const c of [...clips].sort((a, b) => b.start - a.start).slice(0, 3)) {
    let st = '?', head = '?';
    try { st = Math.round((await Filesystem.stat({ path: c.name, directory: DIR })).size / 1024) + 'KB'; } catch (e) { st = '없음(' + e.message + ')'; }
    try {
      const r = await Filesystem.readFile({ path: c.name, directory: DIR, offset: 0, length: 12 });
      const bin = atob(typeof r.data === 'string' ? r.data.slice(0, 16) : ''); head = [...bin.slice(0, 12)].map((ch) => (ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) < 127 ? ch : '.')).join('');
    } catch (e) { head = '읽기 실패'; }
    lines.push(`- ${c.id}: 기록 ${Math.round(c.size / 1024)}KB / 실제 ${st} / 변환 ${c.std ? '성공' : '실패'}${c.convertError ? ' [' + c.convertError + ']' : ''} / 쓰기 오류 ${c.appendErrors ?? '?'}${c.lastAppendError ? ' [' + c.lastAppendError + ']' : ''} / 형식 ${c.mime} / 머리 "${head}"`);
  }
  return lines.join('\n');
}

/* ---------- 신고 표시(위반 순간) ---------- */
// 주행 중 '신고' 버튼을 누른 시각들. 영상과는 시각으로 짝지어요
const MARKS = 'bb.marks.v1';
let marks = JSON.parse(localStorage.getItem(MARKS) || '[]');
export function addMark(t = Date.now()) {
  marks = [...marks.filter((x) => t - x < 60 * 86400000), t]; // 60일 지난 표시는 정리
  localStorage.setItem(MARKS, JSON.stringify(marks));
  emit();
}
/** 이 영상 안에 있는 신고 표시들(영상 시작부터 초) */
export function marksIn(c) {
  const end = c.start + Math.max(1, c.dur || 0) * 1000 + 1500;
  return marks.filter((t) => t >= c.start - 500 && t <= end).map((t) => Math.max(0, (t - c.start) / 1000));
}
