"""가치투자(불곰식) 백테스트: 매월 첫 거래일 장 마감 후 1단계 필터 → 다음 날 시가 분할매수 → 수익률 기준 매도.

LLM 은 쓰지 않는다(2·3단계 조사를 과거 시점으로 재현할 수 없다). 1단계 숫자 규칙만 검증한다.
  - 후보  : 매월 첫 거래일, 그날 '알 수 있었던' 연간 실적으로 부채비율·영업이익 성장·FD PER 판정(value.evaluate 그대로)
  - 진입  : 신호 다음 거래일 시가, 종목당 목표 = 평가금 ÷ max_positions, 이를 tranches 회로 나눠 1회차만
  - 추가  : tranche_gap_days 가 지났고 여전히 1단계 통과일 때만 다음 회차(가격이 내렸다는 이유로 더 사지 않음)
  - 매도  : 수익률 ≥ target_return_pct > FD PER ≥ fair_per(비싸짐) > 근거 훼손(새 연간 실적이 조건 탈락) > max_hold_days
            신호는 종가, 체결은 다음 날 시가. 손절 없음.

실적을 '언제 알았다고 볼지' (eps_mode)
  - trailing  : 직전 확정 연도 순이익을 예상 순이익으로 쓴다(전망 없음 = 보수적). 성장 = 직전 연도 vs 그 전 연도 영업이익
  - foresight : 다음 연도 '실제' 순이익(마지막 해는 컨센서스)을 예상치로 쓴다 = 전망을 완벽히 맞힌 경우의 상한
  12월 결산 실적은 다음 해 4월 1일부터 안다고 본다(사업보고서 제출 기한 3월 말).

한계(결과 해석 시 반드시 감안)
  - 재무는 네이버에서 '오늘' 받은 최근 3개 연도 + 컨센서스 1개 연도뿐이라 기간이 짧다(trailing 2025-04~, foresight 2024-04~).
  - 유니버스가 오늘 기준 시총 상위 → 생존·선행 편향. 주식 수는 현재 값으로 고정(과거 증자·자사주 소각 미반영).
  - 과거 시점의 희석 공시·컨센서스 변화는 재현하지 않는다. 절대 수익률보다 설정 간 상대 비교에 의미가 있다.
"""
from __future__ import annotations

import json
import math
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path
from typing import Dict, List, Optional

from . import fundamentals as fd
from . import market
from .strategy import _actuals, _ni, evaluate, price_features, sell_check, vcfg

COST_RT = 0.0035  # 국내 왕복 비용(수수료+거래세+슬리피지 가정), 매도 때 한 번에 차감


def available_from(period: str) -> str:
    """결산 기간(YYYYMM) 실적을 알 수 있게 되는 날. 결산 월말 + 92일(12월 결산 → 다음 해 4월 1일 전후)."""
    y, m = int(period[:4]), int(period[4:6])
    end = date(y + (m == 12), m % 12 + 1, 1) - timedelta(days=1)
    return (end + timedelta(days=92)).isoformat()


def view_at(ann: List[Dict], d: str, mode: str) -> Optional[Dict]:
    """d 시점에 알 수 있었던 1단계 입력(value.expected_earnings 와 같은 키)."""
    act = _actuals(ann)
    known = [r for r in act if available_from(r["period"]) <= d]
    if not known:
        return None
    a = known[-1]
    base = {"debt_ratio": a.get("debt_ratio"), "roe": a.get("roe"), "base_period": a["period"]}
    if mode == "trailing":
        if len(known) < 2:
            return None
        p = known[-2]
        return {**base, "exp_ni": _ni(a), "ni_op": a.get("op"), "ni_source": f"{a['period'][:4]} 확정 실적",
                "exp_op": a.get("op"), "growth_base": p.get("op"),
                "growth_source": f"{a['period'][:4]} vs {p['period'][:4]}",
                "op_growth_pct": _growth(a.get("op"), p.get("op"))}
    later = [r for r in ann if r["period"] > a["period"]]
    if not later:
        return None
    n = later[0]
    ni = _ni(n) if _ni(n) is not None else n.get("ni")
    return {**base, "exp_ni": ni, "ni_op": n.get("op"), "ni_source": f"{n['period'][:4]} {'컨센서스' if n['consensus'] else '실제(선견)'}",
            "exp_op": n.get("op"), "growth_base": a.get("op"), "growth_source": f"{n['period'][:4]} vs {a['period'][:4]}",
            "op_growth_pct": _growth(n.get("op"), a.get("op"))}


def _growth(e, b) -> Optional[float]:
    return round((e / b - 1) * 100, 1) if e is not None and b and b > 0 else None


def load_all(items: List[Dict], cache_dir: Path, workers: int = 6, log=print) -> Dict[str, Dict]:
    """종목별 {item, ann, shares, c(5년 일봉)}. 일봉은 하루 단위 캐시."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    stamp = date.today().isoformat()

    def one(it: Dict):
        sym = it["symbol"]
        try:
            ann, q = fd.annual(sym), fd.quote(sym)
        except Exception:  # noqa: BLE001
            return sym, None
        if not q.get("shares") or not _actuals(ann):
            return sym, None
        f = cache_dir / f"kr5y-{sym}-{stamp}.json"
        c = json.loads(f.read_text()) if f.exists() else None
        if c is None:
            for ysym in [it["yahoo"]] if it.get("yahoo") else market.yahoo_symbols(sym):
                try:
                    c = market.from_yahoo(ysym, rng="5y")
                    if c:
                        f.write_text(json.dumps(c))
                        break
                except Exception:  # noqa: BLE001
                    time.sleep(0.3)
        if not c or len(c) < 260:
            return sym, None
        return sym, {"item": it, "ann": ann, "shares": q["shares"], "c": c,
                     "idx": {x["date"]: i for i, x in enumerate(c)}}

    with ThreadPoolExecutor(max_workers=workers) as ex:
        res = list(ex.map(one, items))
    out = {s: r for s, r in res if r}
    log(f"[가치 백테스트] 사용 가능 {len(out)}/{len(items)}개")
    return out


def check(s: Dict, d: str, mode: str, vc: Dict) -> Optional[Dict]:
    """d 종가 기준 1단계 판정(가격 특징 포함). 데이터가 없으면 None."""
    n = s["idx"].get(d)
    if n is None or n < 200:
        return None
    v = view_at(s["ann"], d, mode)
    if not v:
        return None
    close = s["c"][n]["close"]
    r = evaluate(v, close * s["shares"] / 1e8, vc, False, price_features(s["c"][:n + 1]))
    r["view"] = v
    return r


def simulate(cfg: Dict, mode: str = "trailing", start: Optional[str] = None, end: Optional[str] = None,
             overrides: Optional[Dict] = None, limit: Optional[int] = None, series: Optional[Dict] = None,
             index: Optional[List[Dict]] = None, log=print) -> Dict:
    vc = {**vcfg(cfg), **(overrides or {})}
    if series is None:
        items = market.universe(vc["universe"])[:limit] if limit else market.universe(vc["universe"])
        log(f"[가치 백테스트] 유니버스 {len(items)}개 — 재무·5년 일봉 수집…")
        series = load_all(items, Path(market.CACHE_DIR or ".") / "bt", vc["workers"], log)
    ix = index if index is not None else market.from_yahoo(cfg["index"], rng="5y")
    ix_close = {x["date"]: x["close"] for x in ix}
    default_start = "2025-04-01" if mode == "trailing" else "2024-04-01"
    days = [x["date"] for x in ix if x["date"] >= (start or default_start) and (not end or x["date"] <= end)]
    if len(days) < 2:
        raise SystemExit("기간이 너무 짧다")
    log(f"[가치 백테스트] {mode} · {days[0]} ~ {days[-1]} ({len(days)}거래일)")

    equity0 = float(cfg["account_equity_krw"])
    cash, positions, closed, curve, screens = equity0, {}, [], [], []
    pending_buy, pending_sell = [], []

    def close_on(sym: str, d: str) -> Optional[float]:
        s = series[sym]
        i = s["idx"].get(d)
        return s["c"][i]["close"] if i is not None else None

    def equity_on(d: str) -> float:
        return cash + sum((close_on(p["symbol"], d) or p["last"]) * p["qty"] for p in positions.values())

    for di, d in enumerate(days):
        # 1) 어제 신호 체결(오늘 시가): 매도 먼저, 그다음 매수
        for sym, reason, why in pending_sell:
            p, s = positions.get(sym), series[sym]
            i = s["idx"].get(d)
            if not p or i is None:
                continue
            px = s["c"][i]["open"]
            cost = p["cost"] * COST_RT
            pnl = px * p["qty"] - p["cost"] - cost
            cash += px * p["qty"] - cost
            closed.append({"symbol": sym, "name": p["name"], "first": p["first"], "exit": d, "reason": reason, "why": why,
                           "tranches": p["tranches"], "avg_cost": round(p["cost"] / p["qty"], 2), "exit_px": px,
                           "pnl": round(pnl), "ret_pct": round(pnl / p["cost"] * 100, 2),
                           "held_days": (date.fromisoformat(d) - date.fromisoformat(p["first"])).days})
            del positions[sym]
        eq_prev = curve[-1][1] if curve else equity0
        for o in pending_buy:
            s = series[o["symbol"]]
            i = s["idx"].get(d)
            if i is None:
                continue
            px = s["c"][i]["open"]
            amount = min(eq_prev / vc["max_positions"] / vc["tranches"], cash)
            qty = math.floor(amount / px)
            if qty < 1:
                continue
            cash -= px * qty
            p = positions.setdefault(o["symbol"], {"symbol": o["symbol"], "name": o["name"], "first": d, "qty": 0,
                                                   "cost": 0.0, "tranches": 0, "last_buy": d, "last": px})
            p["qty"] += qty
            p["cost"] += px * qty
            p["tranches"] += 1
            p["last_buy"] = d
        pending_buy, pending_sell = [], []

        # 2) 평가
        for p in positions.values():
            p["last"] = close_on(p["symbol"], d) or p["last"]
        curve.append((d, equity_on(d)))
        if di == len(days) - 1:
            break

        # 3) 장 마감 후 판정: 보유 종목 매도·추가 회차
        for sym, p in positions.items():
            r = check(series[sym], d, mode, vc)
            m = r["metrics"] if r else {}
            broken = bool(r) and any(f.startswith(("부채비율", "영업이익")) for f in r["fails"])
            held = (date.fromisoformat(d) - date.fromisoformat(p["first"])).days
            code, why = sell_check(p["cost"] / p["qty"], p["last"], m.get("fd_per"), held, vc, broken)
            if code:
                pending_sell.append((sym, code, why))
            elif (r and r["passed"] and p["tranches"] < vc["tranches"]
                  and (date.fromisoformat(d) - date.fromisoformat(p["last_buy"])).days >= vc["tranche_gap_days"]):
                pending_buy.append({"symbol": sym, "name": p["name"]})

        # 4) 매월 첫 거래일(과 시작일) 신규 후보
        if di == 0 or d[:7] != days[di - 1][:7]:
            res = []
            for sym, s in series.items():
                r = check(s, d, mode, vc)
                if r and r["passed"]:
                    res.append((r["score"], sym))
            res.sort(reverse=True)
            screens.append({"date": d, "passed": len(res), "top": [s for _, s in res[:5]]})
            slots = vc["max_positions"] - len(positions)
            for _, sym in res:
                if slots <= 0:
                    break
                if sym in positions:
                    continue
                pending_buy.append({"symbol": sym, "name": series[sym]["item"].get("name", sym)})
                slots -= 1
        if di % 60 == 0:
            log(f"  {d} 보유 {len(positions)} · 청산 {len(closed)} · 평가 {curve[-1][1]:,.0f}")

    last = days[-1]
    open_pos = [{"symbol": p["symbol"], "name": p["name"], "first": p["first"], "tranches": p["tranches"],
                 "avg_cost": round(p["cost"] / p["qty"], 2), "last": p["last"],
                 "ret_pct": round((p["last"] * p["qty"] / p["cost"] - 1) * 100, 2)} for p in positions.values()]
    return {"mode": mode, "start": days[0], "end": last, "equity0": equity0, "curve": curve, "closed": closed,
            "open": open_pos, "screens": screens,
            "index_ret_pct": round((ix_close[last] / ix_close[days[0]] - 1) * 100, 2),
            "params": {k: vc[k] for k in ("max_debt_ratio", "min_op_growth_pct", "max_fd_per", "fair_per", "max_positions",
                                          "tranches", "tranche_gap_days", "target_return_pct", "max_hold_days",
                                          "max_ret_3m_pct", "max_ext_sma200_pct")}}


def summarize(res: Dict) -> Dict:
    cl, eqs = res["closed"], [e for _, e in res["curve"]]
    peak, mdd = eqs[0], 0.0
    for e in eqs:
        peak = max(peak, e)
        mdd = min(mdd, e / peak - 1)
    years = max((date.fromisoformat(res["end"]) - date.fromisoformat(res["start"])).days / 365.25, 1 / 365)
    total = eqs[-1] / res["equity0"]
    by_reason: Dict[str, int] = {}
    for t in cl:
        by_reason[t["reason"]] = by_reason.get(t["reason"], 0) + 1
    wins = [t for t in cl if t["pnl"] > 0]
    return {"ret_pct": round((total - 1) * 100, 2), "cagr_pct": round((total ** (1 / years) - 1) * 100, 2),
            "index_ret_pct": res["index_ret_pct"], "mdd_pct": round(mdd * 100, 2),
            "trades": len(cl), "open": len(res["open"]),
            "win_rate": round(len(wins) / len(cl) * 100, 1) if cl else 0,
            "avg_ret_pct": round(sum(t["ret_pct"] for t in cl) / len(cl), 2) if cl else 0,
            "avg_hold_days": round(sum(t["held_days"] for t in cl) / len(cl)) if cl else 0,
            "open_avg_ret_pct": round(sum(p["ret_pct"] for p in res["open"]) / len(res["open"]), 2) if res["open"] else 0,
            "avg_passed_per_screen": round(sum(s["passed"] for s in res["screens"]) / max(1, len(res["screens"])), 1),
            "by_reason": by_reason}
