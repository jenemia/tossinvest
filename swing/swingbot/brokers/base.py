"""브로커 인터페이스.

엔진(engine.py)은 이 인터페이스만 안다. 모의매매와 실거래는 어떤 구현을 주입하느냐만 다르고,
판단·리스크·기록 코드는 완전히 같다.

  PaperBroker  : 일봉으로 모의 체결 (토스 로그인 불필요)
  TossBroker   : tossctl 로 토스증권 주문. live=False 면 preview(주문 미발송), True 면 실주문

포지션 상태 전이(모든 브로커 공통, journal.positions.status):
  PENDING(진입 주문 대기) → OPEN(체결) → CLOSED(청산)
  PENDING → CANCELLED(미체결 만료·취소)
"""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Dict, List, Optional

from ..journal import Journal


@dataclass
class Result:
    ok: bool
    message: str
    position_id: Optional[int] = None
    data: Dict = field(default_factory=dict)


class Broker(ABC):
    #: 일지(positions.mode)에 남는 이름. 모의와 실거래 기록이 섞이지 않게 한다.
    name: str = "base"
    #: 이 브로커가 포지션을 기록하는가(preview 는 아무것도 체결되지 않으므로 False)
    tracks_positions: bool = True

    def __init__(self, journal: Journal, cfg: Dict):
        self.j = journal
        self.cfg = cfg

    def begin_run(self) -> None:
        """실행(run) 시작마다 호출된다. 캐시 초기화 등."""

    @abstractmethod
    def sync(self, item: Dict, candles: List[Dict]) -> List[str]:
        """체결·손절·익절 등 지난 실행 이후의 변화를 일지에 반영하고 사건 설명을 돌려준다."""

    @abstractmethod
    def place_entry(self, plan: Dict, decision_id: int, as_of: str) -> Result:
        """매수 진입 주문."""

    @abstractmethod
    def close_position(self, pos, price: float, reason: str, decision_id: int, as_of: str) -> Result:
        """보유 포지션 전량 청산."""

    @abstractmethod
    def update_stop(self, pos, new_stop: float, decision_id: int, as_of: str) -> Result:
        """손절가 상향."""

    # 공통 도우미 ---------------------------------------------------------
    def _close_in_journal(self, pos, exit_price: float, as_of: str, reason: str, decision_id: Optional[int]) -> str:
        fill = pos["fill_price"]
        pnl = (exit_price - fill) * pos["qty"]
        risk = (fill - pos["initial_stop"]) * pos["qty"] if pos["initial_stop"] else 0
        r = pnl / risk if risk > 0 else 0.0
        self.j.update(pos["id"], status="CLOSED", exit_price=exit_price, closed_as_of=as_of,
                      exit_reason=reason, pnl=round(pnl, 2), r_multiple=round(r, 2))
        self.j.event(pos["id"], as_of, "EXIT", exit_price, reason, decision_id)
        return f"{pos['symbol']} 청산 {as_of} {reason} @ {exit_price} ({r:+.2f}R)"
