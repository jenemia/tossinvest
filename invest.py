#!/usr/bin/env python3
"""투자 방법론 선택 진입점. 고른 방법론의 코드만 실행한다(두 패키지는 코드·설정·데이터를 공유하지 않는다).

  python3 invest.py swing <명령> [옵션]   → swing/  의 swingbot (스윙매매: 3~20 거래일, 추세·셋업·손절)
  python3 invest.py value <명령> [옵션]   → value/  의 valuebot (가치투자: 1~3년, 불곰식 3단계·분할매수)
  python3 invest.py                       → 방법론별 명령 목록

예)
  python3 invest.py swing daily --market kr
  python3 invest.py value screen
  python3 invest.py value analyze --top 3
"""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent

STRATEGIES = {
    "swing": {
        "dir": ROOT / "swing", "module": "swingbot", "title": "스윙매매",
        "desc": "보유 3~20 거래일. 추세 템플릿·셋업(돌파/VCP/눌림목) → Claude 판단 → 1R 리스크·손절 게이트 → 모의/실거래",
        "commands": ["discover --market kr|us", "run [--market] [--symbol] [--execute]", "review --market kr|us",
                     "daily --market kr|us", "status", "history SYMBOL"],
    },
    "value": {
        "dir": ROOT / "value", "module": "valuebot", "title": "가치투자",
        "desc": "보유 1~3년. 불곰식 3단계: 부채비율·이익 성장·FD PER(코드) → 조사·IR 질문(Claude) → 1년 분할매수, 수익률 기준 매도",
        "commands": ["screen", "analyze SYMBOL | --top N [--avg-cost --tranches-done --first-buy]",
                     "backtest [--eps-mode trailing|foresight] [--set key=value]"],
    },
}


def usage() -> str:
    lines = ["사용법: python3 invest.py <swing|value> <명령> [옵션]", ""]
    for key, s in STRATEGIES.items():
        lines.append(f"[{key}] {s['title']} — {s['desc']}")
        lines += [f"    python3 invest.py {key} {c}" for c in s["commands"]]
        lines.append(f"    자세한 옵션: python3 invest.py {key} -h")
        lines.append("")
    return "\n".join(lines)


def main(argv=None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if not argv or argv[0] in ("-h", "--help", "help"):
        print(usage())
        return 0
    key, rest = argv[0], argv[1:]
    s = STRATEGIES.get(key)
    if not s:
        print(f"알 수 없는 방법론: {key}\n\n{usage()}", file=sys.stderr)
        return 2
    # 패키지 폴더에서 실행해야 그 패키지의 config.json·data/ 를 쓴다
    return subprocess.run([sys.executable, "-m", s["module"], *rest], cwd=s["dir"]).returncode


if __name__ == "__main__":
    sys.exit(main())
