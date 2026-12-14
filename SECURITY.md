# Security policy · 보안 정책

This project talks to a brokerage account and runs LLM CLIs, so please report security problems privately.

- **How to report:** use GitHub's **"Report a vulnerability"** button on the repository's Security tab. Please do not open a public issue for vulnerabilities.
- **In scope:** anything that could place or change an order without human approval, expose account data or the analysis-server token, let web content fed to an LLM escape its tool restrictions, or bypass the read-only dashboard allow-list.
- **Out of scope:** bugs in third-party tools (`tossctl`, LLM CLIs, Chrome); report those upstream.

보안 문제는 공개 이슈 대신 저장소 Security 탭의 **Report a vulnerability** 로 알려 주세요.
