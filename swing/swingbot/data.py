"""일봉 데이터 수집.

우선순위: 토스 공식 Open API(tossctl ops call candles) → 실패하면 야후 파이낸스.
토스 공식 API 키가 없어도 야후로 개발·백테스트·모의매매를 돌릴 수 있게 한다.
"""
from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional

from . import tossctl

Candle = Dict[str, float]  # {"date": "YYYY-MM-DD", open, high, low, close, volume}

_UA = {"User-Agent": "Mozilla/5.0 (swingbot)"}

#: 일봉 캐시 폴더(cli 가 data/cache 로 설정). None 이면 캐시하지 않는다.
CACHE_DIR: Optional[Path] = None
CACHE_TTL_SEC = 3600  # 장중에 받은 미완성 일봉을 오래 쓰지 않도록 1시간


def fetch_daily(symbol: str, market: str, source: str = "auto", count: int = 260,
                yahoo: Optional[str] = None) -> List[Candle]:
    """과거→최신 순서의 일봉 리스트를 돌려준다. yahoo: 야후 심볼을 알면 지정(005930.KS 등)."""
    cache = CACHE_DIR / "candles" / f"{market}-{symbol}.json" if CACHE_DIR else None
    if cache and cache.exists() and time.time() - cache.stat().st_mtime < CACHE_TTL_SEC:
        return json.loads(cache.read_text())[-count:]
    candles = _fetch_daily(symbol, market, source, count, yahoo)
    if cache:
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache.write_text(json.dumps(candles))
    return candles


def _fetch_daily(symbol: str, market: str, source: str, count: int, yahoo: Optional[str]) -> List[Candle]:
    errors = []
    if source in ("auto", "toss"):
        try:
            candles = _from_toss(symbol, min(count, 200))
            if len(candles) >= 60:
                return candles
            errors.append(f"toss: 캔들 {len(candles)}개뿐")
        except Exception as e:  # noqa: BLE001 - 어떤 실패든 다음 소스로 넘긴다
            errors.append(f"toss: {e}")
        if source == "toss":
            raise RuntimeError("; ".join(errors))
    for ysym in ([yahoo] if yahoo else _yahoo_symbols(symbol, market)):
        try:
            candles = _from_yahoo(ysym)
            if candles:
                return candles[-count:]
        except Exception as e:  # noqa: BLE001
            errors.append(f"yahoo {ysym}: {e}")
    raise RuntimeError(f"{symbol} 일봉을 가져오지 못함 — " + "; ".join(errors))


def fetch_fx_usdkrw(default: float) -> float:
    try:
        c = _from_yahoo("KRW=X", rng="5d")
        return float(c[-1]["close"])
    except Exception:  # noqa: BLE001
        return default


def _from_toss(symbol: str, count: int) -> List[Candle]:
    out = tossctl.ops_call("candles", {"symbol": symbol, "interval": "1d", "count": count})
    rows = out.get("candles") or []
    candles = []
    for r in rows:
        t = str(r.get("time", ""))[:10]
        candles.append({
            "date": t,
            "open": float(r["open"]), "high": float(r["high"]),
            "low": float(r["low"]), "close": float(r["close"]),
            "volume": float(r.get("volume") or 0),
        })
    return candles


def _yahoo_symbols(symbol: str, market: str) -> List[str]:
    if market == "kr" and symbol.isdigit():
        return [f"{symbol}.KS", f"{symbol}.KQ"]
    return [symbol]


def _from_yahoo(ysym: str, rng: str = "2y") -> List[Candle]:
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.request.quote(ysym)}?range={rng}&interval=1d"
    req = urllib.request.Request(url, headers=_UA)
    for attempt in range(3):  # 429(요청 과다)면 잠깐 쉬고 재시도
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                data = json.load(resp)
            break
        except urllib.error.HTTPError as e:
            if e.code != 429 or attempt == 2:
                raise
            time.sleep(2 * (attempt + 1))
    res = (data.get("chart", {}).get("result") or [None])[0]
    if not res:
        raise RuntimeError("결과 없음")
    ts = res.get("timestamp") or []
    q = res["indicators"]["quote"][0]
    candles = []
    for i, t in enumerate(ts):
        o, h, l, c, v = (q[k][i] for k in ("open", "high", "low", "close", "volume"))
        if None in (o, h, l, c):
            continue
        candles.append({
            "date": datetime.fromtimestamp(t, tz=timezone.utc).strftime("%Y-%m-%d"),
            "open": float(o), "high": float(h), "low": float(l), "close": float(c),
            "volume": float(v or 0),
        })
    return candles


def name_of(item: Dict) -> Optional[str]:
    return item.get("name") or item.get("symbol")
