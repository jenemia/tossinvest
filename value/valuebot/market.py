"""시세·유니버스(국내). swingbot 과 독립적으로 동작하도록 필요한 것만 둔다.

  - 일봉: 야후 파이낸스 chart API(로그인 불필요)
  - 유니버스: 네이버 금융 시가총액 순위(코스피·코스닥), ETF·우선주·스팩·거래정지 제외
"""
from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Dict, Iterator, List, Optional

_UA = {"User-Agent": "Mozilla/5.0 (valuebot)"}
KR_URL = "https://m.stock.naver.com/api/stocks/marketValue/{ex}?page={page}&pageSize=100"

#: 캐시 폴더(cli 가 data/cache 로 설정). None 이면 캐시하지 않는다.
CACHE_DIR: Optional[Path] = None


def sma(xs: List[float], n: int) -> Optional[float]:
    return sum(xs[-n:]) / n if len(xs) >= n else None


def yahoo_symbols(code: str) -> List[str]:
    return [f"{code}.KS", f"{code}.KQ"] if code.isdigit() else [code]


def from_yahoo(ysym: str, rng: str = "2y") -> List[Dict]:
    """과거→최신 일봉 [{date, open, high, low, close, volume}]."""
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.request.quote(ysym)}?range={rng}&interval=1d"
    req = urllib.request.Request(url, headers=_UA)
    for attempt in range(3):  # 429(요청 과다)면 잠깐 쉬고 재시도
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                raw = json.load(resp)
            break
        except urllib.error.HTTPError as e:
            if e.code != 429 or attempt == 2:
                raise
            time.sleep(2 * (attempt + 1))
    res = (raw.get("chart", {}).get("result") or [None])[0]
    if not res:
        raise RuntimeError("결과 없음")
    q = res["indicators"]["quote"][0]
    out = []
    for i, t in enumerate(res.get("timestamp") or []):
        o, h, l, c, v = (q[k][i] for k in ("open", "high", "low", "close", "volume"))
        if None in (o, h, l, c):
            continue
        out.append({"date": datetime.fromtimestamp(t, tz=timezone.utc).strftime("%Y-%m-%d"),
                    "open": float(o), "high": float(h), "low": float(l), "close": float(c), "volume": float(v or 0)})
    return out


def daily(code: str, yahoo: Optional[str] = None, rng: str = "2y") -> List[Dict]:
    """일봉(하루 캐시). yahoo 심볼을 모르면 .KS → .KQ 순서로 시도."""
    f = CACHE_DIR / "candles" / f"{code}-{rng}-{date.today().isoformat()}.json" if CACHE_DIR else None
    if f and f.exists():
        return json.loads(f.read_text())
    errors = []
    for ysym in [yahoo] if yahoo else yahoo_symbols(code):
        try:
            c = from_yahoo(ysym, rng)
            if c:
                if f:
                    f.parent.mkdir(parents=True, exist_ok=True)
                    f.write_text(json.dumps(c))
                return c
        except Exception as e:  # noqa: BLE001
            errors.append(f"{ysym}: {e}")
            time.sleep(0.3)
    raise RuntimeError(f"{code} 일봉을 가져오지 못함 — " + "; ".join(errors))


def universe(sizes: Dict[str, int]) -> List[Dict]:
    """[{symbol, name, yahoo, exchange}] 시총 순. sizes = {"KOSPI": 500, "KOSDAQ": 700}."""
    tag = "-".join(f"{ex}{n}" for ex, n in sizes.items())
    f = CACHE_DIR / f"universe-{tag}-{date.today().isoformat()}.json" if CACHE_DIR else None
    if f and f.exists():
        return json.loads(f.read_text(encoding="utf-8"))
    out, seen = [], set()
    for ex, n in sizes.items():
        taken = 0
        for row in _rows(ex):
            code, name = row.get("itemCode") or "", row.get("stockName") or ""
            if (row.get("stockEndType") != "stock" or (row.get("tradeStopType") or {}).get("name", "TRADING") != "TRADING"
                    or len(code) != 6 or code[-1] != "0" or "스팩" in name or code in seen):
                continue
            seen.add(code)
            out.append({"symbol": code, "name": name, "exchange": ex, "yahoo": f"{code}.{'KS' if ex == 'KOSPI' else 'KQ'}"})
            taken += 1
            if taken >= n:
                break
    if f:
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    return out


def _rows(ex: str, max_pages: int = 20) -> Iterator[Dict]:
    for page in range(1, max_pages + 1):
        req = urllib.request.Request(KR_URL.format(ex=ex, page=page), headers=_UA)
        with urllib.request.urlopen(req, timeout=20) as r:
            stocks = json.load(r).get("stocks") or []
        if not stocks:
            return
        yield from stocks
