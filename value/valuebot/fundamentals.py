"""재무 데이터 수집(국내). 네이버 금융 모바일 API(로그인 불필요, 비공식)를 쓴다.

  finance/annual  : 최근 3개 연도 실적 + 1개 연도 컨센서스(isConsensus=Y). 매출·영업이익·순이익·ROE·부채비율·EPS 등
  finance/quarter : 최근 5개 분기 실적 + 다음 분기 컨센서스
  integration     : 현재가·시가총액·PER·추정PER·PBR·배당
  disclosure      : 최근 공시 제목(전환사채·신주인수권부사채·유상증자 등 희석 요인 확인용)

금액 단위는 억원. 구조가 바뀌면 이 파일만 고치면 된다. 하루 한 번 캐시한다.
"""
from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.request
from datetime import date
from pathlib import Path
from typing import Dict, List, Optional

_UA = {"User-Agent": "Mozilla/5.0 (valuebot)"}
BASE = "https://m.stock.naver.com/api/stock/{code}/{path}"

#: 캐시 폴더(cli 가 data/cache 로 설정). None 이면 캐시하지 않는다.
CACHE_DIR: Optional[Path] = None

# 재무 표 행 이름 → 내부 키
ROWS = {"매출액": "revenue", "영업이익": "op", "당기순이익": "ni", "지배주주순이익": "ni_ctrl", "ROE": "roe",
        "부채비율": "debt_ratio", "영업이익률": "op_margin", "EPS": "eps", "PER": "per", "BPS": "bps", "PBR": "pbr",
        "주당배당금": "dps"}

# 지분 희석 요인 공시(제목 키워드)
DILUTION_WORDS = ("전환사채", "신주인수권부사채", "교환사채", "유상증자", "주식매수선택권", "전환청구권", "신주인수권행사")


def num(s) -> Optional[float]:
    """'3,336,059' → 3336059.0, '-'·'N/A'·'' → None. '1,021조 3,449억' 같은 한글 단위는 억원으로 바꾼다."""
    if s is None:
        return None
    if isinstance(s, (int, float)):
        return float(s)
    s = str(s).strip()
    if "조" in s or s.endswith("억"):
        jo = re.search(r"([\d,.]+)\s*조", s)
        eok = re.search(r"([\d,.]+)\s*억", s)
        v = (float(jo.group(1).replace(",", "")) * 10000 if jo else 0) + (float(eok.group(1).replace(",", "")) if eok else 0)
        return v if (jo or eok) else None
    s = re.sub(r"[^\d.\-]", "", s)
    if s in ("", "-", ".", "-."):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def _get(code: str, path: str):
    req = urllib.request.Request(BASE.format(code=code, path=path), headers=_UA)
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code != 429 or attempt == 2:
                raise
            time.sleep(2 * (attempt + 1))
        except urllib.error.URLError:
            if attempt == 2:
                raise
            time.sleep(1)


def _cached(code: str, kind: str, fetch):
    f = CACHE_DIR / "fund" / f"{kind}-{code}-{date.today().isoformat()}.json" if CACHE_DIR else None
    if f and f.exists():
        return json.loads(f.read_text(encoding="utf-8"))
    out = fetch()
    if f:
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    return out


def parse_table(raw: Dict) -> List[Dict]:
    """finance/annual·quarter 응답 → [{period:'202512', consensus:bool, revenue, op, ni, ...}] (과거→최신)."""
    fi = (raw or {}).get("financeInfo") or {}
    periods = [(t["key"], t.get("isConsensus") == "Y") for t in fi.get("trTitleList") or []]
    out = [{"period": k, "consensus": c} for k, c in periods]
    for row in fi.get("rowList") or []:
        key = ROWS.get(row.get("title"))
        if not key:
            continue
        cols = row.get("columns") or {}
        for o in out:
            o[key] = num((cols.get(o["period"]) or {}).get("value"))
    return out


def annual(code: str) -> List[Dict]:
    return _cached(code, "annual", lambda: parse_table(_get(code, "finance/annual")))


def quarter(code: str) -> List[Dict]:
    return _cached(code, "quarter", lambda: parse_table(_get(code, "finance/quarter")))


def quote(code: str) -> Dict:
    """현재가·시총(억원)·PER 등. shares = 시총 ÷ 현재가(주 수)."""
    def fetch():
        raw = _get(code, "integration")
        info = {x.get("code"): x.get("value") for x in raw.get("totalInfos") or []}
        price = num(info.get("lastClosePrice"))
        mcap = num(info.get("marketValue"))
        return {"name": raw.get("stockName"), "price": price, "mcap_eok": mcap,
                "shares": (mcap * 1e8 / price) if price and mcap else None,
                "per": num(info.get("per")), "cns_per": num(info.get("cnsPer")), "cns_eps": num(info.get("cnsEps")),
                "pbr": num(info.get("pbr")), "div_yield": num(info.get("dividendYieldRatio")),
                "high52": num(info.get("highPriceOf52Weeks")), "low52": num(info.get("lowPriceOf52Weeks"))}
    return _cached(code, "quote", fetch)


def disclosures(code: str, n: int = 40) -> List[Dict]:
    def fetch():
        rows = _get(code, f"disclosure?pageSize={n}") or []
        return [{"date": (r.get("datetime") or "")[:10], "title": r.get("title") or ""} for r in rows]
    return _cached(code, "disclosure", fetch)


def dilution_events(discl: List[Dict], since: str) -> List[Dict]:
    """since(YYYY-MM-DD) 이후 지분 희석 요인 공시."""
    return [d for d in discl if d["date"] >= since and any(w in d["title"] for w in DILUTION_WORDS)]
