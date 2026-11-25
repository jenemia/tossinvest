"""valuebot 명령줄 — 가치투자(불곰식 3단계, 국내).

  python3 -m valuebot screen                                   1단계 후보(부채비율·이익 성장·FD PER), LLM 없음
  python3 -m valuebot analyze SYMBOL | --top N [--avg-cost --tranches-done --first-buy --note]   2·3단계 Claude 분석
  python3 -m valuebot backtest [--eps-mode trailing|foresight] [--set max_fd_per=8 ...] [--limit N]

설정은 config.json(없으면 config.example.json 을 복사), 결과는 data/·reports/ 에 남는다.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from pathlib import Path
from typing import Dict, List

from . import backtest, fundamentals, market, strategy

ROOT = Path(__file__).resolve().parent.parent
SCREEN_DIR = ROOT / "data" / "screens"
REPORT_DIR = ROOT / "reports"


def load_config(path: Path) -> Dict:
    if not path.exists():
        sys.exit(f"설정 파일 없음: {path}\n  cp config.example.json config.json 후 수정하세요.")
    return json.loads(path.read_text(encoding="utf-8"))


def cmd_screen(cfg: Dict, args) -> None:
    picks = strategy.ValueScreener(cfg, SCREEN_DIR).run()
    print(f"{'순위':>4} {'종목':<8}{'이름':<14}{'점수':>6}{'FD PER':>8}{'부채%':>7}{'영업익 성장':>10}{'ROE':>6}{'여력':>7}  출처")
    for r in picks:
        m = r["metrics"]
        g = "-" if m["op_growth_pct"] is None else f"{m['op_growth_pct']:.0f}%"
        print(f"{r['rank']:>4} {r['symbol']:<8}{r['name'][:12]:<14}{r['score']:>6.1f}{m['fd_per']:>8.2f}"
              f"{m['debt_ratio'] or 0:>7.0f}{g:>10}{m['roe'] or 0:>6.1f}{m['upside_pct'] or 0:>6.0f}%  "
              f"{m['ni_source']}{' · 희석 가산' if m['dilution_pct'] else ''}")
    print("다음: python3 -m valuebot analyze --top 3  (2·3단계 Claude 분석, 종목당 약 $0.1)")


def cmd_analyze(cfg: Dict, args) -> None:
    if args.symbol:
        items = [{"symbol": args.symbol}]
    else:
        s = strategy.latest_screen(SCREEN_DIR)
        if not s:
            sys.exit("스크리너 결과가 없습니다. 먼저 screen 을 실행하세요.")
        items = [{"symbol": r["symbol"], "name": r["name"], "yahoo": r.get("yahoo")} for r in s["picks"][:args.top]]
    for it in items:
        out = strategy.analyze(cfg, it, REPORT_DIR, args.avg_cost, args.tranches_done, args.first_buy, args.note or "")
        print(f"{it['symbol']} {out.get('_name', '')}: {out.get('verdict')} ({out.get('confidence')}) — {out.get('summary', '')}")
        print(f"  보고서: {out['_report']}")


def _parse_sets(pairs: List[str]) -> Dict:
    out = {}
    for kv in pairs or []:
        k, v = kv.split("=", 1)
        out[k] = float(v) if "." in v else int(v)
    return out


def cmd_backtest(cfg: Dict, args) -> None:
    res = backtest.simulate(cfg, args.eps_mode, args.start, args.end, _parse_sets(args.set), args.limit)
    s = backtest.summarize(res)
    print(json.dumps({"params": res["params"], "summary": s}, ensure_ascii=False, indent=1))
    for t in sorted(res["closed"], key=lambda t: t["exit"]):
        print(f"  청산 {t['exit']} {t['symbol']} {t['name'][:10]:<10} {t['reason']:<10} {t['ret_pct']:>7.2f}% "
              f"{t['held_days']}일 {t['tranches']}회차")
    for p in res["open"]:
        print(f"  보유 {p['first']} {p['symbol']} {p['name'][:10]:<10} {p['ret_pct']:>7.2f}% {p['tranches']}회차")
    out = ROOT / "data" / "backtests" / f"{date.today().isoformat()}-{args.eps_mode}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({**res, "summary": s}, ensure_ascii=False), encoding="utf-8")
    print(f"결과: {out}")


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(prog="valuebot", description="가치투자(불곰식 3단계, 국내) — 1단계 코드, 2·3단계 Claude + 사람")
    ap.add_argument("--config", default=str(ROOT / "config.json"))
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("screen", help="1단계 후보")
    sp = sub.add_parser("analyze", help="2·3단계 Claude 분석")
    sp.add_argument("symbol", nargs="?")
    sp.add_argument("--top", type=int, default=3, help="종목을 안 주면 최근 screen 상위 N개")
    sp.add_argument("--avg-cost", type=float, help="보유 중이면 평균단가")
    sp.add_argument("--tranches-done", type=int, default=0)
    sp.add_argument("--first-buy", help="첫 매수일 YYYY-MM-DD")
    sp.add_argument("--note", help="관심 분야·직접 확인한 사실 등 Claude 에 줄 메모")
    sp = sub.add_parser("backtest", help="1단계 규칙 과거 재현")
    sp.add_argument("--eps-mode", choices=["trailing", "foresight"], default="trailing")
    sp.add_argument("--start")
    sp.add_argument("--end")
    sp.add_argument("--limit", type=int, help="유니버스 앞 N개만(빠른 확인용)")
    sp.add_argument("--set", action="append", help="strategy 설정 덮어쓰기, 예: --set max_fd_per=8")

    args = ap.parse_args(argv)
    cfg = load_config(Path(args.config))
    market.CACHE_DIR = fundamentals.CACHE_DIR = ROOT / "data" / "cache"
    {"screen": cmd_screen, "analyze": cmd_analyze, "backtest": cmd_backtest}[args.cmd](cfg, args)


if __name__ == "__main__":
    main()
