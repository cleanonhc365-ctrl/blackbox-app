// 설정 화면
import { settings } from './settings.js';
import { enforceLimit, diagnose } from './store.js';
import { isRecording } from './drive.js';
import { toast } from './ui.js';
import { Capacitor, registerPlugin } from '@capacitor/core';
const Rec = registerPlugin('Rec');

const seg3 = (key, label, opts) => ({ type: 'seg', key, label, opts });
const tog = (key, label, sub, apk) => ({ type: 'tog', key, label, sub, apk });
const GROUPS = [
  { title: '녹화', items: [
    seg3('seg', '분할 주기', [[15, '15초'], [60, '1분'], [180, '3분']]),
    seg3('quality', '녹화 화질', [['720p', '720p'], ['1080p', '1080p'], ['4K', '4K 선명']]),
    seg3('orient', '화면 방향', [['자동', '자동 회전'], ['가로', '가로 고정'], ['세로', '세로 고정']]),
    tog('mic', '실내 음성 녹음', '끄면 대화 내용이 영상에 담기지 않아요'),
    tog('gps', '위치·주소·속도 각인', '영상 아래에 주소와 km/h를 함께 새겨요'),
  ] },
  { title: '자동 실행', items: [
    tog('autoCharge', '충전 연결 시 자동 녹화', '앱이 켜진 채 충전기를 꽂으면 녹화를 시작하고, 뽑고 1분 뒤 멈춰요'),
    tog('_bt', '차량 블루투스 연결 시 시작', '녹화 방식을 휴대폰 기본 카메라 엔진으로 바꾸는 다음 단계에서 추가돼요', true),
    tog('_bg', '화면을 꺼도 계속 녹화', '위와 같이 다음 단계에서 추가돼요', true),
  ] },
  { title: '주행 안전', items: [
    seg3('sens', '충격 감지 감도', [['낮음', '낮음'], ['보통', '보통'], ['높음', '높음']]),
    tog('wake', '화면 꺼짐 방지', '녹화 중에는 화면이 꺼지지 않아요'),
    tog('heatGuard', '과열 시 화질 낮춤', '휴대폰이 아주 뜨거울 때만 한 단계 낮춰요. 끄면 항상 고른 화질로 녹화'),
    tog('floatBadge', '앱을 닫아도 REC 표시', '다른 앱을 쓰는 동안 화면 위에 녹화 중 표시를 띄워요(처음 한 번 권한 허용)'),
    tog('oledAuto', '5분 후 OLED 절전 시계', '화면을 5분간 안 만지면 시계 화면으로 바꿔요'),
  ] },
  { title: '신고', items: [
    seg3('deadline', '신고 기한 안내', [[3, '3일'], [7, '7일'], [14, '14일']]),
  ] },
  { title: '저장 공간', items: [
    seg3('limitMB', '보관 한도', [[1024, '1GB'], [10240, '10GB'], [30720, '30GB']]),
    tog('fifo', '한도 초과 시 자동 정리', '잠금 영상은 지우지 않아요'),
  ] },
];

function render() {
  const body = document.getElementById('settings-body');
  body.innerHTML = GROUPS.map((g) => `<div class="group"><div class="group-title">${g.title}</div>${g.items.map((it) => {
    if (it.type === 'seg') {
      const v = settings.get(it.key);
      return `<div><div>${it.label}</div><div class="seg3">${it.opts.map(([val, lab]) => `<button data-k="${it.key}" data-v="${val}" class="${v === val ? 'on' : ''}">${lab}</button>`).join('')}</div></div>`;
    }
    const soon = it.key.startsWith('_');
    const on = soon ? false : settings.get(it.key);
    return `<div class="tog-row"><div><div>${it.label}${it.apk ? '<span class="apk">곧 추가</span>' : ''}</div><div class="sub">${it.sub}</div></div><button class="toggle ${on ? 'on' : ''}" data-t="${it.key}" aria-label="${it.label}" ${soon ? 'disabled' : ''}><span></span></button></div>`;
  }).join('')}</div>`).join('') + '<div class="group"><div class="group-title">문제 진단</div><button class="chip" id="btn-diag" style="min-height:44px">진단 정보 보기</button><pre id="diag-out" style="white-space:pre-wrap;font-size:12px;color:#C9CDD3;margin:0"></pre></div>' + '<div class="muted small" style="padding:0 4px">버전 0.5.2 · 새 녹화 엔진</div>';
}

/** '다른 앱 위에 표시' 권한이 없으면 설정 화면을 열어 준다 */
async function askOverlay() {
  if (!Capacitor.isNativePlatform()) return;
  const r = await Rec.overlayAllowed().catch(() => ({ allowed: true }));
  if (r.allowed) return;
  toast("목록에서 '주행 블랙박스'를 찾아 '다른 앱 위에 표시'를 허용해 주세요");
  setTimeout(() => Rec.requestOverlay().catch(() => {}), 1200);
}

export function initSettings() {
  if (settings.get('floatBadge')) setTimeout(askOverlayOnce, 4000);
  render();
  document.getElementById('settings-body').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || b.disabled) return;
    if (b.id === 'btn-diag') { const o = document.getElementById('diag-out'); o.textContent = '확인 중…'; diagnose().then((t) => (o.textContent = t)).catch((err) => (o.textContent = '진단 실패: ' + err.message)); return; }
    if (b.dataset.k) {
      const k = b.dataset.k; const raw = b.dataset.v;
      const val = typeof settings.get(k) === 'number' ? Number(raw) : raw;
      if (k === 'quality' && isRecording()) { toast('화질은 녹화를 멈춘 뒤 바꿀 수 있어요'); return; }
      settings.set(k, val);
      if (k === 'limitMB') enforceLimit();
    } else if (b.dataset.t) {
      const k = b.dataset.t, on = !settings.get(k);
      settings.set(k, on);
      if (k === 'floatBadge' && on) askOverlay();
    }
    render();
  });
}

// 처음 한 번만 자동으로 권한을 물어본다
function askOverlayOnce() {
  if (localStorage.getItem('bb.overlayAsked')) return;
  localStorage.setItem('bb.overlayAsked', '1');
  askOverlay();
}
