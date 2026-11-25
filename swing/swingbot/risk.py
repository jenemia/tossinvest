"""리스크 게이트 — LLM 판단을 그대로 믿지 않고 코드 규칙으로 검증·수량 계산한다.

LLM은 가격(진입·손절·목표)만 제안한다. 이 파일의 규칙을 하나라도 어기면 주문하지 않는다.
"""
from __future__ import annotations

import math
from typing import Dict, List, Optional, Tuple


def kr_tick(price: float) -> float:
    """KRX 호가 단위(2023년 개편 기준, 코스피·코스닥 공통)."""
    for limit, tick in ((2000, 1), (5000, 5), (20000, 10), (50000, 50), (200000, 100), (500000, 500)):
        if price < limit:
            return tick
    return 1000


def round_tick(price: float, market: str, mode: str = "nearest") -> float:
    tick = kr_tick(price) if market == "kr" else 0.01
    f = {"down": math.floor, "up": math.ceil}.get(mode, round)
    return round(f(price / tick) * tick, 4)


def check_entry(d: Dict, ind: Dict, item: Dict, cfg: Dict, ctx: Dict) -> Tuple[bool, List[str], Optional[Dict]]:
    """BUY 결정을 검증하고 통과하면 주문 계획(plan)을 만든다.

    ctx: equity_krw, fx_usdkrw, open_positions(int), entries_today(int), holding(bool)
         cash_policy(선택, portfolio.policy), room(선택, portfolio.room) — 없으면 현금 한도 미적용
    """
    r = cfg["risk"]
    market = item["market"]
    why: List[str] = []

    if d.get("action") != "BUY":
        return False, ["BUY 아님"], None
    try:
        entry = float(d["entry"]["price"])
        stop = float(d["stop_loss"])
        target = float((d.get("targets") or [None])[0])
    except (TypeError, ValueError, KeyError, IndexError):
        return False, ["entry/stop_loss/targets 값이 비어 있거나 숫자가 아님"], None

    entry = round_tick(entry, market, "nearest")
    stop = round_tick(stop, market, "down")
    if stop >= entry:
        why.append(f"손절가({stop})가 진입가({entry}) 이상")
    stop_pct = (entry - stop) / entry * 100
    if stop_pct > r["max_stop_pct"]:
        why.append(f"손절폭 {stop_pct:.1f}% > 한도 {r['max_stop_pct']}%")
    rr = (target - entry) / (entry - stop) if entry > stop else 0
    if rr < r["min_rr"]:
        why.append(f"R:R {rr:.2f} < {r['min_rr']}")
    if float(d.get("confidence") or 0) < r["min_confidence"]:
        why.append(f"confidence {d.get('confidence')} < {r['min_confidence']}")
    if int(d.get("trend_template_score") or 0) < r["min_trend_score"]:
        why.append(f"추세 점수 {d.get('trend_template_score')} < {r['min_trend_score']}")
    close = ind["close"]
    if abs(entry / close - 1) * 100 > r["max_entry_gap_pct"]:
        why.append(f"진입가가 현재가에서 {abs(entry / close - 1) * 100:.1f}% 떨어짐(한도 {r['max_entry_gap_pct']}%)")
    if ctx["holding"]:
        why.append("이미 보유 중(추가매수는 v1에서 막음)")
    if ctx["open_positions"] >= r["max_open_positions"]:
        why.append(f"보유·대기 종목 {ctx['open_positions']}개 = 한도")
    pol = ctx.get("cash_policy") or {}
    max_entries = min(r["max_new_entries_per_day"], pol.get("max_new_entries_per_day", 10 ** 9))
    if ctx["entries_today"] >= max_entries:
        why.append(f"오늘 신규 진입 {ctx['entries_today']}건 = 한도({pol.get('applied', '기본')} {max_entries}건)")
    if pol.get("halt_new_entries"):
        why.append("연속 손실로 신규 진입 중단 상태(현금 정책)")
    snap = ctx.get("snapshot")
    if pol and snap and snap["at_risk_positions"] >= pol["max_at_risk_positions"]:
        why.append(f"위험이 남은 포지션 {snap['at_risk_positions']}개 = {pol['applied']} 한도 "
                   f"{pol['max_at_risk_positions']}개 (기존 포지션 손절가를 원가 이상으로 올린 뒤 추가 진입)")

    # 수량 = 네 상한 중 최소: ①1회 위험(1R × 국면 배수) ②종목 최대 비중 ③현금 여유(최소 현금 비중) ④열린 위험 여유
    fx = ctx["fx_usdkrw"] if market == "us" else 1.0
    equity_local = ctx["equity_krw"] / fx
    risk_budget = equity_local * r["risk_per_trade_pct"] / 100 * pol.get("risk_mult", 1.0)
    per_share_risk = entry - stop
    caps = {"1회위험": math.floor(risk_budget / per_share_risk) if per_share_risk > 0 else 0,
            "종목비중": math.floor(equity_local * r["max_position_pct"] / 100 / entry)}
    room = ctx.get("room")
    if room is not None:
        caps["현금여유"] = math.floor(room["exposure_room_krw"] / fx / entry)
        caps["위험여유"] = math.floor(room["heat_room_krw"] / fx / per_share_risk) if per_share_risk > 0 else 0
    binding = min(caps, key=caps.get)
    qty = max(0, caps[binding])
    if qty < 1:
        why.append(f"계산된 수량 0주 — '{binding}' 한도에 걸림 " + ", ".join(f"{k} {v}주" for k, v in caps.items()))
    min_pos = pol.get("min_position_pct")
    if qty >= 1 and min_pos and binding in ("현금여유", "위험여유") and qty * entry < equity_local * min_pos / 100:
        why.append(f"현금·위험 한도 때문에 포지션이 계좌의 {qty * entry / equity_local * 100:.1f}%로 너무 작음"
                   f"(최소 {min_pos}%) → 진입 안 함")

    if why:
        return False, why, None
    plan = {
        "symbol": item["symbol"], "market": market, "side": "buy",
        "entry_type": d["entry"].get("type", "LIMIT"),
        "price": entry, "stop": stop, "target": round_tick(target, market, "down"),
        "qty": qty, "risk_local": round(qty * per_share_risk, 2),
        "position_value_local": round(qty * entry, 2), "rr": round(rr, 2),
        "time_stop_days": int(d.get("time_stop_days") or cfg["risk"]["default_time_stop_days"]),
        "sizing": {"caps": caps, "binding": binding, "risk_mult": pol.get("risk_mult", 1.0),
                   "regime": pol.get("applied", "")},
        "currency": "USD" if market == "us" else "KRW",
    }
    return True, [], plan
