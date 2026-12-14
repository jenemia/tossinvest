# Contributing · 기여 안내

Thanks for helping! 한국어·English 모두 환영합니다.

## Ground rules

- **No secrets or personal data.** Never commit tokens, account numbers, `data-store/` contents, `.env`, or screenshots that show balances. `vendor/` and data folders are git-ignored on purpose.
- **Keep safety gates.** Changes must not make live trading the default, widen the dashboard's read-only `tossctl` allow-list, or give LLM calls more tools than they need.
- **No investment claims.** Don't add performance promises or marketing copy that could read as investment advice (see [DISCLAIMER.md](DISCLAIMER.md)).
- **Zero runtime dependencies.** Prefer the Node.js and Python standard libraries.

## Development

```bash
node --test analyst/tests/*.test.mjs web/tests/*.test.mjs watch/tests/*.test.mjs
python3 -m unittest llmcli.test_llmcli
(cd swing && python3 -m unittest discover -s tests)
(cd value && python3 -m unittest discover -s tests)
```

Tests must not call an LLM, a broker or the network. Use the injected fakes the existing tests use.

## Adding an LLM CLI

1. Add a `case` to `buildInvocation` and `parseOutput` in [`analyst/core/llm.mjs`](analyst/core/llm.mjs).
2. Mirror it in [`llmcli/__init__.py`](llmcli/__init__.py) for the Python bots.
3. Add tests for the argument list and output parsing in `analyst/tests/llm.test.mjs` and `llmcli/test_llmcli.py`.
4. Add a row to the LLM table in both READMEs, including how tools are isolated.

## Commits and PRs

Small, focused PRs with a short description of before/after are easiest to review. Code comments and docs may be in Korean or English.
