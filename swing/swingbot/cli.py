"""swingbot 명령줄.

  python3 -m swingbot discover --market kr|us                 매수 후보 발굴(시총 상위 수백 종목, LLM 없음)
  python3 -m swingbot scan   [--market kr|us] [--symbol X]   지표·1차 필터만 (LLM·주문 없음)
  python3 -m swingbot run    [--market kr|us] [--symbol X] [--force] [--execute]
  python3 -m swingbot review --market kr|us [--date YYYY-MM-DD] [--force]   장 마감 후 복기
  python3 -m swingbot daily  --market kr|us [--execute]        discover + run + review (launchd 가 호출)
  python3 -m swingbot status                                   보유·대기·청산 성과
  python3 -m swingbot history SYMBOL [-n 10]                   판단 근거 이력
  python3 -m swingbot rules-new SYMBOL [--name 이름]            종목 지침 파일 만들기
  python3 -m swingbot protect SYMBOL --qty --stop --target [--execute]   수동 OCO (실계좌)

모드는 config.json 의 "mode"(paper | preview | live) 하나로 바뀐다. 판단·기록 코드는 모드와 무관하게 같다.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import date, timedelta
from pathlib import Path
from typing import Dict, List

from . import data, discovery, rules, tossctl, universe
from .brokers import make_broker
from .engine import Engine
from .journal import Journal
from .review import Reviewer

ROOT = Path(__file__).resolve().parent.parent


def load_config(path: Path) -> Dict:
    if not path.exists():
        sys.exit(f"설정 파일 없음: {path}\n  cp config.example.json config.json 후 수정하세요.")
    return json.loads(path.read_text(encoding="utf-8"))


def _items(cfg: Dict, args) -> List[Dict]:
    items = cfg["watchlist"]
    if getattr(args, "market", None):
        items = [i for i in items if i["market"] == args.market]
    if getattr(args, "symbol", None):
        items = [i for i in cfg["watchlist"] if i["symbol"] == args.symbol] or \
                [{"symbol": args.symbol, "market": args.market or "us"}]
    return items


def _run_items(cfg: Dict, j: Journal, args, mode: str) -> List[Dict]:
    """판단 대상 = 관심종목 + 최근 발굴 후보(LLM 대상) + 보유·대기 종목(관리가 끊기지 않게)."""
    items = _items(cfg, args)
    if getattr(args, "symbol", None):
        return items
    markets = [args.market] if getattr(args, "market", None) else ["kr", "us"]
    have = {i["symbol"] for i in items}
    extra = []
    if cfg.get("discovery", {}).get("enabled"):
        for m in markets:
            extra += discovery.candidate_items(j, m)
    for p in j.active(mode):
        if p["market"] in markets:
            extra.append({"symbol": p["symbol"], "market": p["market"], "name": p["symbol"]})
    for it in extra:
        if it["symbol"] not in have:
            have.add(it["symbol"])
            items.append(it)
    return items


def _journal(cfg: Dict) -> Journal:
    return Journal(ROOT / cfg["journal_path"])


def cmd_scan(cfg: Dict, args) -> None:
    j = _journal(cfg)
    eng = Engine(cfg, j, make_broker("paper", j, cfg))
    print(f"{'종목':<10}{'종가':>12}{'추세점수':>8}{'RSI':>7}{'ATR%':>7}{'52주고점대비':>12}{'거래량배수':>10}  후보")
    for it in _items(cfg, args):
        try:
            i = eng.analyze(it)["ind"]
        except Exception as e:  # noqa: BLE001
            print(f"{it['symbol']:<10} 오류: {e}")
            continue
        rl = rules.load(it, cfg)
        cand = rl["enabled"] and i["trend_template_score_calc"] >= rl["cfg"]["screen"]["min_trend_score_to_ask_llm"]
        print(f"{it['symbol']:<10}{i['close']:>12,.2f}{i['trend_template_score_calc']:>8}{i['rsi14'] or 0:>7.1f}"
              f"{i['atr_pct']:>7.2f}{i['pct_from_52w_high']:>11.1f}%{i['vol_ratio_vs_50d'] or 0:>10.2f}  "
              f"{'●' if cand else ''}{'' if rl['enabled'] else '(비활성)'}")


def cmd_run(cfg: Dict, args) -> None:
    j = _journal(cfg)
    broker = make_broker(cfg["mode"], j, cfg, execute=args.execute)
    Engine(cfg, j, broker).run(_run_items(cfg, j, args, broker.name), force=args.force)


def cmd_discover(cfg: Dict, args) -> None:
    j = _journal(cfg)
    cands = discovery.Screener(cfg, j).run(args.market)
    if not cands:
        return
    print(f"{'순위':>4} {'종목':<9}{'이름':<14}{'셋업':<9}{'점수':>6}{'RS':>6}{'추세':>5}{'고점대비':>8}{'ATR%':>6}  근거")
    for c in cands:
        m = c["metrics"]
        print(f"{c['rank']:>4} {c['symbol']:<9}{c['name'][:12]:<14}{c['setup']:<9}{c['score']:>6.1f}{m['rs_pct']:>6.0f}"
              f"{m['trend_score']:>5}{m['pct_from_52w_high']:>7.1f}%{m['atr_pct']:>6.1f}  "
              f"{'★' if c['to_llm'] else ' '} {c['why']}")
    print("★ = 다음 run 에서 Claude 판단 대상")


def cmd_review(cfg: Dict, args) -> None:
    j = _journal(cfg)
    mode = make_broker(cfg["mode"], j, cfg, execute=getattr(args, "execute", False)).name
    Reviewer(cfg, j, mode).run(args.market, args.date, force=args.force)


def cmd_daily(cfg: Dict, args) -> None:
    from datetime import datetime
    print(f"===== {datetime.now():%Y-%m-%d %H:%M} daily {args.market} =====")
    args.symbol, args.date = None, None
    if cfg.get("discovery", {}).get("enabled"):
        try:
            cmd_discover(cfg, args)
        except Exception as e:  # noqa: BLE001 - 발굴이 실패해도 관심종목·보유 관리는 계속
            print(f"[발굴] 실패: {e}")
    cmd_run(cfg, args)
    cmd_review(cfg, args)


def cmd_status(cfg: Dict, args) -> None:
    j = _journal(cfg)
    mode = cfg["mode"] if cfg["mode"] == "paper" else ("live" if cfg["mode"] == "live" else "preview")
    print(f"[모드 {mode}] 보유·대기")
    for p in j.active(mode):
        print(f"  {p['status']:<8}{p['symbol']:<10}{p['qty']:>6}주 진입 {p['fill_price'] or p['entry_price']} "
              f"손절 {p['stop']} 목표 {p['target']}")
    eng = Engine(cfg, j, make_broker("paper", j, cfg), log=lambda *_: None)
    eng.broker.name = mode  # 조회 전용: 해당 모드의 포지션 기준으로 계산
    for m in ("kr", "us"):
        try:
            print(f"[현금·위험 {m.upper()}]\n{eng.cash_state(m, cfg)['text']}")
        except Exception as e:  # noqa: BLE001
            print(f"[현금·위험 {m.upper()}] 계산 실패: {e}")
    closed = j.closed(mode)
    if closed:
        rs = [p["r_multiple"] or 0 for p in closed]
        print(f"청산 {len(rs)}건 · 승률 {sum(1 for r in rs if r > 0) / len(rs) * 100:.0f}% · "
              f"평균 {sum(rs) / len(rs):+.2f}R · 합계 {sum(rs):+.2f}R")
        for p in closed[-10:]:
            print(f"  {p['closed_as_of']} {p['symbol']:<10}{p['exit_reason']:<12}{p['r_multiple']:+.2f}R")
    rv = j.db.execute("SELECT as_of, market, summary, markdown_path FROM reviews WHERE mode=? ORDER BY id DESC LIMIT 3",
                      (mode,)).fetchall()
    for r in rv:
        print(f"복기 {r['as_of']} {r['market']}: {r['summary']}\n  {r['markdown_path']}")


def cmd_history(cfg: Dict, args) -> None:
    j = _journal(cfg)
    rows = j.db.execute("SELECT * FROM decisions WHERE symbol=? ORDER BY id DESC LIMIT ?",
                        (args.symbol, args.n)).fetchall()
    for d in reversed(rows):
        print(f"#{d['id']} {d['as_of']} [{d['mode']}/{d['source']}] {d['action']}→{d['final_action']} "
              f"종가 {d['close_price']} 진입 {d['entry_price'] or '-'} 손절 {d['stop_loss'] or '-'} 목표 {d['target1'] or '-'}")
        print(f"   근거  : {d['thesis'] or '-'}")
        for r in json.loads(d["risks"] or "[]"):
            print(f"   반론  : {r}")
        if d["invalidation"]:
            print(f"   무효화: {d['invalidation']}")
        rej = json.loads(d["reject_reasons"] or "[]")
        if rej:
            print(f"   거절  : {'; '.join(rej)}")
        if d["execution_msg"]:
            print(f"   실행  : {d['execution_msg']}")


def cmd_rules_new(cfg: Dict, args) -> None:
    name = args.name or next((i.get("name") for i in cfg["watchlist"] if i["symbol"] == args.symbol), args.symbol)
    print(rules.new_symbol_file(args.symbol, name))


def cmd_protect(cfg: Dict, args) -> None:
    expire = (date.today() + timedelta(days=args.days)).isoformat()
    pv = tossctl.preview_oco(args.symbol, args.qty, args.stop, args.target, expire)
    print(json.dumps(pv, ensure_ascii=False, indent=2))
    token = tossctl.find_key(pv, "confirm_token")
    if args.execute and token and os.environ.get("SWING_ALLOW_LIVE") == "1":
        print(json.dumps(tossctl.place_oco(args.symbol, args.qty, args.stop, args.target, expire, token),
                         ensure_ascii=False, indent=2))
    else:
        print("미리보기만 했습니다. 실제로 걸려면 SWING_ALLOW_LIVE=1 과 --execute 를 함께 주세요.")


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(prog="swingbot", description="스윙매매 자동화 (tossctl + Claude)")
    ap.add_argument("--config", default=str(ROOT / "config.json"))
    sub = ap.add_subparsers(dest="cmd", required=True)

    sp = sub.add_parser("discover")
    sp.add_argument("--market", choices=["kr", "us"], required=True)
    sp = sub.add_parser("scan")
    sp.add_argument("--symbol")
    sp.add_argument("--market", choices=["kr", "us"])
    sp = sub.add_parser("run")
    sp.add_argument("--symbol")
    sp.add_argument("--market", choices=["kr", "us"])
    sp.add_argument("--force", action="store_true", help="같은 일봉에 대한 판단이 있어도 다시")
    sp.add_argument("--execute", action="store_true", help="live 모드 실주문 허용(SWING_ALLOW_LIVE=1 도 필요)")
    sp = sub.add_parser("review")
    sp.add_argument("--market", choices=["kr", "us"], required=True)
    sp.add_argument("--date")
    sp.add_argument("--force", action="store_true")
    sp = sub.add_parser("daily")
    sp.add_argument("--market", choices=["kr", "us"], required=True)
    sp.add_argument("--force", action="store_true")
    sp.add_argument("--execute", action="store_true")
    sub.add_parser("status")
    sp = sub.add_parser("history")
    sp.add_argument("symbol")
    sp.add_argument("-n", type=int, default=10)
    sp = sub.add_parser("rules-new")
    sp.add_argument("symbol")
    sp.add_argument("--name")
    pp = sub.add_parser("protect")
    pp.add_argument("symbol")
    pp.add_argument("--qty", type=float, required=True)
    pp.add_argument("--stop", type=float, required=True)
    pp.add_argument("--target", type=float, required=True)
    pp.add_argument("--days", type=int, default=30)
    pp.add_argument("--execute", action="store_true")

    args = ap.parse_args(argv)
    cfg = load_config(Path(args.config))
    data.CACHE_DIR = universe.CACHE_DIR = ROOT / "data" / "cache"
    {"discover": cmd_discover, "scan": cmd_scan, "run": cmd_run, "review": cmd_review, "daily": cmd_daily, "status": cmd_status,
     "history": cmd_history, "rules-new": cmd_rules_new, "protect": cmd_protect}[args.cmd](cfg, args)


if __name__ == "__main__":
    main()
