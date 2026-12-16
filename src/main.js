// 카메라 점검용 최소 기능: 프리뷰 + 타임스탬프 각인(Canvas 합성) + 10초 녹화 후 저장/공유
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

const canvas = document.getElementById('out');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');
const video = document.createElement('video');
video.playsInline = true; video.muted = true;
let stream = null;
const facing = 'environment'; // 휴대폰 뒷면 카메라(도로 방향)만 사용

const pad = (n) => String(n).padStart(2, '0');
const stamp = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const say = (t) => { statusEl.textContent = t; };

async function startCamera() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: true,
  });
  video.srcObject = stream; await video.play();
  say('카메라 켜짐');
}

function draw() {
  if (video.readyState >= 2) {
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const t = stamp();
    ctx.font = 'bold 32px monospace';
    const w = ctx.measureText(t).width + 20;
    ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(16, canvas.height - 60, w, 44);
    ctx.fillStyle = '#fff'; ctx.fillText(t, 26, canvas.height - 27);
  }
  requestAnimationFrame(draw);
}
requestAnimationFrame(draw);

async function testRecord() {
  if (!stream) await startCamera();
  const out = canvas.captureStream(30);
  stream.getAudioTracks().forEach((a) => out.addTrack(a));
  const type = ['video/mp4;codecs=avc1', 'video/webm;codecs=vp9', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
  const rec = new MediaRecorder(out, { mimeType: type, videoBitsPerSecond: 5_000_000 });
  const chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec.onstop = async () => {
    const blob = new Blob(chunks, { type });
    const ext = type.startsWith('video/mp4') ? 'mp4' : 'webm';
    const name = `test_${stamp().replace(/[: ]/g, '-')}.${ext}`;
    say(`녹화 완료 ${(blob.size / 1048576).toFixed(1)}MB · ${type}`);
    if (Capacitor.isNativePlatform()) {
      const data = await blobToBase64(blob);
      const saved = await Filesystem.writeFile({ path: name, data, directory: Directory.Documents });
      await Share.share({ title: '테스트 영상', url: saved.uri });
    } else {
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
    }
  };
  rec.start(1000); say('녹화 중… 10초');
  setTimeout(() => rec.stop(), 10_000);
}

const blobToBase64 = (b) => new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.readAsDataURL(b); });

document.getElementById('start').onclick = () => startCamera().catch((e) => say('카메라 오류: ' + e.message));
document.getElementById('rec').onclick = () => testRecord().catch((e) => say('녹화 오류: ' + e.message));
