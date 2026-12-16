# 주행 블랙박스 & 안전신문고 편집기 (APK 준비 프로젝트)

지금 이 폴더는 **APK를 만들 수 있는 뼈대**입니다. 안에 든 화면은 "카메라 점검" 화면 하나뿐이고,
시안이 확정되면 실제 5개 화면(주행 / OLED 시계 / 보관함 / 신고편집 / 설정)으로 채웁니다.

구조: 웹 기술(HTML/JS, Vite)로 앱을 만들고 → **Capacitor**가 그걸 안드로이드 앱(APK)으로 감쌉니다.
같은 코드로 PWA(웹)와 APK를 둘 다 만들 수 있어요.

```
blackbox-app/
├─ index.html, src/          ← 앱 화면과 기능 (웹 코드)
├─ capacitor.config.json     ← 앱 이름·패키지명 설정
├─ android/                  ← 안드로이드 프로젝트 (자동 생성, 권한 설정 포함)
└─ .github/workflows/        ← GitHub에서 APK를 자동으로 빌드하는 설정
```

---

## APK 만드는 방법 (둘 중 하나)

### 방법 A. 내 컴퓨터에 아무것도 안 깔고 만들기 (추천)
GitHub이 대신 빌드해 줍니다. 무료입니다.

1. GitHub에 새 저장소(private)를 만들고 이 폴더 내용을 올립니다. (Claude에게 "GitHub에 올려줘"라고 하면 해 드려요)
2. 저장소의 **Actions** 탭 → **APK 빌드 (테스트용)** → **Run workflow** 클릭
3. 5~10분 뒤 완료된 실행을 열고 맨 아래 **blackbox-debug-apk** 를 내려받아 압축을 풉니다.
4. `app-debug.apk` 를 휴대폰으로 옮겨 설치합니다. ("출처를 알 수 없는 앱 설치 허용" 필요)

### 방법 B. 내 컴퓨터에서 직접 만들기
1. 설치: [Node.js 24 이상](https://nodejs.org), [Android Studio](https://developer.android.com/studio)
2. 이 폴더에서 터미널을 열고:
   ```
   npm install
   npm run cap:sync
   npx cap open android
   ```
3. Android Studio가 열리면 상단 메뉴 **Build → Build APK(s)**.

### 휴대폰에서 웹(PWA)으로 먼저 보기
```
npm install
npm run dev
```
같은 와이파이의 휴대폰에서 표시되는 주소로 접속. (카메라는 https 또는 APK에서만 동작하는 경우가 많아요)

---

## 첫 APK 설치 후 확인할 것 (카메라 점검 화면)
1. **카메라 켜기** → 카메라·마이크 권한 허용 창이 뜨는지
2. 화면 왼쪽 아래 날짜·시간이 초 단위로 바뀌는지
3. **10초 테스트 녹화** → 끝나면 공유창이 뜨고, 아래 상태 줄에 `video/mp4` 인지 `video/webm` 인지 표시됨
   → 이 값을 알려주시면 기기에 맞는 저장 형식을 정합니다.

## 정식 배포(구글 플레이)는 나중에
지금 만드는 건 **테스트용(debug) APK**입니다. 플레이스토어에 올리려면 서명 키(keystore)를 만들어
release 빌드를 해야 합니다. 서명 키 파일은 절대 GitHub에 올리지 마세요 (.gitignore에 이미 막아 둠).
