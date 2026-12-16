import { initStore, emptyDropped } from './store.js';
import { toast } from './ui.js';
import { initDrive } from './drive.js';
import { initLibrary } from './library.js';
import { initSettings } from './settingsView.js';
import { initEditor } from './editor.js';

const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');

/* 탭 이동 */
function goTab(name) {
  document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x.dataset.go === name));
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + name));
}
document.querySelector('.tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  goTab(b.dataset.go);
});
window.addEventListener('go-tab', (e) => goTab(e.detail));

/* OLED 절전 시계: 녹화는 계속, 화면만 검게 */
let oledTimer;
function oledTick() {
  const d = new Date();
  const days = ['일', '월', '화', '수', '목', '금', '토'];
  $('oled-time').textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  $('oled-sec').textContent = `${pad(d.getSeconds())}초`;
  $('oled-date').textContent = `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${days[d.getDay()]})`;
  const h = window.innerHeight;
  $('oled-inner').style.top = Math.round(h * [0.3, 0.26, 0.38, 0.32, 0.42][d.getMinutes() % 5]) + 'px'; // 번인 방지
}
function openOled() { $('oled').classList.remove('hidden'); oledTick(); oledTimer = setInterval(oledTick, 1000); }
function closeOled() { $('oled').classList.add('hidden'); clearInterval(oledTimer); }
$('btn-clock').onclick = openOled;
$('oled').onclick = closeOled;
window.addEventListener('oled-open', openOled);

(async () => {
  await initStore();
  initLibrary();
  initSettings();
  initEditor();
  initDrive();
  if (emptyDropped) toast(`이전 버전의 빈 영상 ${emptyDropped}개를 정리했어요`);
})();
