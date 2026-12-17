// 설정값: 휴대폰(localStorage)에 저장
const DEFAULTS = {
  seg: 60,          // 분할 주기(초): 15 / 60 / 180
  quality: '1080p', // 720p / 1080p / 4K
  mic: true,        // 실내 음성 녹음
  gps: true,        // 위치·주소·속도 각인
  sens: '보통',     // 충격 감도
  wake: true,       // 화면 꺼짐 방지
  oledAuto: true,   // 5분 후 OLED 절전 시계
  limitMB: 30720,   // 보관 한도(기본 30GB)
  fifo: true,       // 한도 초과 시 자동 정리
  lens: '기본',     // 카메라 렌즈
  orient: '자동',   // 화면 방향: 자동 / 가로 / 세로
  autoCharge: true, // 충전 연결 시 자동 녹화
  heatGuard: true,  // 과열 시 화질 낮춤
  floatBadge: true, // 앱을 닫아도 다른 앱 위에 REC 표시
  deadline: 7,      // 신고 기한 안내(일)
};
const KEY = 'bb.settings.v1';
let cur = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
// v0.3.2: 보관 한도 기본값을 30GB로 올림(예전 1GB 이하 설정은 한 번만 30GB로 바꿈)
if (cur.quality === '절약') cur.quality = '720p';
if (!cur.limitV2) { cur = { ...cur, limitMB: 30720, limitV2: true }; localStorage.setItem(KEY, JSON.stringify(cur)); }
const subs = new Set();

export const settings = {
  get: (k) => cur[k],
  all: () => ({ ...cur }),
  set(k, v) { cur = { ...cur, [k]: v }; localStorage.setItem(KEY, JSON.stringify(cur)); subs.forEach((f) => f(k, v)); },
  onChange: (f) => subs.add(f),
};

export const QUALITY = {
  '4K': { w: 3840, h: 2160, bps: 20_000_000 },
  '1080p': { w: 1920, h: 1080, bps: 8_000_000 },
  '720p': { w: 1280, h: 720, bps: 3_500_000 },
  '절약': { w: 1280, h: 720, bps: 2_000_000 },
};
export const SENS_G = { '낮음': 2.0, '보통': 1.3, '높음': 0.8 }; // 중력 제외 가속도(g) 기준
