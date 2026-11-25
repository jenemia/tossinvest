# 가치투자 (valuebot)

1~3년 보유를 전제로 한 **불곰식 3단계 가치투자**. 스윙매매(`../swing`, swingbot)와 코드·설정·데이터를 공유하지 않는 별도 패키지다.
어느 방법론을 쓸지는 저장소 루트의 `invest.py`에서 고른다(`python3 invest.py value ...`).

```
screen (코드, 1단계)  →  analyze (Claude, 2단계 조사 + 3단계 IR 질문)  →  사람이 확인 후 1년에 걸쳐 4회 분할매수
부채비율 ≤ 100%           이익 질·해자·희석·반론·적정가치                      매도: +50% / FD PER ≥ 15 / 근거 훼손
영업이익 성장 전망
FD PER ≤ 10               backtest: 1단계 규칙만 과거 재현(LLM 없음)
```

전략·출처·수치 근거·백테스트 결과와 한계: **[docs/value_strategy.md](docs/value_strategy.md)**

## 시작

```bash
cd value
cp config.example.json config.json         # account_equity_krw, strategy 수치 조정
python3 -m valuebot screen                 # 1단계 후보 (무료, 약 1분) → data/screens/
python3 -m valuebot analyze --top 3        # 2·3단계 Claude 분석 (종목당 약 $0.1) → reports/
python3 -m valuebot analyze 073560 --avg-cost 1500 --tranches-done 2 --first-buy 2026-03-02   # 보유 종목 점검
python3 -m valuebot backtest [--eps-mode foresight] [--set max_fd_per=8 --set tranches=1] [--limit 200]
python3 -m unittest discover -s tests -v   # 오프라인 테스트 15개
```

루트에서: `python3 invest.py value screen` 처럼 같은 명령을 쓴다.

## 구성

| 파일 | 역할 |
|---|---|
| `valuebot/fundamentals.py` | 네이버 금융 모바일 API — 연간(3년 + 컨센서스 1년)·분기(5개)·시세·공시 제목. 하루 캐시 |
| `valuebot/market.py` | 야후 일봉, 네이버 시총 순위 유니버스(코스피 500 + 코스닥 700) |
| `valuebot/strategy.py` | 1단계 판정(FD PER·희석·일회성 이익·급등), 점수, 분할 계획, 매도 판정, Claude 분석 |
| `valuebot/backtest.py` | 매월 1단계 필터 → 다음 날 시가 분할매수 → 수익률·비싸짐·근거 훼손 매도 |
| `valuebot/llm.py` | `claude -p` 호출(도구 끔) |
| `prompts/value_investor_ko.md` | 2·3단계 프롬프트 |

주의: 판단은 수익을 보장하지 않는다. 네이버·야후 API는 비공식이라 예고 없이 바뀔 수 있다. 주문 기능은 없다(분석·계획까지).
