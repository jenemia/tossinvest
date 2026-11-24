"""브로커 공급자(provider). 설정의 mode 하나로 구현체를 골라 엔진에 주입한다."""
from __future__ import annotations

import os
from typing import Dict

from ..journal import Journal
from .base import Broker, Result
from .paper import PaperBroker
from .toss import TossBroker

__all__ = ["Broker", "Result", "make_broker"]


def make_broker(mode: str, journal: Journal, cfg: Dict, execute: bool = False) -> Broker:
    """mode: paper | preview | live.

    live 는 세 조건(config mode=live, 환경변수 SWING_ALLOW_LIVE=1, 실행 인자 --execute)이 모두 있어야 한다.
    하나라도 없으면 preview 로 낮춘다(주문 미발송).
    """
    if mode == "paper":
        return PaperBroker(journal, cfg)
    if mode == "live":
        if execute and os.environ.get("SWING_ALLOW_LIVE") == "1":
            return TossBroker(journal, cfg, live=True)
        print("⚠ live 조건 미충족(--execute, SWING_ALLOW_LIVE=1) → preview 로 실행")
        return TossBroker(journal, cfg, live=False)
    if mode == "preview":
        return TossBroker(journal, cfg, live=False)
    raise ValueError(f"알 수 없는 mode: {mode}")
