<div align="center">

# tossinvest

**A self-hosted AI investment committee for Korean and US stocks — research reports, multi-persona consultations, monthly KOSPI 200 picks and paper-first auto-trading, powered by the LLM CLI you already use.**

[한국어](README.ko.md) · [Detailed guide (KO)](docs/ko/guide.md) · [Legal notice](DISCLAIMER.md)

![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)
![Node.js 22+](https://img.shields.io/badge/node-%3E%3D22-339933?logo=node.js&logoColor=white)
![Python 3.11+](https://img.shields.io/badge/python-%3E%3D3.11-3776AB?logo=python&logoColor=white)
![LLM: Claude · Codex · Gemini · any CLI](https://img.shields.io/badge/LLM-Claude%20%C2%B7%20Codex%20%C2%B7%20Gemini%20%C2%B7%20any%20CLI-8A2BE2)
![Dependencies: none](https://img.shields.io/badge/runtime%20deps-none-brightgreen)

</div>

> [!WARNING]
> **Not investment advice.** Everything this software produces is LLM-generated reference material. In Korea, **selling reports or advice built with it to others may require registering or reporting with the Financial Services Commission** (investment advisory / quasi-investment-advisory business under the Capital Markets Act). Read [DISCLAIMER.md](DISCLAIMER.md) before you share or monetise any output.

## Why tossinvest?

- **Bring your own LLM CLI.** No API keys in the code. It shells out to a CLI you are already signed in to: Claude Code by default, or OpenAI Codex, Gemini CLI, or any command that reads a prompt on stdin (Ollama, llm, …).
- **An AI investment committee, not a single opinion.** Six investor personas judge each stock independently, a chair synthesises, and a **consensus score is computed by code**, not by the model.
- **Grounded in data.** Prompts carry Naver Finance and Yahoo Finance quotes, consensus targets, multi-year financials and US balance-sheet/FCF metrics, so the model reasons over numbers instead of memory.
- **It keeps score.** A forward-only scoreboard grades past calls against the index at 1/3/6/12 months. No look-ahead backtests.
- **Safety gates everywhere.** Read-only dashboard, paper trading by default, human approval before any order, and LLMs run with tools locked down.
- **Zero runtime dependencies.** Plain Node.js and Python standard library. Clone and run.

## Example output

An AI-committee consultation on Anthropic (ANT), generated on 2026-12-01 with data as of that morning.

<p align="center"><img src="docs/examples/consult-anthropic-ANT-2026-12-01.png" alt="Committee gauge and per-persona verdicts for Anthropic (ANT)" width="640"></p>

Three of five personas leaned bearish and two neutral, for a code-computed consensus score of -0.46. The chair's take: strong revenue growth, but the price already assumes large future profits, so it would not buy at $106.45. Read the full six-page report (in Korean) in [docs/examples/consult-anthropic-ANT-2026-12-01.pdf](docs/examples/consult-anthropic-ANT-2026-12-01.pdf).

The personas are AI characters modelled on well-known investing styles, not the views of the real people. The numbers are a snapshot of that day and will be out of date. This example is shared for free as a demonstration and is not investment advice.

## Features

| Module | What it does | Port |
|---|---|---|
| [`analyst/`](analyst) | **Analysis server.** Research reports with inline SVG charts and PDF export, AI-committee consultations with follow-up Q&A, monthly KOSPI 200 recommendations with month-over-month diffs, forward scoreboard. REST API under `/v1`. | 4220 |
| [`web/`](web) | **Dashboard.** Read-only account view (holdings, P&L, lot-level trade history) via [`tossctl`](https://github.com/JungHoonGhae/tossinvest-cli), and proxies the analysis UI. | 4210 |
| [`watch/`](watch/README.md) | **Condition watcher.** Turns committee opinions into trackable conditions (earnings, orders, price lines), checks them daily, and proposes orders that a human must approve. Paper by default. | 4230 |
| [`swing/`](swing/README.md) | **Swing-trading bot.** Daily indicators → LLM decision → risk and cash gates → paper or live orders, with a journal and self-review. | CLI |
| [`value/`](value/README.md) | **Value-investing bot.** Three-step screen (debt, earnings growth, fully-diluted PER), research prompts and a staged buying plan. | CLI |

## How it works

```mermaid
flowchart LR
  subgraph You
    B[Browser / phone]
  end
  subgraph "Your machine (127.0.0.1)"
    W["web :4210<br/>read-only dashboard"]
    A["analyst :4220<br/>reports · consults · picks"]
    WA["watch :4230<br/>conditions · approvals"]
    S["swing / value<br/>Python bots"]
    L{{"LLM CLI adapter<br/>claude · codex · gemini · command"}}
  end
  T[(tossctl → Toss Securities)]
  D[(Naver Finance · Yahoo Finance)]
  B --> W -- "/v1 + token" --> A
  W --> T
  WA --> T
  A --> D
  A --> L
  WA --> L
  S --> L
  S --> T
```

Account data stays in `web`, `watch` and the bots; the analysis server never calls `tossctl`.

## Quick start

**Requirements:** Node.js 22+, Python 3.11+ (bots only), Google Chrome or Chromium (PDF export only), and at least one LLM CLI signed in. A Toss Securities account and [`tossctl`](https://github.com/JungHoonGhae/tossinvest-cli) are only needed for the dashboard, watcher and live trading. Research, consultations and picks work without them.

```bash
git clone https://github.com/jenemia/tossinvest && cd tossinvest

# Persona prompts (needed for consultations and picks) and chart rules (for report charts)
git clone https://github.com/virattt/ai-hedge-fund vendor/ai-hedge-fund
git clone https://github.com/cathrynlavery/diagram-design vendor/diagram-design

cp .env.example .env                 # pick your LLM, model, ports …
node --env-file=.env analyst/server.mjs
# → open http://127.0.0.1:4220/ui/?k=$(cat ~/.config/analyst/token)
```

Run the dashboard too (needs `tossctl auth login` first):

```bash
node --env-file=.env web/server.mjs   # → http://127.0.0.1:4210/
```

On macOS, keep the servers running with launchd. The script renders plists for your checkout and user:

```bash
sh scripts/launchd.sh print analyst            # preview
sh scripts/launchd.sh install analyst stocks   # register (stocks = web)
```

On Linux, use systemd or any process manager with the same commands. Never expose the ports directly to the internet; put a private network such as Tailscale or an authenticating reverse proxy in front.

## LLM CLI support

Choose the CLI with `LLM_PROVIDER`. Every module (Node and Python) goes through one adapter: [`analyst/core/llm.mjs`](analyst/core/llm.mjs) and [`llmcli/`](llmcli/__init__.py).

| `LLM_PROVIDER` | Command used | Web search | Tool isolation | Cost tracking | Status |
|---|---|---|---|---|---|
| `claude` (default) | `claude -p … --output-format json` | ✅ | Tools allow-listed by name; no shell or file writes | ✅ | Used in production |
| `codex` | `codex exec --sandbox read-only -` | ✅ (`--search`) | Read-only sandbox | — | Experimental |
| `gemini` | `gemini --output-format json -p …` | Built-in tools | Default approval mode (no writes or shell without approval) | — | Experimental |
| `command` | `$LLM_COMMAND` with the prompt on stdin | — | Whatever the command does | — | Experimental |

```bash
LLM_PROVIDER=codex                         node analyst/server.mjs
LLM_PROVIDER=gemini LLM_MODEL=flash        node analyst/server.mjs
LLM_PROVIDER=command LLM_COMMAND="ollama run qwen3" python3 invest.py value analyze --top 3
```

`LLM_BIN` overrides the executable path and `LLM_EXTRA_ARGS` appends flags if your CLI version needs them. Reports and committee prompts were tuned on Claude; other models may format output differently, and models without web search produce thinner reports. Prompts include web pages fetched by the model, so keep tool isolation on.

## Configuration

All settings are environment variables; see [`.env.example`](.env.example). The most common ones:

| Variable | Default | Purpose |
|---|---|---|
| `LLM_PROVIDER` / `LLM_MODEL` / `LLM_BIN` | `claude` / CLI default / from `PATH` | Which LLM CLI to run |
| `MAX_PROCS` | `8` | Max concurrent LLM processes on the analysis server |
| `TOSSCTL` | `tossctl` from `PATH` | Toss Securities CLI |
| `CHROME` | OS default install path | Chrome or Chromium for PDF export |
| `RECOMMEND_AUTO` | on | Set to `off` to disable the month-end KOSPI 200 run |
| `NOTIFY_URL` | unset | Optional webhook for watcher push alerts |

## Project layout

```text
analyst/   analysis server: core/ (LLM adapter, limiter) · services/ · data/ · render/ · ui/
web/       read-only dashboard and login helper for tossctl
watch/     condition watcher with human-approved orders
swing/     swing-trading bot (Python)     value/   value-investing bot (Python)
llmcli/    Python LLM CLI adapter shared by the bots
scripts/   launchd.sh (macOS service installer)
docs/ko/   detailed Korean guide
```

## Tests

```bash
node --test analyst/tests/*.test.mjs web/tests/*.test.mjs watch/tests/*.test.mjs
python3 -m unittest llmcli.test_llmcli
(cd swing && python3 -m unittest discover -s tests)
(cd value && python3 -m unittest discover -s tests)
```

No test calls an LLM, a broker or the network.

## Safety model

- The dashboard calls only an allow-list of read-only `tossctl` commands.
- Trading is off in `tossctl` by default. The watcher and bots default to paper mode; live orders need `WATCH_ALLOW_LIVE=1` (or the bot's `mode`), trading enabled in `tossctl`, and a human approval.
- Servers bind to `127.0.0.1`. The analysis API requires a bearer token stored with `0600` permissions.
- LLM calls get only the tools they need (web search for research, none for committee votes).

## Acknowledgements

- [virattt/ai-hedge-fund](https://github.com/virattt/ai-hedge-fund) (MIT): the AI committee is a re-implementation of its design (not a fork). It borrows the idea of investor agents that judge independently and a consensus score averaged in code from each signal and confidence. Its persona prompts are read at runtime from your own clone in `vendor/`; no code or prompt text from it is included in this repository.
- [cathrynlavery/diagram-design](https://github.com/cathrynlavery/diagram-design) (MIT): chart rules for reports, read at runtime from `vendor/`.
- [JungHoonGhae/tossinvest-cli](https://github.com/JungHoonGhae/tossinvest-cli): the unofficial Toss Securities CLI (`tossctl`), called as an external program.

This project is not affiliated with Toss Securities, Viva Republica, Naver, Yahoo, Anthropic, OpenAI or Google.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). See [DISCLAIMER.md](DISCLAIMER.md) for the investment and regulatory notice.
