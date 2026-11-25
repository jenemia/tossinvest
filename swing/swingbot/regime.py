"""시장 국면 판정(지수 일봉 기준). 발굴·현금 비중·프롬프트가 같은 판정을 쓴다.

  강세: 종가 > 50일선 이고 50일선 > 200일선     (상승 추세 확인)
  약세: 종가 < 50일선 이고 종가 < 200일선       (하락 추세)
  중립: 그 밖(조정 중이거나 회복 초기)
"""
from __future__ import annotations

from typing import Dict, Tuple

BULL, NEUTRAL, BEAR = "강세", "중립", "약세"
ORDER = [BULL, NEUTRAL, BEAR]  # 오른쪽일수록 보수적


def classify(ix: Dict) -> Tuple[str, str]:
    c, s50, s200 = ix.get("close"), ix.get("sma50"), ix.get("sma200")
    if not (c and s50 and s200):
        return BEAR, "지수 데이터 부족 → 보수적으로 약세 처리"
    desc = f"지수 {c:,.2f} / 50일선 {s50:,.2f} / 200일선 {s200:,.2f}"
    if c > s50 and s50 > s200:
        return BULL, desc
    if c < s50 and c < s200:
        return BEAR, desc
    return NEUTRAL, desc


def more_conservative(regime: str, steps: int = 1) -> str:
    return ORDER[min(ORDER.index(regime) + steps, len(ORDER) - 1)]
