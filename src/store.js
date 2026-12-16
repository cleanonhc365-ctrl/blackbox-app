// 녹화 파일 저장소: 앱 전용 폴더(Directory.Data)/rec/*.mp4 + index.json
import { Capacitor } from '@capacitor/core';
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
  if (Capacitor.isNativePlatform()) recoverOrphans();
}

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

const toB64 = (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = no; r.readAsDataURL(blob); });

/** 녹화 중인 한 구간을 파일로 조금씩(1초 단위) 이어 쓰는 작성기 */
export function createWriter(meta) {
  const name = `rec/${meta.id}.mp4`;
  const raw = `rec/${meta.id}.raw.mp4`; // 녹화 중 임시 파일(조각 mp4)
  const native = Capacitor.isNativePlatform();
  let chain = native ? Filesystem.writeFile({ path: raw, directory: DIR, data: '' }).catch(() => {}) : Promise.resolve();
  let size = 0;
  const webParts = []; // 웹(개발용)에서는 모았다가 한 번에 저장
  return {
    name,
    append(blob) {
      size += blob.size;
      if (!native) { webParts.push(blob); return; }
      chain = chain.then(async () => {
        const data = await toB64(blob);
        if (data) await Filesystem.appendFile({ path: raw, directory: DIR, data });
      }).catch((e) => console.error('append', e));
    },
    async finish(extra) {
      await chain;
      if (!native && size) await Filesystem.writeFile({ path: name, directory: DIR, data: await toB64(new Blob(webParts, { type: meta.mime })) });
      if (size === 0) { try { await Filesystem.deleteFile({ path: native ? raw : name, directory: DIR }); } catch {} return null; }
      let std = false;
      if (native) {
        // 표준 mp4(H.264 + AAC)로 변환해야 카카오톡·안전신문고에서 열린다
        try {
          const r = await toStandardMp4(await absUri(raw, DIR), await absUri(name, DIR));
          size = r.size || size; std = true;
          await Filesystem.deleteFile({ path: raw, directory: DIR }).catch(() => {});
        } catch (e) {
          console.error('convert', e);
          await Filesystem.rename({ from: raw, to: name, directory: DIR, toDirectory: DIR }).catch(() => {});
        }
      }
      const clip = { ...meta, ...extra, name, size, std, mime: std ? 'video/mp4' : meta.mime };
      clips = [clip, ...clips];
      await saveIndex();
      await enforceLimit();
      return clip;
    },
  };
}

export async function setLocked(id, locked) {
  clips = clips.map((c) => (c.id === id ? { ...c, locked } : c));
  await saveIndex();
}

export async function deleteClip(id) {
  const c = clips.find((x) => x.id === id);
  if (!c) return;
  try { await Filesystem.deleteFile({ path: c.name, directory: DIR }); } catch {}
  clips = clips.filter((x) => x.id !== id);
  await saveIndex();
}

/** 보관 한도를 넘으면 잠금 안 된 가장 오래된 영상부터 삭제(FIFO) */
export async function enforceLimit() {
  if (!settings.get('fifo')) return;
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
