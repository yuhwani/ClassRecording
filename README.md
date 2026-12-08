# ClassRecording

수업을 실시간으로 받아쓰고, 끝난 뒤 Claude로 교정·번역·요약·핵심 정리·시험 대비 자료를 한국어로 만드는 개인용 앱.
설계는 [docs/DESIGN.md](docs/DESIGN.md), API는 [docs/API.md](docs/API.md)를 참고.

## 실행 (Docker)

```powershell
copy .env.example .env      # 처음 한 번. DATA_DIR은 OneDrive 밖으로 둔다
docker compose up -d --build
```

브라우저(Chrome 또는 Edge)로 http://localhost:8000 을 연다.

- 처음 녹음할 때 STT 모델을 내려받느라 1~3분 걸린다. 모델은 `models` 볼륨에 저장되어 다음부터는 바로 시작한다.
- Claude 기능을 쓰려면 **설정**에서 API 키를 등록한다. 키는 `DATA_DIR/.secrets.json`에만 저장된다.
- 강의자료 폴더를 연결하려면 `.env`에 `MATERIALS_DIR`을 지정하고 `docker compose up -d`를 다시 실행한다.

## 사용 흐름

1. **녹음 시작**: 과목, 날짜, 주 언어, 소리 가져올 곳(마이크 / 노트북 소리)을 고르고 시작한다.
   - 노트북 소리: 공유 창에서 강의 영상이 열린 탭을 고르고 '탭 오디오도 공유'를 켠다. 노트북은 음소거해도 된다.
2. **실시간 화면**: 자막이 쌓인다. `KO`/`EN` 배지는 구간별로 자동 감지된 언어다. ⭐ 버튼으로 중요한 시점을 표시한다.
3. **녹음 끝**: 고정밀 모델로 다시 받아쓰기가 자동으로 실행된다 (로컬, 무료).
4. **수업 상세**: [교정] [번역] [요약] [핵심 정리] [시험 대비]를 골라 실행한다. Claude는 이 버튼을 누를 때만 호출된다.
5. **파일 업로드**: 이미 받아둔 강의 영상이나 녹음을 올리면 받아쓰기 후 수업 목록에 추가된다.

## 개발

```powershell
# 백엔드 (Windows에서 직접 실행)
cd backend
python -m venv C:\ClassRecordingData\app-venv
C:\ClassRecordingData\app-venv\Scripts\pip install -r requirements.txt
$env:DATA_DIR="C:/ClassRecordingData/appdata"; C:\ClassRecordingData\app-venv\Scripts\python -m uvicorn app.main:app --port 8000

# 프론트 (다른 터미널, http://localhost:5173 — /api와 /ws는 8000으로 프록시)
cd frontend
pnpm install
pnpm dev

# 실시간 파이프라인 E2E 테스트 (WAV를 WebSocket으로 흘려보냄)
C:\ClassRecordingData\app-venv\Scripts\python backend\tests\e2e_live.py <16kHz mono wav> ko 1
```

STT 벤치마크는 [bench/STATUS.md](bench/STATUS.md) 참고.
