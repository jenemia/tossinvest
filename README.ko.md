<div align="center">

# tossinvest

**내 컴퓨터에서 돌리는 AI 투자 위원회. 한국·미국 주식 리포트, 여러 투자자 페르소나의 종목 상담, 매달 코스피200 추천, 모의매매가 기본인 자동매매까지. 이미 쓰고 있는 LLM CLI 로 동작합니다.**

[English](README.md) · [상세 가이드](docs/ko/guide.md) · [법적 고지](DISCLAIMER.md)

![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)
![Node.js 22+](https://img.shields.io/badge/node-%3E%3D22-339933?logo=node.js&logoColor=white)
![Python 3.11+](https://img.shields.io/badge/python-%3E%3D3.11-3776AB?logo=python&logoColor=white)
![LLM: Claude · Codex · Gemini · any CLI](https://img.shields.io/badge/LLM-Claude%20%C2%B7%20Codex%20%C2%B7%20Gemini%20%C2%B7%20any%20CLI-8A2BE2)

</div>

> [!WARNING]
> **투자 권유가 아닙니다.** 이 소프트웨어의 결과물은 모두 LLM 이 만든 참고 자료입니다. 이 결과물로 만든 리포트나 상담을 **다른 사람에게 대가를 받고 제공하려면 자본시장법에 따라 금융위원회에 투자자문업 등록이나 유사투자자문업 신고가 필요할 수 있습니다.** 공유하거나 수익화하기 전에 [DISCLAIMER.md](DISCLAIMER.md) 를 꼭 읽어 주세요.

## 특징

- **쓰던 LLM CLI 를 그대로.** 코드에 API 키가 없습니다. 이미 로그인된 CLI 를 부릅니다. 기본은 Claude Code 이고, OpenAI Codex, Gemini CLI, 또는 표준입력으로 프롬프트를 받는 아무 명령(Ollama 등)으로 바꿀 수 있습니다.
- **의견 하나가 아니라 위원회.** 투자자 페르소나 6명이 서로의 의견을 보지 않고 판단하고, 의장 와룡선생이 종합합니다. **합의 점수는 모델이 아니라 코드가 계산**합니다.
- **데이터에 근거.** 네이버 금융·야후 파이낸스의 시세, 컨센서스 목표가, 여러 해 실적, 미국 종목의 부채·현금흐름 지표를 프롬프트에 넣어 기억이 아닌 숫자로 판단하게 합니다.
- **성적표로 채점.** 이미 낸 판단을 1·3·6·12개월 뒤 지수 대비 초과수익으로 채점합니다(미래를 아는 백테스트는 하지 않음).
- **곳곳에 안전장치.** 조회 전용 대시보드, 모의매매 기본값, 주문 전 사람 승인, LLM 도구 제한.
- **실행 의존성 없음.** Node.js 와 Python 표준 라이브러리만 씁니다.

## 예시

2026-12-01 아침 데이터로 앤트로픽(ANT)에 대해 받은 AI 위원회 상담입니다.

<p align="center"><img src="docs/examples/consult-anthropic-ANT-2026-12-01.png" alt="앤트로픽(ANT) 위원회 합의 게이지와 위원별 판단" width="640"></p>

위원 5명 중 3명이 약세, 2명이 중립으로 봐서 코드가 계산한 합의 점수는 -0.46 입니다. 의장의 결론은 매출 성장은 강하지만 가격이 큰 미래 이익을 이미 반영해 106.45달러에서 새로 사기는 어렵다는 것입니다. 6쪽 전체는 [docs/examples/consult-anthropic-ANT-2026-12-01.pdf](docs/examples/consult-anthropic-ANT-2026-12-01.pdf) 에서 볼 수 있습니다.

위원은 유명 투자자의 투자 방식을 본뜬 AI 캐릭터이며 실제 인물의 의견이 아닙니다. 숫자는 그날 기준이라 지금과 다를 수 있습니다. 이 예시는 시연용으로 무료 공개한 것이며 투자 권유가 아닙니다.

## 구성

| 모듈 | 하는 일 | 포트 |
|---|---|---|
| [`analyst/`](analyst) | **분석 서버.** 도표가 들어간 주식분석 리포트와 PDF, 추가 질문이 되는 AI 위원회 상담, 매달 코스피200 추천과 직전 달 비교, 성적표. `/v1` REST API. | 4220 |
| [`web/`](web) | **대시보드.** [`tossctl`](https://github.com/JungHoonGhae/tossinvest-cli) 로 계좌·보유 종목·매수분별 거래 기록을 조회만 하고, 분석 화면을 넘겨 보여 줍니다. | 4210 |
| [`watch/`](watch/README.md) | **조건 감시.** 위원 의견을 실적·수주·가격선 조건으로 바꿔 매일 확인하고, 사람이 승인해야 나가는 주문을 제안합니다. 기본 모의. | 4230 |
| [`swing/`](swing/README.md) | **스윙매매 봇.** 일봉 지표 → LLM 판단 → 리스크·현금 게이트 → 모의/실거래, 매매 일지와 복기. | CLI |
| [`value/`](value/README.md) | **가치투자 봇.** 부채비율·이익 성장·FD PER 3단계 선별, 조사 프롬프트, 1년 분할매수 계획. | CLI |

계좌 정보는 `web`·`watch`·봇에만 있고, 분석 서버는 `tossctl` 을 부르지 않습니다. 구조 그림은 [README.md](README.md#how-it-works) 에 있습니다.

## 빠른 시작

**필요한 것:** Node.js 22 이상, Python 3.11 이상(봇만), Google Chrome 또는 Chromium(PDF 만), 로그인된 LLM CLI 하나. 토스증권 계좌와 [`tossctl`](https://github.com/JungHoonGhae/tossinvest-cli) 은 대시보드·조건 감시·실거래에만 필요하고, 리포트·상담·추천은 없어도 됩니다.

```bash
git clone https://github.com/jenemia/tossinvest && cd tossinvest

# 위원 페르소나(상담·추천에 필요)와 도표 규칙(리포트 도표)
git clone https://github.com/virattt/ai-hedge-fund vendor/ai-hedge-fund
git clone https://github.com/cathrynlavery/diagram-design vendor/diagram-design

cp .env.example .env                 # LLM·모델·포트 고르기
node --env-file=.env analyst/server.mjs
# → http://127.0.0.1:4220/ui/?k=$(cat ~/.config/analyst/token) 열기
```

대시보드도 켜려면(먼저 `tossctl auth login`):

```bash
node --env-file=.env web/server.mjs   # → http://127.0.0.1:4210/
```

macOS 에서 계속 켜 두려면 launchd 로 등록합니다. 스크립트가 지금 저장소 위치와 사용자에 맞춰 plist 를 만듭니다.

```bash
sh scripts/launchd.sh print analyst            # 미리 보기
sh scripts/launchd.sh install analyst stocks   # 등록 (stocks = web)
LABEL_PREFIX=com.myname sh scripts/launchd.sh install analyst   # launchd 이름 앞부분 바꾸기
```

리눅스에서는 systemd 등으로 같은 명령을 실행하세요. 포트를 인터넷에 그대로 열지 말고 Tailscale 같은 사설망이나 인증이 있는 리버스 프록시를 앞에 두세요.

## LLM CLI 연결

`LLM_PROVIDER` 로 고릅니다. Node 와 Python 모듈이 모두 같은 어댑터를 거칩니다: [`analyst/core/llm.mjs`](analyst/core/llm.mjs), [`llmcli/`](llmcli/__init__.py).

| `LLM_PROVIDER` | 실행 명령 | 웹 검색 | 도구 격리 | 비용 기록 | 상태 |
|---|---|---|---|---|---|
| `claude` (기본) | `claude -p … --output-format json` | ✅ | 도구를 이름으로 허용, 셸·파일 쓰기 불가 | ✅ | 실제 운영에서 사용 |
| `codex` | `codex exec --sandbox read-only -` | ✅ (`--search`) | 읽기 전용 샌드박스 | — | 실험적 |
| `gemini` | `gemini --output-format json -p …` | 내장 도구 | 기본 승인 모드(승인 없이 쓰기·셸 불가) | — | 실험적 |
| `command` | `$LLM_COMMAND` (프롬프트는 표준입력) | — | 명령에 따라 다름 | — | 실험적 |

```bash
LLM_PROVIDER=codex                          node analyst/server.mjs
LLM_PROVIDER=gemini LLM_MODEL=flash         node analyst/server.mjs
LLM_PROVIDER=command LLM_COMMAND="ollama run qwen3" python3 invest.py value analyze --top 3
```

`LLM_BIN` 으로 실행 파일 경로를, `LLM_EXTRA_ARGS` 로 CLI 버전에 필요한 플래그를 덧붙일 수 있습니다. 리포트와 위원회 프롬프트는 Claude 에 맞춰 다듬었으므로 다른 모델은 출력 형식이 어긋날 수 있고, 웹 검색이 없는 모델은 리포트가 빈약해집니다. 예전 이름 `CLAUDE`(실행 파일), `REPORT_MODEL`(모델)도 그대로 읽습니다.

## 설정

모든 설정은 환경변수입니다. [`.env.example`](.env.example) 과 [상세 가이드](docs/ko/guide.md) 를 보세요.

## 시험

```bash
node --test analyst/tests/*.test.mjs web/tests/*.test.mjs watch/tests/*.test.mjs
python3 -m unittest llmcli.test_llmcli
(cd swing && python3 -m unittest discover -s tests)
(cd value && python3 -m unittest discover -s tests)
```

시험은 LLM·증권사·네트워크를 부르지 않습니다.

## 안전장치

- 대시보드는 읽기 전용 `tossctl` 명령만 화이트리스트로 부릅니다.
- `tossctl` 의 거래는 기본으로 꺼져 있고, 조건 감시와 봇은 기본 모의입니다. 실주문에는 `WATCH_ALLOW_LIVE=1`(또는 봇의 `mode`), `tossctl` 거래 허용, 사람의 승인이 모두 필요합니다.
- 서버는 `127.0.0.1` 에만 열리고, 분석 API 는 권한 `0600` 파일에 저장된 토큰을 요구합니다.
- LLM 호출에는 필요한 도구만 줍니다(리포트는 웹 검색, 위원 판단은 도구 없음).

## 감사의 말

- [virattt/ai-hedge-fund](https://github.com/virattt/ai-hedge-fund) (MIT): AI 위원회는 이 저장소의 설계를 참고해 새로 구현했습니다(fork 아님). 투자자 에이전트가 서로 독립적으로 판단하고, 각자의 신호와 확신도를 코드로 평균해 합의 점수를 내는 방식을 따왔습니다. 페르소나 프롬프트는 각자 `vendor/` 에 받은 사본을 실행할 때 읽으며, 이 저장소에는 원본의 코드나 프롬프트 문장이 들어 있지 않습니다.
- [cathrynlavery/diagram-design](https://github.com/cathrynlavery/diagram-design) (MIT): 리포트 도표 규칙(`vendor/` 에서 실행할 때 읽음)
- [JungHoonGhae/tossinvest-cli](https://github.com/JungHoonGhae/tossinvest-cli): 비공식 토스증권 CLI(`tossctl`), 외부 프로그램으로 호출

이 프로젝트는 토스증권(비바리퍼블리카), 네이버, 야후, Anthropic, OpenAI, Google 과 관련이 없습니다.

## 기여

이슈와 PR 을 환영합니다. [CONTRIBUTING.md](CONTRIBUTING.md) 를 보세요. 보안 문제는 [SECURITY.md](SECURITY.md).

## 라이선스

[MIT](LICENSE). 투자·규제 관련 고지는 [DISCLAIMER.md](DISCLAIMER.md) 에 있습니다.
