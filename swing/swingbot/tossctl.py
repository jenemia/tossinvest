"""tossctl CLI 래퍼. 토스증권과의 모든 통신은 이 파일을 거친다.

- 조회: ops_call / run_json
- 주문: preview_order → (live 모드에서만) place_order(confirm_token 필수)
- 보호 주문: preview_oco → place_oco
tossctl 자체에도 config.json 거래 게이트 + preview/confirm 토큰 게이트가 있다(이중 안전장치).
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
from typing import Any, Dict, List, Optional

TOSSCTL = os.environ.get("TOSSCTL") or shutil.which("tossctl") or "/opt/homebrew/bin/tossctl"


class TossError(RuntimeError):
    pass


def run_json(args: List[str], timeout: int = 60) -> Any:
    cmd = [TOSSCTL, *args, "--output", "json"]
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    if p.returncode != 0:
        raise TossError((p.stderr or p.stdout).strip()[:500])
    try:
        return json.loads(p.stdout)
    except json.JSONDecodeError as e:
        raise TossError(f"JSON 파싱 실패: {p.stdout[:200]}") from e


def ops_call(op: str, params: Dict[str, Any]) -> Any:
    return run_json(["ops", "call", op, "--params", json.dumps(params, ensure_ascii=False)])


def find_key(obj: Any, key: str) -> Optional[Any]:
    """중첩 JSON에서 key를 찾는다(응답 구조가 바뀌어도 confirm_token을 찾기 위해)."""
    if isinstance(obj, dict):
        if key in obj:
            return obj[key]
        for v in obj.values():
            r = find_key(v, key)
            if r is not None:
                return r
    elif isinstance(obj, list):
        for v in obj:
            r = find_key(v, key)
            if r is not None:
                return r
    return None


def _order_args(o: Dict[str, Any]) -> List[str]:
    args = ["--symbol", o["symbol"], "--market", o["market"], "--side", o["side"],
            "--type", o.get("type", "limit"), "--qty", _num(o["qty"])]
    if o.get("price") is not None:
        args += ["--price", _num(o["price"])]
    if o.get("client_order_id"):
        args += ["--client-order-id", o["client_order_id"]]
    return args


def preview_order(o: Dict[str, Any]) -> Dict[str, Any]:
    return run_json(["order", "preview", *_order_args(o)])


def place_order(o: Dict[str, Any], confirm_token: str) -> Dict[str, Any]:
    return run_json(["order", "place", *_order_args(o), "--execute", "--confirm", confirm_token])


def _oco_args(symbol: str, qty: float, stop: float, target: float, expire: str) -> List[str]:
    # 1번 다리: 손절(가격이 stop 이하로 내려오면 시장가 매도) / 2번 다리: 익절(target 도달 시 매도)
    return ["--symbol", symbol, "--type", "OCO", "--qty", _num(qty), "--expire", expire,
            "--order-type", "MARKET",
            "--first-side", "SELL", "--first-trigger", _num(stop),
            "--second-side", "SELL", "--second-trigger", _num(target)]


def preview_oco(symbol: str, qty: float, stop: float, target: float, expire: str) -> Dict[str, Any]:
    return run_json(["order", "conditional", "place", *_oco_args(symbol, qty, stop, target, expire)])


def place_oco(symbol: str, qty: float, stop: float, target: float, expire: str, confirm_token: str) -> Dict[str, Any]:
    return run_json(["order", "conditional", "place", *_oco_args(symbol, qty, stop, target, expire),
                     "--execute", "--confirm", confirm_token])


def _num(x: float) -> str:
    s = f"{float(x):.6f}".rstrip("0").rstrip(".")
    return s or "0"


def _stop_buy_args(symbol: str, qty: float, trigger: float, limit: float, expire: str) -> List[str]:
    # 돌파 대기 매수: 가격이 trigger 이상 오르면 limit 지정가 매수
    return ["--symbol", symbol, "--type", "SINGLE", "--qty", _num(qty), "--expire", expire,
            "--order-type", "LIMIT", "--first-side", "BUY", "--first-trigger", _num(trigger),
            "--first-order-price", _num(limit)]


def preview_stop_buy(symbol: str, qty: float, trigger: float, limit: float, expire: str) -> Dict[str, Any]:
    return run_json(["order", "conditional", "place", *_stop_buy_args(symbol, qty, trigger, limit, expire)])


def place_stop_buy(symbol: str, qty: float, trigger: float, limit: float, expire: str, confirm_token: str) -> Dict[str, Any]:
    return run_json(["order", "conditional", "place", *_stop_buy_args(symbol, qty, trigger, limit, expire),
                     "--execute", "--confirm", confirm_token])


def positions() -> List[Dict[str, Any]]:
    """보유 종목. 응답이 리스트이거나 {"positions": [...]} 형태 모두 처리."""
    out = run_json(["portfolio", "positions"])
    if isinstance(out, dict):
        out = out.get("positions") or out.get("items") or []
    return list(out)


def completed_orders() -> List[Dict[str, Any]]:
    out = run_json(["orders", "completed"])
    if isinstance(out, dict):
        out = out.get("orders") or out.get("items") or []
    return list(out)


def modify_oco(cond_id: str, qty: float, stop: float, target: float, expire: str,
               confirm_token: str = "") -> Dict[str, Any]:
    args = ["order", "conditional", "modify", cond_id, *_oco_args("", qty, stop, target, expire)[2:]]
    if confirm_token:
        args += ["--execute", "--confirm", confirm_token]
    return run_json(args)


def cancel_conditional(cond_id: str, confirm_token: str = "") -> Dict[str, Any]:
    args = ["order", "conditional", "cancel", cond_id]
    if confirm_token:
        args += ["--execute", "--confirm", confirm_token]
    return run_json(args)
