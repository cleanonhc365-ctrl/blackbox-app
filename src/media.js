// 네이티브 영상 변환(Media3 Transformer) 래퍼
import { registerPlugin, Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';

const Media = registerPlugin('Media');
let queue = Promise.resolve();

export const absUri = async (path, directory) => (await Filesystem.getUri({ path, directory })).uri;

/** 표준 mp4로 변환(순서대로 하나씩). opts: startMs, endMs, height, videoBitrate */
export function toStandardMp4(inputUri, outputUri, opts = {}) {
  if (!Capacitor.isNativePlatform()) return Promise.reject(new Error('설치된 앱에서만 변환할 수 있어요'));
  const job = queue.then(() => Media.toStandardMp4({ input: inputUri, output: outputUri, ...opts }));
  queue = job.catch(() => {});
  return job;
}

const pad = (n) => String(n).padStart(2, '0');
export const shareName = (t) => { const d = new Date(t); return `blackbox_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.mp4`; };

/** 공유용 파일을 캐시 폴더에 보기 좋은 이름으로 준비 */
export async function prepareShareFile(clip) {
  const name = `share/${shareName(clip.start)}`;
  try { await Filesystem.rmdir({ path: 'share', directory: Directory.Cache, recursive: true }); } catch {}
  await Filesystem.mkdir({ path: 'share', directory: Directory.Cache, recursive: true });
  if (clip.std) {
    await Filesystem.copy({ from: clip.name, directory: Directory.Data, to: name, toDirectory: Directory.Cache });
  } else {
    await toStandardMp4(await absUri(clip.name, Directory.Data), await absUri(name, Directory.Cache));
  }
  return absUri(name, Directory.Cache);
}
