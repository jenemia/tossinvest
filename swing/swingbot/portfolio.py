"""현금 비중·포트폴리오 위험 정책. 근거와 수치는 docs/cash_policy.md.

  노출(exposure)  : 보유·대기 포지션 금액 합 / 계좌 평가금. 현금 비중 = 100% − 노출
  열린 위험(heat) : 모든 포지션이 지금 손절가에서 동시에 손절될 때 잃는 금액 / 계좌 평가금
                     (손절가가 진입가 이상으로 올라간 포지션은 0)

국면(regime)별로 최소 현금 비중·최대 heat·1회 위험 배수·하루 신규 진입 수가 정해진다.
최근 손실이 누적되면 한 단계 더 보수적인 국면 한도를 쓰고, 연속 손실이면 신규 진입을 멈춘다.
금액은 포지션 원가(체결가, 대기 주문은 주문가) 기준이며 미국 종목은 환율로 원화 환산한다.
"""
from __future__ import annotations

from typing import Dict, List

from . import regime as rg
from .journal import Journal


def snapshot(j: Journal, mode: str, equity_krw: float, fx_usdkrw: float) -> Dict:
    pos = j.active(mode)
    exp = heat = 0.0
    at_risk = 0
    by_market = {"kr": 0.0, "us": 0.0}
    for p in pos:
        k = fx_usdkrw if p["market"] == "us" else 1.0
        price = p["fill_price"] or p["entry_price"]
        value = p["qty"] * price * k
        exp += value
        by_market[p["market"]] = by_market.get(p["market"], 0.0) + value
        heat += max(0.0, price - p["stop"]) * p["qty"] * k
        at_risk += int(p["stop"] < price)  # 손절가가 아직 원가 아래 = 위험이 남은 포지션
    return {
        "equity_krw": equity_krw, "positions": len(pos),
        "exposure_krw": exp, "exposure_pct": exp / equity_krw * 100,
        "cash_pct": 100 - exp / equity_krw * 100,
        "heat_krw": heat, "heat_pct": heat / equity_krw * 100, "at_risk_positions": at_risk,
        "by_market_pct": {m: v / equity_krw * 100 for m, v in by_market.items()},
    }


def streak(j: Journal, mode: str, window: int, reset_on: str = "") -> Dict:
    """최근 청산 성과. reset_on(YYYY-MM-DD) 이전 청산은 세지 않는다(복기 후 수동 해제용)."""
    rows = j.db.execute("SELECT r_multiple FROM positions WHERE mode=? AND status='CLOSED' AND closed_as_of>? "
                        "ORDER BY closed_as_of DESC, id DESC LIMIT ?", (mode, reset_on or "", window)).fetchall()
    rs: List[float] = [r[0] or 0.0 for r in rows]
    losses = 0
    for r in rs:  # 최근부터 연속 손실 수
        if r < 0:
            losses += 1
        else:
            break
    return {"n": len(rs), "sum_r": round(sum(rs), 2), "consecutive_losses": losses}


def policy(cfg: Dict, market_regime: str, st: Dict) -> Dict:
    """적용할 한도. 손실 누적이면 한 단계 보수적으로, 연속 손실이면 신규 진입 중단."""
    cc = cfg["cash"]
    applied, notes = market_regime, []
    ls = cc["losing_streak"]
    if st["n"] >= ls["min_trades"] and st["sum_r"] <= ls["sum_r_le"]:
        applied = rg.more_conservative(applied)
        notes.append(f"최근 {st['n']}건 합계 {st['sum_r']:+.1f}R ≤ {ls['sum_r_le']}R → 한 단계 보수적({applied})")
    halt = st["consecutive_losses"] >= ls["halt_consecutive_losses"]
    if halt:
        notes.append(f"{st['consecutive_losses']}연속 손실 → 신규 진입 중단(다음 수익 청산, 또는 복기 후 "
                     "config cash.losing_streak.reset_on 에 오늘 날짜를 넣어 해제)")
    p = dict(cc["regimes"][applied])
    p.update(regime=market_regime, applied=applied, halt_new_entries=halt, notes=notes)
    return p


def room(snap: Dict, pol: Dict) -> Dict:
    """신규 진입에 쓸 수 있는 여유(원화)."""
    eq = snap["equity_krw"]
    return {
        "exposure_room_krw": max(0.0, eq * (100 - pol["min_cash_pct"]) / 100 - snap["exposure_krw"]),
        "heat_room_krw": max(0.0, eq * pol["max_heat_pct"] / 100 - snap["heat_krw"]),
    }


def describe(snap: Dict, pol: Dict) -> str:
    r = room(snap, pol)
    lines = [
        f"- 시장 국면: {pol['regime']} (적용 한도: {pol['applied']})",
        f"- 현금 비중: {snap['cash_pct']:.1f}% (최소 {pol['min_cash_pct']}%) · 노출 {snap['exposure_pct']:.1f}% "
        f"(국내 {snap['by_market_pct'].get('kr', 0):.1f}%, 미국 {snap['by_market_pct'].get('us', 0):.1f}%) · 포지션 {snap['positions']}개",
        f"- 열린 위험(heat): {snap['heat_pct']:.2f}% (한도 {pol['max_heat_pct']}%) · 위험이 남은 포지션 "
        f"{snap['at_risk_positions']}개 (한도 {pol['max_at_risk_positions']}개, 손절가를 원가 이상으로 올린 포지션은 제외)",
        f"- 신규 진입 여유: 금액 {r['exposure_room_krw']:,.0f}원, 위험 {r['heat_room_krw']:,.0f}원 · "
        f"1회 위험 배수 ×{pol['risk_mult']} · 하루 신규 진입 최대 {pol['max_new_entries_per_day']}건",
    ]
    if pol["halt_new_entries"]:
        lines.append("- ⛔ 신규 진입 중단 상태")
    lines += [f"- 주의: {n}" for n in pol["notes"]]
    return "\n".join(lines)
