"""기술 지표 계산(표준 라이브러리만 사용). LLM에 숫자 계산을 맡기지 않기 위해 코드가 계산한다."""
from __future__ import annotations

from typing import Dict, List, Optional


def sma(xs: List[float], n: int) -> Optional[float]:
    return sum(xs[-n:]) / n if len(xs) >= n else None


def ema_series(xs: List[float], n: int) -> List[float]:
    if not xs:
        return []
    k = 2 / (n + 1)
    out = [xs[0]]
    for x in xs[1:]:
        out.append(x * k + out[-1] * (1 - k))
    return out


def rsi(closes: List[float], n: int = 14) -> Optional[float]:
    if len(closes) <= n:
        return None
    gains, losses = 0.0, 0.0
    for i in range(1, n + 1):
        d = closes[i] - closes[i - 1]
        gains += max(d, 0)
        losses += max(-d, 0)
    ag, al = gains / n, losses / n
    for i in range(n + 1, len(closes)):  # 와일더 평활
        d = closes[i] - closes[i - 1]
        ag = (ag * (n - 1) + max(d, 0)) / n
        al = (al * (n - 1) + max(-d, 0)) / n
    return 100.0 if al == 0 else 100 - 100 / (1 + ag / al)


def atr(c: List[Dict], n: int = 14) -> Optional[float]:
    if len(c) <= n:
        return None
    trs = [max(c[i]["high"] - c[i]["low"], abs(c[i]["high"] - c[i - 1]["close"]),
               abs(c[i]["low"] - c[i - 1]["close"])) for i in range(1, len(c))]
    a = sum(trs[:n]) / n
    for tr in trs[n:]:
        a = (a * (n - 1) + tr) / n
    return a


def summarize(c: List[Dict]) -> Dict:
    closes = [x["close"] for x in c]
    vols = [x["volume"] for x in c]
    last = closes[-1]
    s50, s150, s200 = sma(closes, 50), sma(closes, 150), sma(closes, 200)
    s200_prev = sma(closes[:-21], 200) if len(closes) >= 221 else None
    win = c[-252:]
    hi52, lo52 = max(x["high"] for x in win), min(x["low"] for x in win)
    macd_line = [a - b for a, b in zip(ema_series(closes, 12), ema_series(closes, 26))]
    signal = ema_series(macd_line, 9)

    def ret(days: int) -> Optional[float]:
        return (last / closes[-days - 1] - 1) * 100 if len(closes) > days else None

    vol50 = sma(vols, 50)
    trend = [
        bool(s50 and s150 and s200 and last > s50 > s150 > s200),
        bool(s200 and s200_prev and s200 > s200_prev),
        last >= lo52 * 1.30,
        last >= hi52 * 0.75,
    ]
    return {
        "close": last,
        "sma20": sma(closes, 20), "sma50": s50, "sma150": s150, "sma200": s200,
        "sma200_rising_1m": trend[1],
        "high_52w": hi52, "low_52w": lo52,
        "pct_from_52w_high": (last / hi52 - 1) * 100,
        "rsi14": rsi(closes),
        "atr14": atr(c),
        "atr_pct": (atr(c) or 0) / last * 100,
        "macd": macd_line[-1], "macd_signal": signal[-1],
        "vol_ratio_vs_50d": (vols[-1] / vol50) if vol50 else None,
        "high_20d": max(x["high"] for x in c[-21:-1]) if len(c) > 21 else None,
        "low_20d": min(x["low"] for x in c[-21:-1]) if len(c) > 21 else None,
        "ret_1m": ret(21), "ret_3m": ret(63), "ret_6m": ret(126),
        # 상대강도(지수 대비)는 run.py에서 지수 수익률과 비교해 채운다.
        "trend_template_partial": sum(trend),
    }


def fmt(d: Dict) -> str:
    lines = []
    for k, v in d.items():
        if isinstance(v, float):
            v = f"{v:,.4f}" if abs(v) < 10 else f"{v:,.2f}"
        lines.append(f"- {k}: {v}")
    return "\n".join(lines)
