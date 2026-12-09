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
