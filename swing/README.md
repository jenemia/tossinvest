# 스윙매매 자동화 (swingbot)

**발굴(코드, 수백 종목)** → 일봉 → 지표(코드) → 지침·교훈을 넣은 Claude 판단 → 리스크 게이트(코드) → **주입된 브로커**(모의/미리보기/실거래) → 근거 DB → 장 마감 후 복기.

```
                   rules/_common.md · markets/<kr|us>.md · symbols/<종목>.md
                                         │ (본문 → 프롬프트, front matter → 수치 덮어쓰기)
watchlist → data → indicators → Engine ──┼─→ llm (prompts/swing_trader_ko.md) → risk 게이트
                                  │      └─ lessons(복기 교훈) ←──────────────┐
                                  ▼                                          │
                         Broker (make_broker 가 mode 로 골라 주입)            │
                         ├ PaperBroker   일봉 모의 체결                       │
                         └ TossBroker    live=False: preview / True: 실주문   │
                                  ▼                                          │
                   journal.sqlite (decisions·positions·position_events) ──→ Reviewer (prompts/review_ko.md)
                                                                             → reviews/<날짜>-<시장>-<모드>.md
```

## 0. 매수 후보 발굴

`python3 -m swingbot discover --market kr|us` — 시총 상위(국내 350, 미국 400)를 코드만으로 걸러 후보를 고른다(LLM 없음, 30~60초).
유동성 → 추세 템플릿 + 상대강도 백분위 → 셋업(돌파/타이트 베이스/눌림목) → 과열 제외 → 100점 점수·업종 분산 순서다.
상위 N개(강세장 5, 약세장 2)만 다음 `run`에서 Claude가 판단하고, 발굴 근거는 프롬프트에 메모로 들어간다.
전략 전체와 수치는 **[docs/discovery_strategy.md](docs/discovery_strategy.md)**, 설정은 `config.json` → `discovery`에 있다.

판단 대상 = 관심종목(`watchlist`) + 최근 발굴 후보 + 보유·대기 종목(후보에서 빠져도 관리는 계속).

## 0-1. 현금 비중

시장 국면(지수 vs 50·200일선)에 따라 최소 현금 비중을 코드가 강제한다. 근거와 수치는 **[docs/cash_policy.md](docs/cash_policy.md)**, 설정은 `config.json` → `cash`.

| 국면 | 최소 현금 | 최대 열린 위험 | 1회 위험 | 하루 진입 | 위험 남은 포지션 |
|---|---|---|---|---|---|
| 강세 | 20% | 6% | ×1.0 | 2 | 5 |
| 중립 | 50% | 4% | ×0.75 | 1 | 3 |
| 약세 | 80% | 2% | ×0.5 | 1 | 1 |

수량은 1회 위험·종목 비중·현금 여유·위험 여유 중 가장 작은 값이다. 최근 10건 -4R 이하면 한 단계 보수적으로, 5연속 손실이면 신규 진입을 멈춘다(`cash.losing_streak.reset_on`으로 해제).
Claude는 프롬프트의 "포트폴리오 상태"를 보고 남은 실탄을 쓸 만한 자리인지 판단하고, 복기는 현금 규율을 평가한다. `status`에 현재 현금·위험 상태가 나온다.

## 1. 모의 ↔ 실거래 전환 (브로커 공급자)

`Engine`은 `Broker` 인터페이스(`sync`, `place_entry`, `close_position`, `update_stop`)만 안다. 모드를 바꿔도 판단·리스크·기록 코드는 그대로이고, `config.json`의 `"mode"` 하나만 바꾸면 된다.

| mode | 주입되는 브로커 | 하는 일 |
|---|---|---|
| `paper` | `PaperBroker` | 일봉으로 체결·손절·익절·기간손절 모의 처리. 토스 로그인 불필요 |
| `preview` | `TossBroker(live=False)` | 모든 주문을 `tossctl ... preview`까지만 보냄. 포지션은 만들지 않음 |
| `live` | `TossBroker(live=True)` | 실주문. `mode: live` + `SWING_ALLOW_LIVE=1` + `--execute`가 모두 있어야 함. 하나라도 빠지면 preview로 낮춤 |

실계좌 흐름(`TossBroker`): 지정가 매수(돌파형은 조건주문) → 다음 실행 때 보유 수량이 확인되면 OPEN으로 바꾸고 **손절·익절 OCO 자동 설정** → 손절 상향은 OCO 정정 → 보유 수량이 0이 되면 청산 기록 / LLM SELL은 OCO 취소 후 지정가 매도.
기록은 `mode`로 분리되므로 모의 성과와 실거래 성과가 섞이지 않는다.

> ⚠ 실계좌 경로는 가짜 tossctl로만 테스트했다(`tests/`). 토스 로그인·공식 Open API 키 연결 뒤 preview → 1주 소액 live 순서로 직접 검증할 것. 특히 OCO 두 번째 다리(익절 트리거)의 방향 해석은 실제 응답으로 확인이 필요하다.

## 2. 근거 기록 (DB `data/journal.sqlite`)

| 테이블 | 내용 |
|---|---|
| `decisions` | **모든 판단**: 매수·매도·관망·손절 상향·거절·필터 제외. 신호(`action`)와 실제 결과(`final_action`), `thesis`(근거), `risks`(반론), `invalidation`(판단이 바뀌는 조건), `reject_reasons`(게이트 거절 사유), `execution_msg`, 당시 지표 전체, 적용된 지침 버전(`rules_digest`) |
| `positions` / `position_events` | 포지션 상태와 사건(주문·체결·손절 상향·청산), 각 사건을 일으킨 `decision_id` |
| `reviews` / `lessons` | 복기 결과, 종목별 교훈 |
| `broker_log` | tossctl 요청·응답 원문 |

```bash
python3 -m swingbot history AAPL -n 5    # 종목 판단 근거 이력
sqlite3 data/journal.sqlite "select as_of,symbol,action,final_action,thesis from decisions order by id desc limit 10"
```

같은 일봉에는 한 번만 판단한다(재실행해도 중복 판단·비용이 생기지 않음, 다시 하려면 `--force`).

## 3. 장 마감 후 복기

`python3 -m swingbot review --market kr|us` (또는 `daily` = discover + run + review)

- 입력: 오늘의 판단과 근거, 포지션 사건, 보유 현황(R 단위), **과거 30일 판단의 사후 결과**(이후 최고·최저·종가, 제시한 손절·목표 중 먼저 닿은 것), 30일 청산 성과, 현재 지침
- 발굴 후보의 사후 성과(셋업별로 +8%와 -5% 중 먼저 닿은 쪽)도 함께 보고, 스크리너 조건 조정을 제안할 수 있다.
- 원칙: 결과와 과정을 분리해서 본다. 5거래일이 안 된 판단은 평가를 미룬다(TOO_EARLY). 같은 실수가 반복될 때만 규칙을 바꾸자고 제안한다.
- 출력: `reviews/<날짜>-<시장>-<모드>.md`(판단 평가, 교훈, 지침 변경 제안 체크리스트, 다음 거래일 관찰 포인트)
  - **교훈** → `lessons` 테이블에 쌓이고, 다음 판단 프롬프트에 종목별 최신 5개와 공통 3개가 자동으로 들어간다.
  - **지침 변경 제안** → 자동 반영하지 않는다. 사람이 보고 `rules/*.md`에 직접 넣는다.

### 자동 실행 (launchd)

macOS 에서는 저장소 루트의 `scripts/launchd.sh` 로 등록한다. 국내는 평일 16:10, 미국은 화~토 07:10(맥의 현지 시각, 한국 시간대 기준)에 `daily`를 실행한다. 로그는 `~/Library/Logs/swingbot.log`.

```bash
sh scripts/launchd.sh install swingbot.kr swingbot.us    # 등록 (저장소 루트에서)
sh scripts/launchd.sh uninstall swingbot.kr swingbot.us  # 해제
```

> ⚠ 저장소가 `~/Documents` 같은 보호된 폴더에 있으면, launchd 로 실행한 Python 이 macOS 의 파일 접근 권한(TCC) 대기로 멈출 수 있다. 시스템 설정 → 개인정보 보호 및 보안 → 전체 디스크 접근(또는 파일 및 폴더)에서 사용하는 python3 를 허용하거나, 저장소를 보호되지 않은 폴더로 옮긴다.
>
> 리눅스 등에서는 cron 으로 같은 명령(`cd swing && python3 -m swingbot daily --market kr`)을 돌린다.

## 4. 종목별 지침 (`rules/`)

| 파일 | 범위 |
|---|---|
| `rules/_common.md` | 전 종목 공통 운영 규칙 (기본 원칙은 `prompts/swing_trader_ko.md`) |
| `rules/markets/kr.md`, `us.md` | 시장별 규칙(가격제한폭, 조건주문 감시 시간, 실적 갭 등) |
| `rules/symbols/<종목>.md` | 종목별 규칙. `python3 -m swingbot rules-new 005930` 으로 템플릿 생성 |

- **본문**은 판단 프롬프트에 그대로 들어간다. 우선순위는 종목 > 시장 > 공통이다. 템플릿의 `<!-- 예시 -->` 주석은 들어가지 않는다.
- **front matter**(`---` 사이)는 코드가 강제하는 수치다. `config.json`의 `risk` 키 이름을 그대로 쓴다.
  ```yaml
  ---
  enabled: true        # false 면 이 종목은 판단·주문하지 않음
  max_stop_pct: 12     # 변동성 큰 종목만 손절폭 한도 완화
  risk_per_trade_pct: 0.5
  ---
  ```

## 명령 요약

```bash
python3 -m swingbot discover --market kr        # 후보 발굴 (무료, 30~60초)
python3 -m swingbot scan [--market kr]          # 관심종목 지표 (무료)
python3 -m swingbot run  [--market us] [--symbol NVDA] [--force] [--execute]
python3 -m swingbot review --market kr [--date 2026-11-24] [--force]
python3 -m swingbot daily  --market us          # discover + run + review
python3 -m swingbot status                      # 보유·대기·성과·최근 복기
python3 -m swingbot history SYMBOL
python3 -m swingbot rules-new SYMBOL
python3 -m unittest discover -s tests -v        # 오프라인 테스트 26개(모의·가짜 실거래·지침·복기·발굴·현금)
```

비용: LLM 판단은 후보 종목당 약 $0.1(20초 정도), 복기는 시장별 하루 1회에 약 $0.1~0.2. 추세 점수가 낮은 종목은 LLM을 부르지 않는다.

## 리스크 규칙 (`config.json` → `risk`, 종목 front matter로 덮어쓰기 가능)

| 키 | 기본 | 뜻 |
|---|---|---|
| `risk_per_trade_pct` | 1.0 | 손절 시 잃는 금액 = 계좌의 1%(1R). 수량 = 1R ÷ (진입가 − 손절가) |
| `max_position_pct` | 20 | 한 종목 최대 비중 |
| `max_open_positions` / `max_new_entries_per_day` | 5 / 2 | 보유+대기 종목 수, 하루 신규 진입 수 |
| `max_stop_pct` / `min_rr` | 10 / 2.0 | 손절폭 한도, 1차 목표 기준 보상/위험 최소치 |
| `min_confidence` / `min_trend_score` | 0.6 / 4 | LLM 확신도, 추세 템플릿 점수 최소치 |
| `max_entry_gap_pct` | 5 | 진입가가 현재가에서 이보다 멀면 거절 |

## 로드맵

1. 백테스트: 과거 날짜별로 발굴 깔때기를 다시 돌려 셋업별 사후 성과 측정 → 조건 수치 검증(LLM 판단은 그다음)
2. 계좌 평가금 자동 조회(지금은 `account_equity_krw` 고정값), 실적 발표일 데이터
3. 대시보드(`web/`) 스윙 탭: 판단 근거·복기 열람

주의: 판단은 수익을 보장하지 않는다. 토스 WTS 경로는 비공식이라 예고 없이 깨질 수 있다.
