# Phase 0 STT 벤치마크 진행 상황

마지막 업데이트: 2026-12-08 (사용자 이동으로 일시 중지)

## 완료
- 벤치마크 환경: `C:\ClassRecordingData\bench\.venv` (Python 3.12)
  - 설치됨: torch 2.15 (CPU), transformers 4.57.6, faster-whisper 1.2.1, qwen-asr 0.0.6, openvino(-genai) 2026.5, optimum-intel 2.3, yt-dlp, imageio-ffmpeg, jiwer
- 테스트 데이터: `C:\ClassRecordingData\bench\data\` (`prepare_data.py`로 생성)
  | 이름 | 내용 | 길이 |
  |---|---|---|
  | `en_mit` | MIT 6.0001 Lecture 1 (영어), 수동 자막 | 595초 |
  | `ko_coding` | 조코딩 파이썬 1강 (한국어 + IT 영어 용어), 수동 자막 | 599초 |
  | `ko_prof` | 나민애 교수 세바시 강연 (한국어), 수동 자막 | 596초 |
  | `mix` | 위 세 개를 한/영 번갈아 이어 붙임 (언어 전환 테스트, 구간별 언어 정답 포함) | 345초 |
  - 각각 `.wav`(16kHz mono), `.ref.txt`(정답 원고), `.cues.json`(타임스탬프, 언어)

## 2026-12-08 오후 재개
- `run_stt.py`, `score.py`, `codeswitch.py` 작성. 배치 1 실행 중 (로그: `C:\ClassRecordingData\bench\batch1.log`)
  - 순서: fw:large-v3-turbo → qwen:Qwen/Qwen3-ASR-1.7B → fw:large-v3 → fw:medium → fw:small
- 이 노트북은 HTTPS 검사 때문에 `truststore.inject_into_ssl()`이 필요하다. 또 faster-whisper와 PyAV 버전이 맞지 않아서 오디오는 numpy 배열로 넘긴다.
- 시스템 소리 캡처와 음소거 테스트 완료: 음소거나 볼륨 0에서도 원음 그대로 캡처된다 (DESIGN §10).
- 남은 일: 배치 결과 채점, codeswitch 튜닝 (주 언어 ko/en × 기준값), OpenVINO GPU/NPU 속도, Cohere Transcribe

## 다음 할 일 (초기 목록)
1. 엔진별 받아쓰기 스크립트 작성 (`bench/run_stt.py`)
   - faster-whisper: large-v3, large-v3-turbo, medium, small (CPU int8)
   - Qwen3-ASR-1.7B (CPU)
   - Cohere Transcribe 2B (모델 카드에서 사용법 확인 필요)
   - OpenVINO Whisper: Arc GPU / NPU 속도 (turbo는 NPU looping 버그 주의)
2. 채점 스크립트 (`bench/score.py`): 한국어 CER, 영어 WER, 실시간 배수, mix의 구간별 언어 감지 정확도
3. 구간별 언어 감지(주 언어 쪽으로 치우친 기준값) 로직을 mix로 튜닝
4. "STT + Claude 교정" 결과 오류율 비교 (Claude 호출은 사용자 확인 후)
5. DESIGN.md §11의 추가 요구사항 검토 (시스템 소리 캡처, 음소거 영향)
