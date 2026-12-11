# ClassRecording

수업을 실시간으로 받아쓰고(강의자료 페이지와 함께), 끝난 뒤 Claude로 요약 노트와 정리 노트를 한국어로 만드는 개인용 앱.
설계는 [docs/DESIGN.md](docs/DESIGN.md), API는 [docs/API.md](docs/API.md)를 참고.

## 실행 (Docker)

```powershell
copy .env.example .env      # 처음 한 번. DATA_DIR은 OneDrive 밖으로 둔다
docker compose up -d --build
```

브라우저(Chrome 또는 Edge)로 http://localhost:8282 을 연다.

### 바탕화면 바로가기

```powershell
powershell -ExecutionPolicy Bypass -File scripts\make-shortcut.ps1   # 처음 한 번
```

바탕화면의 **ClassRecording** 아이콘을 누르면 `scripts/start-classrecording.ps1`이 실행된다.
Docker가 꺼져 있으면 켜고, 마지막 빌드 이후 코드가 바뀌었으면 다시 빌드하고, 앱이 응답하면 http://localhost:8282 을 연다.
이미 최신 상태로 실행 중이면 페이지만 연다. 마지막 빌드 기록은 `%LOCALAPPDATA%\ClassRecording\build.stamp`에 둔다.

- 처음 녹음할 때 STT 모델을 내려받느라 1~3분 걸린다. 모델은 `models` 볼륨에 저장되어 다음부터는 바로 시작한다.
- Claude 기능을 쓰려면 **설정**에서 API 키를 등록한다. 키는 `DATA_DIR/.secrets.json`에만 저장된다.
- 강의자료 폴더를 연결하려면 `.env`에 `MATERIALS_DIR`을 지정하고 `docker compose up -d`를 다시 실행한다.

### 집 데스크톱(NVIDIA GPU)에서 돌리고 노트북·태블릿으로 접속하기

계산은 데스크톱 GPU가 하고, 노트북이나 태블릿은 마이크로 소리를 보내고 화면만 보여 준다. 노트북이 뜨거워지거나 시끄러워지지 않는다.

**데스크톱 (처음 한 번)**

1. NVIDIA 드라이버, Docker Desktop(WSL2 엔진), Git, [Tailscale](https://tailscale.com/download)을 설치한다.
2. 프로젝트를 받고 `.env`를 만든다.
   ```powershell
   git clone https://github.com/yuhwani/ClassRecording.git
   cd ClassRecording
   copy .env.example .env      # DATA_DIR 등 경로 확인
   powershell -ExecutionPolicy Bypass -File scripts\make-shortcut.ps1
   ```
3. 바탕화면 **ClassRecording** 아이콘을 누른다. `nvidia-smi`가 되면 자동으로 GPU용으로 빌드한다(`docker-compose.gpu.yml`). 처음 빌드는 CUDA 라이브러리 때문에 오래 걸린다.
   설정 화면의 "실시간 받아쓰기 부하"에 "GPU로 받아쓰는 중"이 보이면 성공이다.
4. Tailscale 관리 페이지(DNS)에서 **MagicDNS**와 **HTTPS Certificates**를 켠다. 그다음 실행한다.
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\enable-remote.ps1 -NoSleep
   ```
   - 이 PC의 앱이 `https://<PC이름>.<tailnet>.ts.net` 주소로 열린다. 내 Tailscale 기기에서만 접속할 수 있다.
   - `-NoSleep`을 주면 전원이 연결된 동안 절전 모드로 들어가지 않는다. 수업 시간에 데스크톱이 깨어 있어야 하기 때문이다.
   - 되돌리려면 `tailscale serve --https=443 off`를 실행한다.

**노트북·태블릿**: Tailscale 앱으로 같은 계정에 로그인하고, 위 https 주소로 접속한다.
- 브라우저는 https 주소에서만 마이크를 허용한다. `http://100.x.x.x:8282`로 접속하면 녹음이 안 된다.
- 와이파이가 잠깐 끊겨도 녹음은 계속된다. 끊긴 동안의 소리는 다시 연결되면 데스크톱으로 이어서 보낸다.
- 태블릿·휴대폰 브라우저는 탭 소리 공유를 지원하지 않아서 마이크 녹음만 된다.

GPU가 있으면 실시간 설정이 자동으로 정확도 우선으로 바뀐다. 회색 자막은 1초마다 갱신되고, 확정 문장은 large-v3-turbo로 beam 5를 쓴다.
`.env`의 `STT_*` 값으로 바꿀 수 있고, CPU로 돌리려면 바로가기 스크립트에 `-NoGpu`를 준다.

## 사용 흐름

1. **실시간 녹음**: 과목, 날짜, 주 언어, 소리 가져올 곳(마이크 / 노트북 소리)을 고르고, 강의자료(PDF·PPT)가 있으면 불러온 뒤 시작한다.
   - 노트북 소리: 공유 창에서 강의 영상이 열린 탭을 고르고 '탭 오디오도 공유'를 켠다. 노트북은 음소거해도 된다.
2. **녹음 화면**: 왼쪽에 강의자료, 오른쪽에 자막. 페이지를 넘기면(← → 키) 자막에 `[ 7-12 ]`처럼 슬라이드가 함께 저장된다.
   - 자막 패널은 닫을 수 있고, '새 창으로 열기'로 별도 창에서 볼 수 있다. ⏸ 일시정지 / ▶ 재개, ⭐ 중요 표시.
   - 강의자료 없이도 녹음은 그대로 된다. 녹음 중에 자료를 불러올 수도 있다.
3. **녹음 끝**: 고정밀 모델로 다시 받아쓰기가 자동으로 실행된다 (로컬, 무료).
4. **수업 목록 → 수업**: [원본] [요약 노트] [정리 노트] 탭, 각각 `.txt` 다운로드.
   - 원본 탭의 **구체화 시작**: Claude가 원본과 강의자료로 요약 노트(수업 내용 / 중요 키워드 / 꼭 알아야 할 내용)와 정리 노트를 만든다. 한 번만 누를 수 있다.
     학생이 페이지를 늦게 넘긴 부분은 Claude가 내용에 맞는 슬라이드를 찾아서 정리한다.
   - **원본 삭제**: 받아쓰기와 녹음 파일을 지운다 (노트는 남음).

## 개발

```powershell
# 백엔드 (Windows에서 직접 실행)
cd backend
python -m venv C:\ClassRecordingData\app-venv
C:\ClassRecordingData\app-venv\Scripts\pip install -r requirements.txt
$env:DATA_DIR="C:/ClassRecordingData/appdata"; C:\ClassRecordingData\app-venv\Scripts\python -m uvicorn app.main:app --port 8282

# 프론트 (다른 터미널, http://localhost:5173 — /api와 /ws는 8282로 프록시)
cd frontend
pnpm install
pnpm dev

# 실시간 파이프라인 E2E 테스트 (WAV를 WebSocket으로 흘려보냄)
C:\ClassRecordingData\app-venv\Scripts\python backend\tests\e2e_live.py <16kHz mono wav> ko 1

# 장시간(1~2시간) 강의 점검: 실시간 속도로 흘려보내며 10분마다 지연을 출력
C:\ClassRecordingData\app-venv\Scripts\python backend\tests\long_run.py <16kHz mono wav> ko
```

STT 벤치마크는 [bench/STATUS.md](bench/STATUS.md) 참고.
