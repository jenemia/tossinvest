# 상세 가이드 (한국어)

> 처음이라면 저장소 루트의 [README.ko.md](../../README.ko.md) 부터 보세요. 이 문서는 각 서버의 동작과 운영 세부 사항을 정리한 것입니다. 투자·법적 고지는 [DISCLAIMER.md](../../DISCLAIMER.md) 에 있습니다.

- CLI: [tossinvest-cli](https://github.com/JungHoonGhae/tossinvest-cli) `tossctl` (0.58.0 에서 확인). `PATH` 에서 찾고, 다른 곳에 있으면 환경변수 `TOSSCTL` 로 알려 준다.
- 거래 기록: 종목 상세 화면에서 매도를 **가장 싼 매수분부터** 짝지은 수익률(세전)과 평단가 대비 수익률을 보여 준다. 체결·일별 잔고는 `web/data-store/`(git 제외). 시험: `node --test web/tests/*.test.mjs`
- 웹: `web/` — 조회 전용 Node 서버, `127.0.0.1:4210`, launchd 서비스 이름 `stocks`, 로그 `~/Library/Logs/stocks.log`. 계좌 조회(tossctl)와 홈 화면만 맡고, 분석 요청은 분석 서버로 넘긴다.
- 분석 서버: `analyst/` — 종목 상담·종목 추천·주식분석 리포트를 만드는 독립 서버, `127.0.0.1:4220`, launchd 서비스 이름 `analyst`, 로그 `~/Library/Logs/analyst.log` (아래 "분석 서버" 참고)
- 대시보드: 기본은 `http://127.0.0.1:4210/`. 다른 기기에서 보려면 Tailscale 같은 사설망이나 리버스 프록시를 앞에 둔다(인터넷에 그대로 열지 않는다).
- `vendor/tossinvest-cli` — 참고용 저장소 사본(문서·소스 확인용, 실행에 쓰지 않음)

- 조건 감시: [watch/](../../watch/README.md) — 보유 종목의 실적·수주 조건 알림과 승인 후 주문(기본 모의), `127.0.0.1:4230`, launchd 서비스 이름 `tosswatch`

## 분석 서버 (analyst)

종목 상담·추천·주식분석 리포트는 `analyst/` 한 곳에서 만든다. 에이전트(위원·와룡선생)·말투·보고서 형식·화면이 여기에만 있어서, 대시보드든 다른 앱이든 같은 결과를 받는다. 계좌 정보(tossctl)는 이 서버에 없다.

```
web (4210, 계좌 조회·홈) ─┐  /api/*  → /v1/*  (토큰은 web 서버가 붙임)
다른 앱·서비스 ───────────┼──▶ analyst (4220) ── LLM CLI (동시 8개 한도) ── analyst/data-store/
WebView                   ┘  /ui/  분석 화면(JS·CSS), /ui/?k=<토큰> → 쿠키
```

| 메서드·경로 | 설명 |
|---|---|
| `POST /v1/consults` · `POST /v1/consults/:id/messages` | 상담 시작 · 추가 질문. 즉시 `{ok, id}` 를 돌려주고 `GET` 으로 진행(`status`·`stage`)을 확인 |
| `GET·DELETE /v1/consults[/:id]` · `GET /v1/consults/:id/pdf` | 목록·조회·삭제·PDF |
| `POST /v1/recommends` · `GET·DELETE /v1/recommends[/:id]` · `…/pdf` | 종목 추천 |
| `POST /v1/reports` · `GET·DELETE /v1/reports[/:id]` · `…/pdf` | 주식분석 리포트 |
| `GET /v1/search?q=` · `GET /v1/performance` | 종목 검색 · 성적표 |
| `GET /v1/health` | 인증 없이 상태·LLM 실행 부하 확인 |

- 인증: `Authorization: Bearer <토큰>`. 토큰은 `~/.config/analyst/token`(권한 0600, 첫 실행에 자동 생성). `127.0.0.1` 에만 열려 있고 Funnel 에는 노출하지 않는다. `POST` 는 `application/json` 만 받는다.
- 화면: `/ui/` 가 주식분석·종목 상담·종목 추천 화면을 직접 서빙한다. `analyst/ui/` 가 단일 원천이고 web 대시보드도 `./ui/` 로 같은 파일을 받아 쓴다(`mount.js`). 다른 앱은 `/ui/?k=<토큰>#consult/<id>` 를 WebView 로 열면 같은 보고서를 볼 수 있다(쿠키로 바꾸고 주소에서 토큰을 지운다). `style.css` 에는 홈 화면 공통 스타일도 들어 있다.
- PDF: analyst 가 자기 화면(`/ui/?print=1`)을 Chrome headless 로 인쇄한다. 프로세스마다 새로 만드는 인쇄 키는 조회(GET)만 되고 밖에 알려지지 않는다.
- 실행 한도: 모든 LLM 호출이 한 줄을 서고(`MAX_PROCS`, 기본 8) 작업 수 제한(상담 2건·리포트 2건·추천 1건)은 서비스마다 따로 있다.
- 환경변수: `ANALYST_PORT`(4220, 예전 이름 `PORT`) `DATA_DIR`(`analyst/data-store`) `PERSONA_DIR` `DIAGRAM_SKILL` `LLM_PROVIDER` `LLM_BIN` `LLM_MODEL` `MAX_PROCS` `MAX_RUNNING` `RECOMMEND_AUTO=off` `ANALYST_TOKEN_FILE`. web 쪽은 `ANALYST_URL`(기본 `http://127.0.0.1:4220`).
- 자동 실행(macOS): `sh scripts/launchd.sh install analyst`. 저장소 위치·사용자·node 경로로 plist 를 만들어 등록한다(`print` 로 먼저 내용을 볼 수 있다). `USER`·`LOGNAME` 환경변수가 없으면 claude 가 키체인 로그인을 못 찾으므로 스크립트가 넣어 준다.
- 다른 서비스에서 쓰기: swingbot 같은 자동매매는 이 서버의 결과를 **참고 정보·로그로만** 쓴다(주문 판단에 자동 연결하지 않는다. 안전 게이트 유지).
- 시험: `node --test analyst/tests/*.test.mjs`. 데이터는 `analyst/data-store/{consults,recommends,reports}/` 에 저장된다(git 에는 올리지 않음).

## 1. 웹 로그인 (필수)

대시보드 **홈**에 뜨는 **인증** 버튼을 누른다 → **토스 앱 열기** → 화면에 나온 글자 선택 → **이 기기 로그인 유지**까지 승인. 세션이 끊어지면 버튼이 다시 나타난다. 링크는 5분 동안 쓸 수 있다.

- 코드: `web/login.mjs`(`tossctl auth login --link` 실행), `web/public/login.js`. 시험: `node --test web/tests/*.test.mjs`
- Claude Code 에서는 `toss-login` 스킬이 같은 링크를 만들어 준다.

터미널에서 직접 할 때:

```bash
tossctl auth login --phone      # 이름·생년월일·휴대폰 입력 → 토스 앱 승인 → "이 기기 로그인 유지"까지 승인
tossctl auth status             # Session: active 확인
tossctl account summary         # 첫 조회
```

QR 로그인은 `tossctl auth login`.

## 2. 공식 Open API 키 연결 (선택, 권장)

시세·계좌 조회 일부를 공식 API로 처리해 더 안정적이다. 공식 API 전용 명령(`market indicator`, `market rankings` 등)도 쓸 수 있다.

1. 토스증권 WTS(웹) → 설정 → Open API 에서 client_id / client_secret 발급. Secret은 발급 화면에서 바로 복사(다시 볼 수 없음).
2. 같은 화면 "허용 IP"에 서버(이 프로그램을 돌리는 컴퓨터)의 공인 IP 등록 (`curl ifconfig.me`). 등록 안 된 IP에서는 403. 가정 회선은 IP가 바뀔 수 있으니 갑자기 403이 나면 IP부터 확인.
3. 연결:
   ```bash
   tossctl openapi setup     # 안내에 따라 키·Secret 입력 (또는 tossctl openapi login)
   tossctl openapi status
   ```
- 토큰은 24시간, 클라이언트당 1개만 유효(새로 받으면 이전 토큰 무효) → tossctl이 캐시해서 관리하므로 같은 키로 다른 스크립트에서 따로 토큰을 받지 말 것.
- 호출 한도(초당): 시세 10, 주문 6(09:00~09:10은 3), 계좌 목록 1.

## 3. 거래 안전 설정

tossctl 설정 파일(macOS 는 `~/Library/Application Support/tossctl/config.json`)에서 거래는 **모두 꺼져 있다**(기본값). 대시보드는 읽기 명령만 화이트리스트로 호출하므로 거래를 켜도 웹에서 주문은 나가지 않는다.
실주문이 필요하면 `tossctl config show` 확인 후 필요한 항목만 켜고, 항상 `tossctl order preview` → 사람이 확인 → `order place` 순서로.

## 4. AI 에이전트 연결 (선택)

```bash
claude mcp add tossctl tossctl mcp   # Claude Code에 MCP 등록
tossctl skill install                # tossctl 스킬 설치
```

## 5. 주식분석 탭

대시보드 상단 탭: **홈**(계좌·지수·보유 종목) / **주식분석**(`#analysis`).

- **토스를 거치지 않는다**(로그인 불필요). 한국·미국 종목을 검색하고 궁금한 점을 적으면 기관 리서치 노트 형식의 리포트를 만든다.
- 검색 자동완성: 네이버 금융 자동완성(`ac.stock.naver.com`, 한글 이름으로 미국 종목도 찾음) + 야후 파이낸스 검색으로 보강.
- 참고 데이터(서버가 수집해 프롬프트에 첨부): 네이버 금융 지표·컨센서스 목표가·동종 업종 비교·연간/분기 실적(`m.stock.naver.com`, 미국은 `api.stock.naver.com`), 야후 파이낸스 현재가·52주 범위·5년 분기말 종가(`query1.finance.yahoo.com/v8/finance/chart`). 비공식 API라 구조가 바뀌면 해당 항목만 빠지고 리포트는 계속 만들어진다.
- 미국 종목의 부채비율·D/E·유동비율·현금·FCF(연간·분기, FCF 수익률·성장률)는 야후 파이낸스 재무 시계열(`query1.finance.yahoo.com/ws/fundamentals-timeseries`)에서 가져와 `analyst/data/usfinance.mjs`가 계산한다. 종목 상담 탭도 같이 쓴다. 부채비율은 총부채/자기자본, D/E는 총차입금/자기자본이다. 자본잠식이면 비율 대신 표시만 하고, 재무 통화가 시가총액 통화와 다르면(일부 ADR) FCF 수익률을 계산하지 않는다. 은행·보험은 유동비율이 없다. 2026-11-30에 AAPL의 FY2026 수치를 SEC XBRL 원자료와 대조해 일치를 확인했다.
- Claude Code에서는 프로젝트 스킬 `us-stock-financials`(`.claude/skills/`)가 같은 코드를 실행한다: `node analyst/data/usfinance.mjs AAPL`.
- 서버가 LLM CLI 를 웹 검색·웹 읽기 도구만 허용해 실행한다(파일 수정·셸 불가). 기본 `claude -p` 는 도구를 이름으로 제한한다. 다른 CLI 의 격리 수준은 [README](../../README.ko.md#llm-cli-연결) 의 표를 본다. 빠진 항목은 구글 검색·DART·SEC 공시·IR 자료에서 직접 찾는다.
- **도표**: [diagram-design](https://github.com/cathrynlavery/diagram-design) 스킬 규칙으로 SVG 도표 4~6개(매출 구성, 마진 추이, 현금흐름 워터폴, 밸류에이션 비교, 목표주가 범위 등)를 본문에 넣는다.
  - 스킬 사본: `vendor/diagram-design` (git clone). 리포트를 만들 때 하루 한 번 `git pull --ff-only`로 자동 업데이트한다.
  - 리포트 작성 claude는 이 스킬 폴더만 `Read` 할 수 있다(그 밖의 파일은 차단).
  - 도표는 `<img>` 데이터 URI로 표시하므로 SVG 안의 스크립트·외부 리소스는 실행되지 않는다.
  - Claude Code 에 플러그인(`diagram-design@diagram-design`)으로 설치해 두면 대화 중에도 같은 도표 규칙을 쓸 수 있다.
- 리포트 화면의 **PDF 다운로드**(도표 포함 A4, 작성이 끝난 리포트만)와 **삭제** 버튼.
- 모델: `LLM_MODEL` 로 정한다(예: claude 는 `sonnet`). 비우면 CLI 기본 모델. launchd 로 돌릴 때는 `LLM_MODEL=sonnet sh scripts/launchd.sh install analyst` 처럼 등록할 때 넣는다. claude.ai 구독 로그인으로 실행하면 구독 사용 한도에서 차감된다. 리포트에 남는 `cost`는 API 정가 환산 추정치이고 claude 만 기록된다. 동시 2건까지. 결과는 `analyst/data-store/reports/<id>.json`에 저장된다.
- 환경변수: `LLM_MODEL`(예전 이름 `REPORT_MODEL` 도 읽음), `REPORT_TIMEOUT_MIN`(기본 20), `LLM_BIN`(CLI 경로, 예전 이름 `CLAUDE`), `DIAGRAM_SKILL`(스킬 경로).

## 종목 상담 탭

대시보드의 **종목 상담**(`#consult`). 종목을 고르고 질문하면 AI 투자 위원회가 답하고, 이어서 추가 질문을 할 수 있다. 토스 로그인은 필요 없다.

- 구조는 [virattt/ai-hedge-fund](https://github.com/virattt/ai-hedge-fund)(MIT, 교육용 프로젝트)를 따른다. 코드는 `analyst/services/consult.mjs`.
  - 위원은 6명이다. 원본에서 온 5명(버핏·그레이엄·멍거·린치·드러켄밀러)의 시스템 프롬프트는 `vendor/ai-hedge-fund/hedge_fund/signals/*.py`에서 **텍스트로만 읽는다**. 파이썬 코드는 실행하지 않고, 원본이 요구하는 API 키도 필요 없다.
  - 성장주 위원 **알렉스 서서도트**(Whale Rock의 S커브 방식)는 원본에 없어 공개된 설명(S커브 위치·경쟁우위·저평가된 이익 창출력)을 바탕으로 `analyst/personas/sacerdote.txt`에 직접 썼다. 실제 인물의 의견이 아니다. 시장 보급률 자료는 상담의 사업 조사에만 있어, 종목 추천에서는 재무·주가 데이터만으로 판단하며 확신도가 낮게 나올 수 있다. 위원이 5명이던 때의 기록은 그대로 두며, 합의 점수는 구성이 달라 직접 비교에 주의한다.
  - 위원마다 따로 호출해 서로의 의견을 보지 않는다. 도구 없이 주어진 데이터만 보며, 호출·응답 해석에 실패하면 기권이다.
  - 말투: `analyst/services/consult-voices.mjs` 의 위원별 한국어 말투 지침을 시스템 프롬프트 뒤에 붙인다. 상담 의견·추가 질문 답변·종목 추천 코멘트에 같이 적용되고, 저장된 예전 기록의 글은 바뀌지 않는다. 연출한 말투이며 실제 인물의 발언이 아니다.
  - 추가 질문의 대상은 기본이 **와룡선생이 고르기**다. 와룡선생이 질문에 맞는 위원을 1~4명 골라(이유와 함께 화면에 보인다) 질문을 넘기고, 위원이 답하면 그 답을 보고 마지막에 종합한다. 위원이 필요 없는 질문이면 직접 답하고, 고르기에 실패해도 직접 답한다. 직접 위원을 여러 명 고르거나 "와룡선생만"을 고를 수도 있다. 위원은 그 상담에서 의견을 낸 사람만 고를 수 있다. 위원은 자기 처음 의견·참고 데이터·지금까지의 대화만 보고 도구 없이 답하며, 같은 질문을 받은 다른 위원의 답은 보지 않는다(이전 질문의 답은 본다). 추가 답변은 위원 판단과 합의 점수를 바꾸지 않는다.
  - 의장은 **와룡선생**(제갈공명을 본뜬 군사)이다. 하오체 말투 지침은 `analyst/services/consult-voices.mjs` 의 `chairVoiceGuide` 이고 상담 답변과 종목 추천 요약·비교 설명에 적용된다. 실존 인물의 발언이 아닌 연출이다.
  - 합의 점수는 코드가 계산한다: 강세 +1·중립 0·약세 -1 × 확신도의 평균(기권 제외). 화면의 강세/약세 표시 기준 ±0.25는 이 프로젝트에서 정한 값이다.
  - 와룡선생(의장 claude)이 질문에 답한다. 이 단계에서만 웹 검색·웹 읽기를 쓴다(파일·셸 불가). 위원 의견은 상담 시작 때 한 번 만들고 추가 질문에는 다시 만들지 않는다. 최신 의견이 필요하면 새 상담을 시작한다.
- **사업 조사**(`analyst/services/consult-business.mjs`): 위원 판단 전에 claude 가 웹에서 사업 요약·사업 부문과 성장 근거가 되는 사업 투자(설비·연구개발·인수·신사업·수주, 최대 6개)를 찾는다. 위원은 도구가 없으므로 이 결과를 참고 데이터에 붙여 위원과 의장에게 같이 준다. 투자마다 출처 링크가 있어야 하며 없는 항목은 코드가 버린다. 링크가 내용과 맞는지는 코드가 확인하지 않는다. 조사에 실패하면 시세·재무 데이터만으로 상담을 계속한다. 이 기능 전의 상담에는 사업 내용이 없고, 성적표는 두 방식의 판단을 구분하지 않는다. 종목 추천에는 적용하지 않는다.
- 화면(인포그래픽): 합의 게이지, 위원별 판단 막대(방향 × 확신도), 위원 카드(코멘트를 판단·긍정·부정·근거·조건·한계로 분류하고 문맥에 맞는 제목을 붙임), 종목 지표 도표(가격 위치·5년 주가·매출/순이익·FCF 또는 영업이익률·재무 비율). 도표 숫자는 `analyst/services/consult-facts.mjs`가 저장된 참고 데이터에서 코드로 뽑으므로 claude를 더 부르지 않고 예전 상담에도 나온다. 참고 데이터에 없는 항목은 도표를 뺀다. `analyst/data/market.mjs`의 참고 데이터 형식을 바꾸면 이 파서도 함께 고친다.
- 위원 캐릭터는 `analyst/ui/avatars.js`에 직접 그린 SVG다(외부 이미지 없음). 표정은 강세·중립·약세·기권·생각 중에 따라 바뀐다. 의장 와룡선생만 그림 파일 `analyst/ui/wollong.jpg` 를 쓰며 표정은 바뀌지 않는다.
- 원본과 다른 점: 데이터는 financialdatasets.ai 대신 주식분석 탭과 같은 네이버 금융·야후 파이낸스를 쓴다. 기간 수가 적다(연간 최대 4개, 분기 최대 5개). 퀀트 모델(PEAD), 포트폴리오 구성, 리스크 한도, 모의매매·백테스트는 옮기지 않았다.
- 설치: `git clone https://github.com/virattt/ai-hedge-fund vendor/ai-hedge-fund` (확인한 커밋 `5c553b5`). 외부 프롬프트가 그대로 실행에 쓰이므로 자동 업데이트하지 않는다. 갱신할 때는 `signals/` 변경 내용을 확인한 뒤 pull 한다.
- 상담 1건에 claude를 8번 부른다(추가 질문은 "와룡선생이 고르기"면 선별 1 + 위원 1~4 + 종합 1, 직접 고르면 고른 대상 수만큼). 동시 2건까지, `LLM_MODEL` 설정을 같이 쓴다. 결과는 `analyst/data-store/consults/<id>.json`. 환경변수 `PERSONA_DIR`(기본: 위 signals 폴더).

## 종목 추천 탭

대시보드의 **종목 추천**(`#recommend`). 상담 탭의 AI 위원 6명이 거꾸로 **코스피200**에서 앞으로 6~12개월 강할 종목을 찾는다. 토스 로그인은 필요 없다. 코드는 `analyst/services/recommend.mjs`(진행·순위)와 `analyst/data/kospi200.mjs`(데이터).

1. **수집**(코드): 네이버 금융에서 구성 종목을 받고, 종목마다 지표·연간/분기 실적(네이버)과 일봉(야후)을 모아 한 줄짜리 표를 만든다. 밸류에이션, ROE, 부채비율, 이익률, 매출·영업이익 증감과 컨센서스 전망, 3·6·12개월 수익률, 52주 고점 대비, 목표가 여력, 최근 5일 외국인+기관 순매수. 데이터를 못 받은 종목은 빼고 화면에 이름을 적는다. 80% 미만이면 실패 처리한다.
2. **발굴**: 위원마다 전 종목 표를 보고 최대 7개를 고른다(서로의 선택을 보지 않음). 코드로 먼저 거르지 않는다. 한 가지 기준으로 거르면 다른 위원이 고를 종목이 사라지기 때문이다.
3. **검증**: 모인 후보를 위원 전원이 재무 표까지 보고 다시 판단한다. 누가 골랐는지는 알려주지 않는다.
4. **순위**: 상담과 같은 합의 점수를 코드가 계산한다. 합의가 강세(0.25 이상)이고 3명 이상이 판단한 종목만 점수순으로 최대 10개 추천한다. 모자라도 채우지 않는다. 의장 claude 가 요약하고 상위 5개의 최근 뉴스를 웹에서 확인한다.

- claude 를 최대 14번 부른다(위원 6 × 2단계 + 의장 요약 1 + 지난 추천 비교 1). 위원 5명이던 2026-11-30 시험 실행(Sonnet)은 후보 22개, 추천 6개였고 API 정가 환산 약 $1.6 이었다. 동시 1건. 결과는 `analyst/data-store/recommends/<id>.json`.
- 상담과 다른 점: 위원이 주가 수익률과 수급도 본다. 후보 전체를 한 번의 호출로 판단하므로, 같은 종목을 상담 탭에서 따로 물으면 판단이 다를 수 있다. 카드의 **이 종목 상담하기**는 상담 탭에 종목을 채워 준다.

### 직전 달과 비교

- 기준: 이번보다 앞선 달 중 가장 최근 달의 완료 기록. 그 달에 정기 발행이 있으면 그것, 없으면 마지막 수동 실행. 같은 달의 기록끼리는 비교하지 않는다.
- 지난 추천 종목은 이번에 아무 위원도 안 골라도 검증 단계에 넣어 다시 판단한다(위원에게는 알리지 않는다). 코스피200에서 빠졌거나 데이터를 못 받으면 **판단 불가**.
- 상태는 코드가 판정한다(`analyst/services/recommend-diff.mjs`): 추천 유지 · 신규 추천 · 약세 전환 · 중립 전환 · 강세 유지·순위 밖 · 판단 불가. 위원별 의견 변화(강세↔약세는 **반전**)와 그사이 주가 변화도 함께 보여준다.
- 종목별 설명과 총평은 의장 claude 가 두 달의 위원 의견·지표를 보고 쓴다. 실패해도 상태 판정은 남는다.
- **판단 흔들림:** 2026-11-30에 같은 날 데이터로 두 번 실행해 비교했더니 추천 6개 중 5개가 유지되고 1개(F&F, 합의 0.30 → 0.18)가 빠지고 1개(현대글로비스)가 새로 들어왔다. 기준선 0.25 근처의 종목은 데이터가 그대로여도 들고 날 수 있다.

### 매달 말일 자동 발행

- 분석 서버(analyst)가 10분마다 확인해, **매달 말일 18시(한국 시간) 이후** 첫 확인 때 만든다(`analyst/services/recommend-schedule.mjs`). 말일이 휴장일이면 마지막 거래일 종가를 쓴다. 따로 등록할 launchd 작업은 없다.
- 그때 서버나 컴퓨터가 꺼져 있었으면 다음 달 7일까지 켜지는 대로 만들고, 원래 달의 발행으로 기록한다.
- 실패하면 1시간 이상 지난 뒤 다시 시도하고 한 달에 최대 3번. 위원이 3명 미만만 판단한 경우도 실패다. 그 시각에 수동 추천이 도는 중이면 끝난 뒤 시작한다.
- 상태는 `analyst/data-store/recommends/monthly.state`. 발행에 성공한 달은 기록을 지워도 다시 만들지 않는다. 다시 만들려면 이 파일을 지운다.
- 끄려면 환경변수 `RECOMMEND_AUTO=off`. **시험용으로 서버를 하나 더 띄울 때는 반드시 끈다**(claude 사용량이 든다).
- 발행 알림은 보내지 않는다. 화면의 추천 기록에 `N월 정기 발행`으로 쌓인다. claude 로그인이 풀렸거나 사용 한도를 넘으면 실패 기록이 남는다.
- 테스트: `node --test analyst/tests/*.test.mjs` (claude·외부 요청 없음)

- 한계: 업종 분류가 없어 업종 쏠림을 제한하지 않는다(의장이 지적만 한다). 추천 성과는 아직 검증되지 않았다(아래 성적표로 쌓는 중). 같은 날 다시 실행해도 결과가 달라질 수 있다.

## 상담·추천 성적표 (전진 검증)

이미 낸 상담·추천 판단이 그 뒤에 맞았는지 채점한다. 과거 날짜를 지정하는 백테스트는 AI 가 이후 주가를 이미 알 수 있어 만들지 않았다. 코드는 `analyst/services/performance.mjs`(계산)와 `analyst/ui/performance.js`(화면), API 는 `GET /v1/performance`. claude 는 부르지 않고 저장 기록도 바꾸지 않는다.

- 화면: 상담 목록 위의 **성적표**(1·3·6·12개월)와 상담 상세의 **이후 성적** 카드(PDF 에도 나온다).
- 기준가는 판단한 날(거래소 현지 날짜)의 야후 일봉 종가, 휴장일이면 직전 거래일이다. 오늘 일봉은 장중 가격일 수 있어 하루 지난 뒤 확정한다.
- 초과수익 = 종목 수익률 - 지수 수익률(한국은 코스닥 종목도 코스피, 미국은 S&P500). 배당은 뺀다.
- 방향 적중: 강세는 초과수익이 +, 약세는 -. 중립은 따로 집계한다. 위원별 성적은 기권·중립을 뺀다.
- 추천은 추천 목록에 못 든 후보도 채점한다(수동 실행 포함). 같은 날 같은 종목은 상담·추천 각각 최근 판단만 센다.
- 점수-초과수익 순위 상관(스피어만)은 표본 20건부터, 30건 미만이면 '참고만' 표시를 한다.
- 한계: 삭제한 상담·추천은 성적에서도 빠진다. 같은 시기의 판단은 시장 상황을 공유해서 표본 수만큼 독립적이지 않다.

## 상담·추천·주식분석 PDF 다운로드

상담과 추천 결과 화면 위의 **PDF 다운로드** 버튼(A4). 상담은 위원 의견이 있고 답변 중이 아닐 때, 추천과 주식분석 리포트는 완료된 기록에만 나온다. 코드는 `analyst/render/pdf.mjs`.

- 서버가 Google Chrome(또는 Chromium)을 headless 로 띄워 자기 화면을 `?print=1` 로 열고 인쇄한다. claude 는 부르지 않는다. 브라우저가 보낸 HTML·URL 은 받지 않고 저장된 결과의 id 만 받는다.
- 인쇄용 화면은 밝은 색이고 계좌 조회를 하지 않는다. 접힌 위원 의견과 후보 표를 펼치고, 마우스를 올려야 보이던 후보 선정 이유를 글로 쓴다. 지난 추천 비교의 위원별 변화 칩에 달린 이유 툴팁은 PDF 에 없다.
- 화면(`public/`)을 바꾸면 PDF 에도 그대로 반영된다. 배치만 `style.css` 의 `.print` 규칙에서 고친다.
- 환경변수 `CHROME`(Chrome 실행 파일 경로. 기본은 macOS·Windows 기본 설치 위치, 그 밖에는 `google-chrome`). 동시 2건까지.
- API: `GET /api/consults/<id>/pdf`, `GET /api/recommends/<id>/pdf`, `GET /api/reports/<id>/pdf`

## 운영

```bash
tossctl doctor                                      # 의존성·세션 점검
sh scripts/launchd.sh list                                # 서비스와 launchd 이름(LABEL_PREFIX, 기본 com.tossinvest)
launchctl kickstart -k gui/$(id -u)/com.tossinvest.stocks  # 웹 서버 재시작
launchctl kickstart -k gui/$(id -u)/com.tossinvest.analyst # 분석 서버 재시작(진행 중 작업은 오류로 정리됨)
curl -s localhost:4220/v1/health                     # 분석 서버 상태
tail -f ~/Library/Logs/stocks.log ~/Library/Logs/analyst.log
brew upgrade tossctl                                 # CLI 업데이트
```

주의: WTS 기반 기능은 토스증권 웹 내부 API를 비공식으로 쓰므로 예고 없이 깨질 수 있고, 약관 위반 소지가 있다. 결과에 대한 책임은 본인에게 있다.

## 6. 스윙매매 자동화

`swing/` — 일봉 지표 + Claude 판단 프롬프트 + 리스크 게이트 + tossctl 주문. 기본은 모의(paper) 모드. 자세한 내용은 [swing/README.md](../../swing/README.md).

## 7. 투자 방법론 선택 (`invest.py`)

스윙매매와 가치투자는 별도 패키지다(코드·설정·데이터를 공유하지 않음). 고른 쪽의 코드만 실행된다.

| 방법론 | 폴더 | 보유 기간 | 판단 방식 |
|---|---|---|---|
| `swing` | [swing/](../../swing/README.md) (swingbot) | 3~20 거래일 | 추세·셋업 발굴 → Claude 판단 → 손절·리스크 게이트 → 모의/실거래 |
| `value` | [value/](../../value/README.md) (valuebot) | 1~3년 | 불곰식 3단계: 부채비율·이익 성장·FD PER → 조사·IR 질문 → 1년 분할매수 |

```bash
python3 invest.py                          # 방법론별 명령 목록
python3 invest.py swing daily --market kr
python3 invest.py value screen
python3 invest.py value analyze --top 3
```
