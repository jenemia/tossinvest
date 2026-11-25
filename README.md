# 토스증권 주식 연동 (tossctl)

- CLI: [tossinvest-cli](https://github.com/JungHoonGhae/tossinvest-cli) `tossctl` 0.58.0 (Homebrew 설치, `/opt/homebrew/bin/tossctl`)
- 웹: `web/` — 조회 전용 Node 서버, `127.0.0.1:4210`, launchd `com.sean.stocks`, 로그 `~/Library/Logs/stocks.log`
- 대시보드: https://your-host.example.ts.net/stocks/ (tailnet 전용)
- `vendor/tossinvest-cli` — 참고용 저장소 사본(문서·소스 확인용, 실행에 쓰지 않음)

## 1. 웹 로그인 (필수, 직접 실행)

```bash
tossctl auth login --phone      # 이름·생년월일·휴대폰 입력 → 토스 앱 승인 → "이 기기 로그인 유지"까지 승인
tossctl auth status             # Session: active 확인
tossctl account summary         # 첫 조회
```

QR 로그인은 `tossctl auth login`. 세션이 만료되면 대시보드에 로그인 안내가 뜨고, 같은 명령으로 다시 로그인한다.

## 2. 공식 Open API 키 연결 (선택, 권장)

시세·계좌 조회 일부를 공식 API로 처리해 더 안정적이다. 공식 API 전용 명령(`market indicator`, `market rankings` 등)도 쓸 수 있다.

1. 토스증권 WTS(웹) → 설정 → Open API 에서 client_id / client_secret 발급. Secret은 발급 화면에서 바로 복사(다시 볼 수 없음).
2. 같은 화면 "허용 IP"에 맥미니 공인 IP 등록 (`curl ifconfig.me`). 등록 안 된 IP에서는 403. 가정 회선은 IP가 바뀔 수 있으니 갑자기 403이 나면 IP부터 확인.
3. 연결:
   ```bash
   tossctl openapi setup     # 안내에 따라 키·Secret 입력 (또는 tossctl openapi login)
   tossctl openapi status
   ```
- 토큰은 24시간, 클라이언트당 1개만 유효(새로 받으면 이전 토큰 무효) → tossctl이 캐시해서 관리하므로 같은 키로 다른 스크립트에서 따로 토큰을 받지 말 것.
- 호출 한도(초당): 시세 10, 주문 6(09:00~09:10은 3), 계좌 목록 1.

## 3. 거래 안전 설정

`~/Library/Application Support/tossctl/config.json` 에서 거래는 **모두 꺼져 있다**(기본값). 대시보드는 읽기 명령만 화이트리스트로 호출하므로 거래를 켜도 웹에서 주문은 나가지 않는다.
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
- 서버가 `claude -p`를 웹 검색·웹 읽기 도구만 허용해 실행한다(파일 수정·셸 불가). 빠진 항목은 구글 검색·DART·SEC 공시·IR 자료에서 직접 찾는다.
- **도표**: [diagram-design](https://github.com/cathrynlavery/diagram-design) 스킬 규칙으로 SVG 도표 4~6개(매출 구성, 마진 추이, 현금흐름 워터폴, 밸류에이션 비교, 목표주가 범위 등)를 본문에 넣는다.
  - 스킬 사본: `vendor/diagram-design` (git clone). 리포트를 만들 때 하루 한 번 `git pull --ff-only`로 자동 업데이트한다.
  - 리포트 작성 claude는 이 스킬 폴더만 `Read` 할 수 있다(그 밖의 파일은 차단).
  - 도표는 `<img>` 데이터 URI로 표시하므로 SVG 안의 스크립트·외부 리소스는 실행되지 않는다.
  - Claude Code에도 플러그인으로 설치되어 있다(`diagram-design@diagram-design`, user scope). 대화 중 도표가 필요하면 바로 쓸 수 있다.
- 리포트 화면의 **HTML 다운로드**(도표 포함 단일 파일, 오프라인 열람 가능)와 **삭제** 버튼.
- 모델: Sonnet (`REPORT_MODEL=sonnet`, launchd plist에 설정). claude.ai 구독 로그인으로 실행되어 별도 과금은 없고 구독 사용 한도에서 차감된다. 리포트에 남는 `cost`는 API 정가 환산 추정치다. 동시 2건까지. 결과는 `web/reports/<id>.json`에 저장된다.
- 환경변수: `REPORT_MODEL`(기본: claude 기본 모델), `REPORT_TIMEOUT_MIN`(기본 20), `CLAUDE`(CLI 경로), `DIAGRAM_SKILL`(스킬 경로).

## 운영

```bash
tossctl doctor                                      # 의존성·세션 점검
launchctl kickstart -k gui/$(id -u)/com.sean.stocks # 웹 서버 재시작
tail -f ~/Library/Logs/stocks.log
brew upgrade tossctl                                 # CLI 업데이트
```

주의: WTS 기반 기능은 토스증권 웹 내부 API를 비공식으로 쓰므로 예고 없이 깨질 수 있고, 약관 위반 소지가 있다. 결과에 대한 책임은 본인에게 있다.

## 6. 스윙매매 자동화

`swing/` — 일봉 지표 + Claude 판단 프롬프트 + 리스크 게이트 + tossctl 주문. 기본은 모의(paper) 모드. 자세한 내용은 [swing/README.md](swing/README.md).

## 6. 투자 방법론 선택 (`invest.py`)

스윙매매와 가치투자는 별도 패키지다(코드·설정·데이터를 공유하지 않음). 고른 쪽의 코드만 실행된다.

| 방법론 | 폴더 | 보유 기간 | 판단 방식 |
|---|---|---|---|
| `swing` | [swing/](swing/README.md) (swingbot) | 3~20 거래일 | 추세·셋업 발굴 → Claude 판단 → 손절·리스크 게이트 → 모의/실거래 |
| `value` | [value/](value/README.md) (valuebot) | 1~3년 | 불곰식 3단계: 부채비율·이익 성장·FD PER → 조사·IR 질문 → 1년 분할매수 |

```bash
python3 invest.py                          # 방법론별 명령 목록
python3 invest.py swing daily --market kr
python3 invest.py value screen
python3 invest.py value analyze --top 3
```
