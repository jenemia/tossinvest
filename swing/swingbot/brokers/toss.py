"""토스증권 브로커(tossctl).

live=False(preview): 모든 주문을 tossctl preview 까지만 보내 검증하고, 포지션은 만들지 않는다.
live=True : 실주문. tossctl 자체 게이트(config.json 거래 허용 + preview confirm 토큰)도 그대로 통과해야 한다.

실계좌 흐름:
  place_entry  → 지정가(LIMIT) 또는 돌파 조건주문(STOP_LIMIT) 접수, 일지에 PENDING
  sync         → 보유 수량이 생기면 OPEN + 손절/익절 OCO 조건주문 자동 설정
                 보유 수량이 사라지면 CLOSED(OCO 발동 추정, 체결 내역에서 청산가 확인)
  update_stop  → OCO 정정
  close_position → OCO 취소 후 지정가 매도

주의: 실계좌 경로는 토스 공식 Open API 키·로그인 후 소액으로 반드시 직접 검증할 것(응답 필드는 방어적으로 파싱함).
"""
from __future__ import annotations

import uuid
from datetime import date, timedelta
from typing import Dict, List, Optional

from .. import risk, tossctl
from .base import Broker, Result

ENTRY_EXPIRE_DAYS = 5   # 돌파 대기 조건주문 유효기간(달력일)
OCO_EXPIRE_DAYS = 60    # 손절/익절 OCO 유효기간(달력일)


class TossBroker(Broker):
    def __init__(self, journal, cfg, live: bool):
        super().__init__(journal, cfg)
        self.live = live
        self.name = "live" if live else "preview"
        self.tracks_positions = live
        self._positions_cache: Optional[Dict[str, Dict]] = None

    def begin_run(self) -> None:
        self._positions_cache = None  # 실행마다 보유 현황을 새로 읽는다

    # ---------------------------------------------------------------- sync
    def sync(self, item: Dict, candles: List[Dict]) -> List[str]:
        if not self.live:
            return []
        active = self.j.active(self.name, item["symbol"])
        if not active:
            return []
        try:
            held = self._held().get(item["symbol"])
        except tossctl.TossError as e:
            return [f"{item['symbol']} 보유 조회 실패: {e}"]
        as_of = candles[-1]["date"]
        held_qty = float(held.get("quantity", 0)) if held else 0.0
        out: List[str] = []
        for pos in active:
            if pos["status"] == "PENDING":
                if held_qty >= pos["qty"]:
                    fill = float(held.get("average_price") or held.get("average_price_usd") or pos["entry_price"])
                    self.j.update(pos["id"], status="OPEN", fill_price=fill, filled_as_of=as_of)
                    self.j.event(pos["id"], as_of, "FILL", fill, "토스 보유 확인", None)
                    out.append(f"{pos['symbol']} 체결 확인 @ {fill}")
                    out.append(self._protect(self.j.get(pos["id"])))
                elif self._entry_expired(pos, as_of):
                    self.j.update(pos["id"], status="CANCELLED", closed_as_of=as_of, exit_reason="미체결 만료")
                    self.j.event(pos["id"], as_of, "CANCEL", None, "진입 주문 만료(DAY/조건주문 기한)", None)
                    out.append(f"{pos['symbol']} 진입 주문 만료 처리")
            elif pos["status"] == "OPEN" and held_qty <= 0:
                price = self._last_sell_price(pos["symbol"]) or candles[-1]["close"]
                reason = "BROKER_EXIT(손절·익절 OCO 발동 추정)"
                out.append(self._close_in_journal(pos, price, as_of, reason, None))
        return out

    # --------------------------------------------------------------- entry
    def place_entry(self, plan: Dict, decision_id: int, as_of: str) -> Result:
        cid = f"swing-{uuid.uuid4().hex[:20]}"
        try:
            if plan["entry_type"] == "STOP_LIMIT":
                limit = risk.round_tick(plan["price"] * 1.005, plan["market"], "up")  # 돌파 시 0.5% 슬리피지 허용
                expire = (date.today() + timedelta(days=ENTRY_EXPIRE_DAYS)).isoformat()
                pv = tossctl.preview_stop_buy(plan["symbol"], plan["qty"], plan["price"], limit, expire)
                req = {"kind": "stop_buy", **plan, "limit": limit, "expire": expire}
            else:
                order = self._order(plan, "buy", plan["price"], cid)
                pv = tossctl.preview_order(order)
                req = {"kind": "limit_buy", **order}
        except tossctl.TossError as e:
            return Result(False, f"preview 실패: {e}")
        self.j.log_broker("preview_entry", req, pv)
        token = tossctl.find_key(pv, "confirm_token")
        if not self.live:
            return Result(True, f"preview OK (confirm_token {'있음' if token else '없음'}) — 주문 미발송")
        if not token:
            return Result(False, "confirm_token 없음 → 주문 중단")
        try:
            if plan["entry_type"] == "STOP_LIMIT":
                resp = tossctl.place_stop_buy(plan["symbol"], plan["qty"], plan["price"], req["limit"], req["expire"], token)
                ref = str(tossctl.find_key(resp, "conditionalOrderId") or "")
            else:
                resp = tossctl.place_order(order, token)
                ref = cid
        except tossctl.TossError as e:
            return Result(False, f"주문 실패: {e}")
        self.j.log_broker("place_entry", req, resp)
        pid = self.j.add_position(plan, self.name, as_of, decision_id, broker_ref=ref)
        self.j.event(pid, as_of, "ENTRY_ORDER", plan["price"], f"실주문 {plan['entry_type']} {plan['qty']}주 ref={ref}", decision_id)
        return Result(True, "실주문 접수", pid)

    # ---------------------------------------------------------------- exit
    def close_position(self, pos, price: float, reason: str, decision_id: int, as_of: str) -> Result:
        px = risk.round_tick(price, pos["market"], "down")
        order = self._order(dict(pos), "sell", px, f"swing-{uuid.uuid4().hex[:20]}")
        try:
            pv = tossctl.preview_order(order)
        except tossctl.TossError as e:
            return Result(False, f"매도 preview 실패: {e}")
        self.j.log_broker("preview_exit", order, pv)
        if not self.live:
            return Result(True, f"매도 preview OK @ {px} — 주문 미발송")
        if pos["protect_ref"]:
            msg = self._cancel_protect(pos)
            if msg:
                return Result(False, msg)
        token = tossctl.find_key(pv, "confirm_token")
        if not token:
            return Result(False, "매도 confirm_token 없음 → 중단(OCO는 이미 취소됐을 수 있음, 직접 확인)")
        try:
            resp = tossctl.place_order(order, token)
        except tossctl.TossError as e:
            return Result(False, f"매도 실패: {e}")
        self.j.log_broker("place_exit", order, resp)
        self.j.event(pos["id"], as_of, "EXIT_ORDER", px, reason, decision_id)
        # 실제 청산 기록은 다음 sync 에서 보유 수량 0 확인 후 남긴다.
        return Result(True, f"지정가 매도 접수 @ {px} (체결은 다음 실행에서 확인)", pos["id"])

    def update_stop(self, pos, new_stop: float, decision_id: int, as_of: str) -> Result:
        if not self.live:
            return Result(True, f"[preview] 손절가 {pos['stop']} → {new_stop} (OCO 정정 미발송)")
        if pos["protect_ref"]:
            expire = (date.today() + timedelta(days=OCO_EXPIRE_DAYS)).isoformat()
            try:
                pv = tossctl.modify_oco(pos["protect_ref"], pos["qty"], new_stop, pos["target"], expire)
                token = tossctl.find_key(pv, "confirm_token")
                resp = tossctl.modify_oco(pos["protect_ref"], pos["qty"], new_stop, pos["target"], expire, token or "")
                self.j.log_broker("modify_oco", {"id": pos["protect_ref"], "stop": new_stop}, resp)
            except tossctl.TossError as e:
                return Result(False, f"OCO 정정 실패(손절가 유지): {e}")
        self.j.update(pos["id"], stop=new_stop)
        self.j.event(pos["id"], as_of, "STOP_RAISED", new_stop, f"{pos['stop']} → {new_stop}", decision_id)
        return Result(True, f"손절가 상향 {pos['stop']} → {new_stop}", pos["id"])

    # ------------------------------------------------------------- helpers
    def _protect(self, pos) -> str:
        expire = (date.today() + timedelta(days=OCO_EXPIRE_DAYS)).isoformat()
        try:
            pv = tossctl.preview_oco(pos["symbol"], pos["qty"], pos["stop"], pos["target"], expire)
            token = tossctl.find_key(pv, "confirm_token")
            if not token:
                return f"{pos['symbol']} ⚠ OCO confirm_token 없음 — 손절 주문을 직접 거세요"
            resp = tossctl.place_oco(pos["symbol"], pos["qty"], pos["stop"], pos["target"], expire, token)
        except tossctl.TossError as e:
            return f"{pos['symbol']} ⚠ OCO 설정 실패: {e} — 손절 주문을 직접 거세요"
        ref = str(tossctl.find_key(resp, "conditionalOrderId") or "")
        self.j.log_broker("place_oco", {"symbol": pos["symbol"], "stop": pos["stop"], "target": pos["target"]}, resp)
        self.j.update(pos["id"], protect_ref=ref)
        return f"{pos['symbol']} 손절 {pos['stop']} / 익절 {pos['target']} OCO 설정 ({ref})"

    def _cancel_protect(self, pos) -> str:
        try:
            pv = tossctl.cancel_conditional(pos["protect_ref"])
            resp = tossctl.cancel_conditional(pos["protect_ref"], tossctl.find_key(pv, "confirm_token") or "")
            self.j.log_broker("cancel_oco", {"id": pos["protect_ref"]}, resp)
            return ""
        except tossctl.TossError as e:
            return f"OCO 취소 실패 → 매도 중단: {e}"

    def _held(self) -> Dict[str, Dict]:
        if self._positions_cache is None:
            self._positions_cache = {str(p.get("symbol")): p for p in tossctl.positions()}
        return self._positions_cache

    def _last_sell_price(self, symbol: str) -> Optional[float]:
        try:
            sells = [o for o in tossctl.completed_orders()
                     if str(o.get("symbol")) == symbol and str(o.get("side", "")).lower().startswith("s")]
        except tossctl.TossError:
            return None
        sells.sort(key=lambda o: str(o.get("submitted_at") or o.get("order_date") or ""))
        p = sells[-1].get("average_execution_price") if sells else None
        return float(p) if p else None

    def _entry_expired(self, pos, as_of: str) -> bool:
        if pos["entry_type"] == "STOP_LIMIT":
            return (date.fromisoformat(as_of) - date.fromisoformat(pos["created_as_of"])).days > ENTRY_EXPIRE_DAYS
        return as_of > pos["created_as_of"]  # DAY 지정가는 접수일 장 마감에 소멸

    @staticmethod
    def _order(p: Dict, side: str, price: float, cid: str) -> Dict:
        return {"symbol": p["symbol"], "market": p["market"], "side": side, "type": "limit",
                "qty": p["qty"], "price": price, "client_order_id": cid}
