# 공개 전환 계획 (Public release plan)

작성일: 2026-12-14. 이 문서는 `jenemia/tossinvest` 를 public 저장소로 바꾸기 전에 할 일을 정리한다.

## 목표

1. 한국에서 증권 리포트·상담으로 수익을 내려면 별도의 허가(등록·신고)가 필요할 수 있다는 점을 분명히 알린다.
2. 특정 맥·사용자·경로에 묶인 부분을 덜어내 누구나 클론해서 돌릴 수 있게 한다.
3. Claude Code 하나에 묶인 LLM 호출을 여러 LLM CLI 로 바꿔 쓸 수 있는 창구로 만든다.
4. 인기 오픈소스 수준의 영어·한국어 README 와 기본 문서(라이선스·기여·보안·CI)를 갖춘다.

## 1. 점검 결과 (공개 전 보안·개인정보)

전체 git 이력(커밋 37개, 지금까지 저장소에 있었던 파일 147개)을 검사했다.

| 항목 | 결과 |
|---|---|
| API 키·토큰·비밀번호·개인키 패턴 (`sk-`, `ghp_`, `AKIA`, `xox`, `AIza`, `BEGIN … KEY`, `client_secret`, `Bearer …` 등) | **발견 없음** |
| 계좌번호·휴대폰 번호 형식 | **발견 없음** |
| 실제 잔고·체결 데이터(`data-store/`) | 이력에 커밋된 적 없음 (`.gitignore` 로 제외돼 있음) |
| 개인 맥의 홈 폴더 경로, Homebrew 경로, 사용자 이름이 들어간 launchd 이름 | 현재 코드에 10여 곳 → **이 PR 에서 제거** (이력에는 남음) |
| 개인 Tailscale 주소 | 예전 README 에 있었음 → **이 PR 에서 제거** (이력에는 남음) |
| 커밋 작성자 이메일 | 모든 커밋에 개인 Gmail 주소가 기록돼 있음 → 공개하면 누구나 볼 수 있음 (아래 "결정할 일" 참고) |
| 다른 개인 서비스의 알림 토큰 경로 | **이 PR 에서 제거**, 알림은 선택 설정(`NOTIFY_URL`)으로 바꿈 |

## 2. 이 PR 에서 한 일

### 법적 고지
- [DISCLAIMER.md](../DISCLAIMER.md) (한국어·영어): 투자 권유 아님, 유료 제공 시 유사투자자문업 신고(자본시장법 제101조)·투자자문업 등록(제6조 제7항)·투자일임업 등록(제6조 제8항)이 필요할 수 있음, 2024-08-14 시행 개정(양방향 유료 채널은 투자자문업으로 규율), 처벌 수준, 확인하지 못한 부분과 전문가 상담 권고, 비공식 API·약관 위험. 금융위원회 보도자료와 조문 출처를 달았다.
- 두 README 맨 위에 경고 상자를 넣었다.

### 기기 의존성 제거
- 실행 파일 경로(`claude`, `tossctl`, `git`, Chrome)를 고정 경로 대신 `PATH`·환경변수로 찾는다. Chrome 은 운영체제별 기본 위치를 쓴다.
- 사용자 이름이 박힌 launchd plist 4개와 `swing/launchd/install.sh` 를 지우고, 저장소 위치·사용자·node/python 경로로 plist 를 만들어 주는 [`scripts/launchd.sh`](../scripts/launchd.sh) 하나로 바꿨다(`print`·`install`·`uninstall`·`list`). 이름 앞부분은 `LABEL_PREFIX`(기본 `com.tossinvest`).
- 조건 감시의 푸시 알림을 선택 기능으로 바꿨다(`NOTIFY_URL` 이 없으면 화면 이력에만 남음).
- 한 `.env` 를 여러 서버가 같이 읽을 수 있게 포트 변수를 `ANALYST_PORT`·`WEB_PORT` 로 나눴다(예전 `PORT` 도 읽음).
- 리눅스 컨테이너에서 실패하던 로그인 취소 시험을 고쳤다(끝난 프로세스가 좀비로 남는 경우를 죽은 것으로 본다).

### LLM CLI 연결 창구
- Node: [`analyst/core/llm.mjs`](../analyst/core/llm.mjs) — `claude`(기본)·`codex`·`gemini`·`command` 어댑터. 명령 조립(`buildInvocation`)과 출력 해석(`parseOutput`)을 나눠 시험할 수 있게 했다. 기존 `runClaude` 이름은 그대로 둬서 서비스 코드는 바꾸지 않았다.
- Python: [`llmcli/`](../llmcli/__init__.py) — swing·value 봇이 같이 쓰는 같은 규칙의 어댑터.
- 환경변수: `LLM_PROVIDER`, `LLM_BIN`, `LLM_MODEL`, `LLM_COMMAND`, `LLM_EXTRA_ARGS`. 예전 `CLAUDE`·`REPORT_MODEL` 도 읽는다.
- Codex·Gemini 플래그는 공식 문서(2026-12 기준)로 확인했지만 실제 CLI 로 실행해 보지는 않았다 → README 에 **실험적**으로 표시.

### 문서·품질
- `README.md`(영어, 기본)와 `README.ko.md`(한국어): 소개, 특징, 모듈 표, 구조도(mermaid), 빠른 시작, LLM 지원 표, 설정, 시험, 안전장치, 감사의 말.
- 기존의 자세한 한국어 README 는 [docs/ko/guide.md](ko/guide.md) 로 옮기고 개인 환경 내용을 일반화했다.
- `LICENSE`(MIT), `CONTRIBUTING.md`, `SECURITY.md`, `.env.example`, GitHub Actions 시험(Node 22·24, Python 3.11·3.13, launchd 스크립트 검사).
- 시험: Node 70개, Python 47개 모두 통과(이 환경, Node 22·Python 3.11·3.13).

## 3. 공개 전에 결정할 일 (사용자 확인 필요)

| # | 할 일 | 권장 | 비고 |
|---|---|---|---|
| 1 | **커밋 작성자 이메일** 공개 여부 | 그대로 두거나, 이력을 다시 써서 GitHub noreply 주소로 바꾸기 | 이력 재작성은 force-push 가 필요하고 되돌리기 어렵다. 앞으로의 커밋은 GitHub 설정의 "Keep my email addresses private" 로 막을 수 있다. |
| 2 | **예전 이력의 맥 경로·Tailscale 주소** | 위험은 낮음(tailnet 전용 주소). 신경 쓰이면 1번과 함께 이력 재작성 | 재작성하지 않으면 예전 커밋에서 보인다. |
| 3 | **`analyst/ui/wollong.jpg`(와룡선생 그림) 출처·권리 확인** | 직접 만들었거나 사용 허락이 있는 그림인지 확인. 아니면 다른 그림으로 교체 | 확인하지 못했다. |
| 4 | **라이선스** | MIT 로 넣어 두었다. 다른 라이선스를 원하면 바꾼다 | 공개 전이면 자유롭게 바꿀 수 있다. |
| 5 | **이 PR 리뷰·머지** | 확인 후 머지 | 머지는 사용자 몫. |
| 6 | 저장소 설정: 설명·토픽(`stock-analysis`, `llm`, `claude-code`, `kospi`, `ai-agents` 등)·소셜 미리보기 이미지, Security 탭의 private vulnerability reporting 켜기 | 공개 직전 | |
| 7 | 데모 스크린샷/GIF (잔고가 보이지 않는 화면) | README 첫 화면에 넣으면 스타에 가장 효과가 크다 | 사용자의 화면이 필요하다. |
| 8 | **public 으로 전환** | 위 항목을 끝낸 뒤 마지막에 | 사용자 확인 후에만 진행. |

## 4. 기존에 launchd 로 돌리던 환경에 미치는 영향

- `~/Library/LaunchAgents/` 에 이미 등록된 plist 는 저장소 밖의 사본이라 **그대로 동작한다.**
- 다시 등록할 때 예전 launchd 이름과 모델을 그대로 쓰려면 `LABEL_PREFIX`·`LLM_MODEL` 을 주고 `scripts/launchd.sh install` 을 실행한다.
- 조건 감시 푸시 알림을 받으려면 등록할 때 `NOTIFY_URL`·`NOTIFY_TOKEN_FILE` 을 넣는다.

## 5. 이후 개선 아이디어 (선택)

- `watch/`·`swing/`·`value/` README 영어판.
- 리눅스 systemd 유닛 예시, Docker 이미지.
- Codex·Gemini 실제 실행 결과로 어댑터 플래그 확정, 모델별 출력 형식 보정.
