"""발굴 대상 종목 목록(유니버스). 네이버 금융 시가총액 순위(로그인 불필요)를 쓴다.

국내: 코스피·코스닥 시총 상위. ETF·ETN·우선주(코드 끝자리 0 아님)·스팩·거래정지 종목은 뺀다.
미국: 나스닥·뉴욕거래소 시총 상위. 업종(industryGroupKor)을 함께 담아 업종 쏠림 제한에 쓴다.
비공식 API라 구조가 바뀌면 이 파일만 고치면 된다. 하루 한 번 캐시한다.
"""
from __future__ import annotations

import json
import urllib.request
from datetime import date
from pathlib import Path
from typing import Dict, Iterator, List, Optional

_UA = {"User-Agent": "Mozilla/5.0 (swingbot)"}
CACHE_DIR: Optional[Path] = None

KR_URL = "https://m.stock.naver.com/api/stocks/marketValue/{ex}?page={page}&pageSize=100"
US_URL = "https://api.stock.naver.com/stock/exchange/{ex}/marketValue?page={page}&pageSize=100"


def load(market: str, sizes: Dict[str, int]) -> List[Dict]:
    """[{symbol, market, name, yahoo, exchange, industry}] 를 시총 순으로 돌려준다."""
    cache = CACHE_DIR / f"universe-{market}-{date.today().isoformat()}.json" if CACHE_DIR else None
    if cache and cache.exists():
        return json.loads(cache.read_text(encoding="utf-8"))
    out: List[Dict] = []
    seen = set()
    for ex, n in sizes.items():
        taken = 0
        for row in _rows(market, ex):
            it = _kr(row, ex) if market == "kr" else _us(row, ex)
            if it and it["symbol"] not in seen:
                seen.add(it["symbol"])
                out.append(it)
                taken += 1
                if taken >= n:  # ETF 등을 뺀 뒤 거래소별 n 개
                    break
    if cache:
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    return out


def _rows(market: str, ex: str, max_pages: int = 20) -> Iterator[Dict]:
    tmpl = KR_URL if market == "kr" else US_URL
    for page in range(1, max_pages + 1):
        req = urllib.request.Request(tmpl.format(ex=ex, page=page), headers=_UA)
        with urllib.request.urlopen(req, timeout=20) as r:
            stocks = json.load(r).get("stocks") or []
        if not stocks:
            return
        yield from stocks


def _tradable(row: Dict) -> bool:
    return (row.get("stockEndType") == "stock"
            and (row.get("tradeStopType") or {}).get("name", "TRADING") == "TRADING")


def _kr(row: Dict, ex: str) -> Optional[Dict]:
    code, name = row.get("itemCode") or "", row.get("stockName") or ""
    if not _tradable(row) or len(code) != 6 or code[-1] != "0" or "스팩" in name:
        return None
    return {"symbol": code, "market": "kr", "name": name, "exchange": ex,
            "yahoo": f"{code}.{'KS' if ex == 'KOSPI' else 'KQ'}", "industry": ""}


def _us(row: Dict, ex: str) -> Optional[Dict]:
    sym = (row.get("symbolCode") or "").strip()
    if not _tradable(row) or not sym or " PR" in sym:  # "WHR PRA" 같은 미국 우선주 제외
        return None
    sym = sym.replace(" ", ".")  # 네이버 "BRK B" → BRK.B (야후는 BRK-B)
    return {"symbol": sym, "market": "us", "name": row.get("stockName") or sym, "exchange": ex,
            "yahoo": sym.replace(".", "-"),
            "industry": (row.get("industryCodeType") or {}).get("industryGroupKor", "")}
