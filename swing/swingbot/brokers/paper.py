"""모의 체결 브로커. 일봉 기준, 보수적 가정(같은 날 손절·익절이 모두 닿으면 손절 먼저)."""
from __future__ import annotations

from typing import Dict, List

from .base import Broker, Result

PENDING_EXPIRE_DAYS = 3  # 진입 대기 주문은 3거래일 안에 안 걸리면 취소


class PaperBroker(Broker):
    name = "paper"

    def sync(self, item: Dict, candles: List[Dict]) -> List[str]:
        events: List[str] = []
        for pos in self.j.active(self.name, item["symbol"]):
            events += self._settle_one(pos, candles)
        return events

    def _settle_one(self, pos, candles: List[Dict]) -> List[str]:
        out: List[str] = []
        status = pos["status"]
        since = pos["last_synced_as_of"] or pos["filled_as_of"] or pos["created_as_of"]
        for c in [c for c in candles if c["date"] > since]:
            self.j.update(pos["id"], last_synced_as_of=c["date"])
            pos = self.j.get(pos["id"])
            if status == "PENDING":
                stop_entry = pos["entry_type"] == "STOP_LIMIT"
                hit = c["high"] >= pos["entry_price"] if stop_entry else c["low"] <= pos["entry_price"]
                if hit:
                    price = max(c["open"], pos["entry_price"]) if stop_entry else min(c["open"], pos["entry_price"])
                    self.j.update(pos["id"], status="OPEN", fill_price=price, filled_as_of=c["date"])
                    self.j.event(pos["id"], c["date"], "FILL", price, "모의 체결", None)
                    out.append(f"{pos['symbol']} 체결 {c['date']} @ {price}")
                    status = "OPEN"
                    pos = self.j.get(pos["id"])
                    if c["low"] <= pos["stop"]:  # 체결 당일 바로 손절(돌파 실패)
                        out.append(self._close_in_journal(pos, pos["stop"], c["date"], "STOP(당일)", None))
                        return out
                    continue
                waited = sum(1 for x in candles if pos["created_as_of"] < x["date"] <= c["date"])
                if waited >= PENDING_EXPIRE_DAYS:
                    self.j.update(pos["id"], status="CANCELLED", closed_as_of=c["date"], exit_reason="미체결 만료")
                    self.j.event(pos["id"], c["date"], "CANCEL", None, f"{PENDING_EXPIRE_DAYS}거래일 미체결", None)
                    out.append(f"{pos['symbol']} 대기 주문 만료 {c['date']}")
                    return out
                continue
            held = sum(1 for x in candles if pos["filled_as_of"] < x["date"] <= c["date"])
            if c["low"] <= pos["stop"]:
                out.append(self._close_in_journal(pos, min(c["open"], pos["stop"]), c["date"], "STOP", None))
                return out
            if c["high"] >= pos["target"]:
                out.append(self._close_in_journal(pos, max(c["open"], pos["target"]), c["date"], "TARGET", None))
                return out
            one_r = pos["fill_price"] + (pos["fill_price"] - pos["initial_stop"])
            if held >= (pos["time_stop_days"] or 10) and c["close"] < one_r:
                out.append(self._close_in_journal(pos, c["close"], c["date"], "TIME_STOP", None))
                return out
        return out

    def place_entry(self, plan: Dict, decision_id: int, as_of: str) -> Result:
        pid = self.j.add_position(plan, self.name, as_of, decision_id)
        self.j.event(pid, as_of, "ENTRY_ORDER", plan["price"], f"{plan['entry_type']} {plan['qty']}주", decision_id)
        return Result(True, "모의 주문 등록(다음 일봉부터 체결 판정)", pid)

    def close_position(self, pos, price: float, reason: str, decision_id: int, as_of: str) -> Result:
        return Result(True, self._close_in_journal(pos, price, as_of, reason, decision_id), pos["id"])

    def update_stop(self, pos, new_stop: float, decision_id: int, as_of: str) -> Result:
        self.j.update(pos["id"], stop=new_stop)
        self.j.event(pos["id"], as_of, "STOP_RAISED", new_stop, f"{pos['stop']} → {new_stop}", decision_id)
        return Result(True, f"손절가 상향 {pos['stop']} → {new_stop}", pos["id"])
