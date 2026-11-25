"""매수 후보 발굴(스크리너). LLM 없이 코드만으로 수백 종목을 거르고 순위를 매긴다.

전략 설명: docs/discovery_strategy.md

  0. 유니버스     : 시총 상위(universe.py) + 관심종목
  1. 유동성·가격  : 20일 평균 거래대금, 최소 주가, 일봉 220개 이상
  2. 추세·상대강도: 추세 템플릿 4조건 + RS 백분위(유니버스 내 가중 수익률 순위) ≥ 기준
  3. 셋업 판별    : BREAKOUT(돌파) > VCP(타이트 베이스) > PULLBACK(눌림목), 없으면 탈락
  4. 과열·위험    : 50일선 이격, 3일 급등, ATR% 범위, (국내) 상한가
  5. 점수·분산    : 100점 만점 점수 → 업종당 최대 N개 → 상위 keep_top 저장, 상위 send_to_llm 만 판단 대상

결과는 journal.screens(후보)와 journal.screen_runs(단계별 통과 수) 에 남는다.
"""
from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor
from typing import Dict, List, Optional, Tuple

from . import data, indicators, universe
from . import regime as rg
from .indicators import atr, rsi, sma
from .journal import Journal


def px(x: float) -> str:
    """가격 표기: 1,000 이상은 천 단위 쉼표 정수, 미만은 소수 2자리."""
    return f"{x:,.0f}" if x >= 1000 else f"{x:,.2f}"


# ---------------------------------------------------------------- 특징 계산
def features(c: List[Dict]) -> Dict:
    closes = [x["close"] for x in c]
    vols = [x["volume"] for x in c]
    last = c[-1]
    f = indicators.summarize(c)

    def ret(n: int) -> Optional[float]:
        return closes[-1] / closes[-n - 1] - 1 if len(closes) > n else None

    # IBD 식 가중 수익률: 3·6·9·12개월 수익률에 40·20·20·20% 가중(기간 부족분은 직전 값으로 채움)
    r: List[Optional[float]] = []
    for n in (63, 126, 189, 252):
        v = ret(n)
        r.append(v if v is not None else (r[-1] if r else None))
    f["rs_raw"] = None if r[0] is None else 0.4 * r[0] + 0.2 * (r[1] + r[2] + r[3])
    f["avg_value_20d"] = sum(x["close"] * x["volume"] for x in c[-20:]) / 20
    f["vol5"], f["vol10"], f["vol50"] = sma(vols, 5), sma(vols, 10), sma(vols, 50)
    f["atr10"], f["atr50"] = atr(c[-60:], 10), atr(c[-120:], 50)
    rng = lambda xs: (max(x["high"] for x in xs) / min(x["low"] for x in xs) - 1) * 100  # noqa: E731
    f["range10_pct"], f["range50_pct"] = rng(c[-10:]), rng(c[-50:])
    f["prior20_high"] = max(x["high"] for x in c[-21:-1])
    f["pivot50"] = max(x["high"] for x in c[-51:-1])  # 직전 50일 베이스 고점
    span = last["high"] - last["low"]
    f["close_loc"] = (last["close"] - last["low"]) / span if span > 0 else 0.5  # 당일 범위 내 종가 위치 0~1
    f["sma50_10d_ago"] = sma(closes[:-10], 50)
    f["max_close_30d"] = max(closes[-30:])
    f["ret_3d_pct"] = (closes[-1] / closes[-4] - 1) * 100
    f["ret_1d_pct"] = (closes[-1] / closes[-2] - 1) * 100
    f["ext_sma50_pct"] = (closes[-1] / f["sma50"] - 1) * 100 if f["sma50"] else None
    up = sum(c[i]["volume"] for i in range(len(c) - 50, len(c)) if c[i]["close"] > c[i - 1]["close"])
    dn = sum(c[i]["volume"] for i in range(len(c) - 50, len(c)) if c[i]["close"] < c[i - 1]["close"])
    f["ud_vol_ratio"] = up / dn if dn else 2.0  # 50일 상승일 거래량 / 하락일 거래량 (매집 정도)
    f["low3"] = min(x["low"] for x in c[-3:])
    f["rsi14"] = rsi(closes)
    return f


# ------------------------------------------------------------- 셋업 판별
def classify(f: Dict) -> Tuple[str, str]:
    """(셋업, 한 줄 근거). 해당 없으면 ("NONE", 이유)."""
    close = f["close"]
    vr = f["vol_ratio_vs_50d"] or 0
    if close > f["prior20_high"] and vr >= 1.5 and f["close_loc"] >= 0.6 and close <= f["prior20_high"] * 1.04:
        return "BREAKOUT", (f"20일 고점 {px(f['prior20_high'])} 돌파, 거래량 {vr:.1f}배, "
                            f"종가가 당일 범위 상단 {f['close_loc'] * 100:.0f}%")
    tight = f["range50_pct"] > 0 and f["range10_pct"] <= 0.5 * f["range50_pct"]
    if (f["pivot50"] * 0.90 <= close <= f["pivot50"] and tight and f["atr10"] and f["atr50"]
            and f["atr10"] <= 0.85 * f["atr50"] and f["vol10"] <= 0.85 * f["vol50"] and close > (f["sma50"] or 0)):
        return "VCP", (f"베이스 고점 {px(f['pivot50'])} 아래 {(1 - close / f['pivot50']) * 100:.1f}%, "
                       f"10일 변동폭 {f['range10_pct']:.1f}% / 50일 {f['range50_pct']:.1f}%, 거래량 감소 "
                       f"{f['vol10'] / f['vol50']:.2f}배")
    s20, s50 = f["sma20"], f["sma50"]
    if s20 and s50 and f["sma50_10d_ago"] and s20 > s50 and s50 > f["sma50_10d_ago"] \
            and f["max_close_30d"] >= s50 * 1.08 and 38 <= (f["rsi14"] or 0) <= 58 and f["vol5"] <= 0.9 * f["vol50"]:
        for name, ma in (("20일선", s20), ("50일선", s50)):
            if f["low3"] <= ma * 1.02 and close >= ma * 0.99:
                return "PULLBACK", (f"상승 추세 중 {name}({px(ma)}) 터치 후 지지, RSI {f['rsi14']:.0f}, "
                                    f"5일 거래량 {f['vol5'] / f['vol50']:.2f}배로 감소")
    return "NONE", "돌파·타이트 베이스·눌림목 조건 미충족"


def score(f: Dict, setup: str) -> Dict[str, float]:
    """100점 만점 점수와 항목별 내역."""
    clip = lambda x: max(0.0, min(1.0, x))  # noqa: E731
    parts = {
        "상대강도": f["rs_pct"] * 0.35,
        "추세": f["trend_score"] / 5 * 15,
        "고점근접": clip(1 + f["pct_from_52w_high"] / 25) * 15,
        "매집": clip((f["ud_vol_ratio"] - 0.8) / 0.8) * 10,
    }
    if setup == "BREAKOUT":
        q = clip((f["vol_ratio_vs_50d"] or 0) / 3) * 15 + f["close_loc"] * 10
    elif setup == "VCP":
        q = clip((0.5 - f["range10_pct"] / f["range50_pct"]) / 0.5) * 15 + clip(1 - f["vol10"] / f["vol50"]) * 10
    else:  # PULLBACK
        q = 5 + clip(1 - f["vol5"] / f["vol50"]) * 12 + clip(1 - abs((f["rsi14"] or 45) - 45) / 15) * 8
    parts["셋업품질"] = q
    parts = {k: round(v, 1) for k, v in parts.items()}
    parts["합계"] = round(sum(parts.values()), 1)
    return parts


# -------------------------------------------------------------- 실행
class Screener:
    def __init__(self, cfg: Dict, journal: Journal, log=print):
        self.cfg = cfg
        self.dc = cfg["discovery"]
        self.j = journal
        self.log = log

    def run(self, market: str) -> List[Dict]:
        dc = self.dc
        uni = universe.load(market, dc["universe"][market])
        have = {u["symbol"] for u in uni}
        uni += [dict(i) for i in self.cfg["watchlist"] if i["market"] == market and i["symbol"] not in have]
        funnel = {"0_유니버스": len(uni)}
        self.log(f"[발굴] {market} 유니버스 {len(uni)}개 일봉 수집 중…")

        def load(it: Dict):
            try:
                return it, data.fetch_daily(it["symbol"], market, dc["source"], 260, it.get("yahoo"))
            except Exception as e:  # noqa: BLE001
                return it, e

        with ThreadPoolExecutor(max_workers=dc["workers"]) as ex:
            loaded = list(ex.map(load, uni))
        errors = [it["symbol"] for it, c in loaded if isinstance(c, Exception)]
        if errors:
            self.log(f"[발굴] 일봉 실패 {len(errors)}개: {', '.join(errors[:10])}{' …' if len(errors) > 10 else ''}")

        # 1. 유동성·가격·이력
        rows = []
        for it, c in loaded:
            if isinstance(c, Exception) or len(c) < 220:
                continue
            f = features(c)
            if f["close"] < dc["min_price"][market] or f["avg_value_20d"] < dc["min_avg_value_20d"][market]:
                continue
            rows.append({"item": it, "f": f, "as_of": c[-1]["date"]})
        funnel["1_유동성"] = len(rows)
        if not rows:
            self.log("[발굴] 유동성 통과 종목 없음")
            return []
        as_of = max(r["as_of"] for r in rows)
        rows = [r for r in rows if r["as_of"] == as_of]  # 거래정지 등으로 최신 일봉이 없는 종목 제외

        # 2. 상대강도 백분위 + 추세 템플릿
        ranked = sorted((r for r in rows if r["f"]["rs_raw"] is not None), key=lambda r: r["f"]["rs_raw"])
        for i, r in enumerate(ranked):
            r["f"]["rs_pct"] = round((i + 1) / len(ranked) * 100, 1)
        stage2 = []
        for r in ranked:
            f = r["f"]
            f["trend_score"] = f["trend_template_partial"] + int(f["rs_pct"] >= dc["min_rs_pct"])
            if f["trend_score"] >= dc["min_trend_score"] and f["rs_pct"] >= dc["min_rs_pct"]:
                stage2.append(r)
        funnel["2_추세·상대강도"] = len(stage2)

        # 3. 셋업
        stage3 = []
        for r in stage2:
            r["setup"], r["why"] = classify(r["f"])
            if r["setup"] != "NONE":
                stage3.append(r)
        funnel["3_셋업"] = len(stage3)

        # 4. 과열·위험 제외
        lo, hi = dc["atr_pct_range"]
        stage4 = []
        for r in stage3:
            f = r["f"]
            bad = []
            if (f["ext_sma50_pct"] or 0) > dc["max_extension_pct"]:
                bad.append(f"50일선 이격 {f['ext_sma50_pct']:.0f}%")
            if f["ret_3d_pct"] > dc["max_3d_gain_pct"]:
                bad.append(f"3일 {f['ret_3d_pct']:.0f}% 급등")
            if not lo <= f["atr_pct"] <= hi:
                bad.append(f"ATR {f['atr_pct']:.1f}%")
            if market == "kr" and f["ret_1d_pct"] >= 29:
                bad.append("상한가")
            if not bad:
                stage4.append(r)
        funnel["4_과열제외"] = len(stage4)

        # 5. 점수·업종 분산
        for r in stage4:
            r["score"] = score(r["f"], r["setup"])
        stage4.sort(key=lambda r: r["score"]["합계"], reverse=True)
        picked, per_ind = [], {}
        for r in stage4:
            ind = r["item"].get("industry") or ""
            if ind and per_ind.get(ind, 0) >= dc["max_per_industry"]:
                continue
            per_ind[ind] = per_ind.get(ind, 0) + 1
            picked.append(r)
            if len(picked) >= dc["keep_top"]:
                break
        funnel["5_최종"] = len(picked)

        regime = self._regime(market)
        n_llm = {rg.BULL: dc["send_to_llm"], rg.NEUTRAL: dc.get("send_to_llm_neutral", dc["send_to_llm_weak"]),
                 rg.BEAR: dc["send_to_llm_weak"]}[regime]
        out = []
        for rank, r in enumerate(picked, 1):
            cand = {
                "as_of": as_of, "market": market, "rank": rank, "symbol": r["item"]["symbol"],
                "name": r["item"].get("name", ""), "yahoo": r["item"].get("yahoo", ""),
                "industry": r["item"].get("industry", ""), "setup": r["setup"], "why": r["why"],
                "score": r["score"]["합계"], "score_parts": r["score"], "to_llm": rank <= n_llm,
                "metrics": {k: r["f"][k] for k in ("close", "rs_pct", "trend_score", "pct_from_52w_high", "atr_pct",
                                                   "vol_ratio_vs_50d", "ext_sma50_pct", "ud_vol_ratio", "avg_value_20d")},
            }
            out.append(cand)
        self.j.save_screen(as_of, market, regime, funnel, out)
        self.log(f"[발굴] {as_of} {market} 시장 {regime} · " + " → ".join(f"{k[2:]} {v}" for k, v in funnel.items())
                 + f" · LLM 판단 대상 상위 {min(n_llm, len(out))}개")
        return out

    def _regime(self, market: str) -> str:
        try:
            ix = indicators.summarize(data.fetch_daily(self.cfg["index"][market], market, source="yahoo"))
            return rg.classify(ix)[0]
        except Exception:  # noqa: BLE001
            return rg.BEAR


def candidate_items(j: Journal, market: str, max_age_days: int = 3) -> List[Dict]:
    """최근 발굴 결과 중 LLM 판단 대상(to_llm) 을 엔진 입력 형식으로."""
    rows = j.latest_screen(market, max_age_days)
    items = []
    for r in rows:
        if not r["to_llm"]:
            continue
        parts = json.loads(r["score_parts"])
        items.append({"symbol": r["symbol"], "market": market, "name": r["name"], "yahoo": r["yahoo"],
                      "source": "discovery",
                      "notes": (f"발굴 스크리너 {r['as_of']} {r['rank']}위 · 셋업 후보 {r['setup']} · 점수 {r['score']} "
                                f"({', '.join(f'{k} {v}' for k, v in parts.items() if k != '합계')}) · {r['why']}. "
                                "스크리너는 기계적 1차 판정이므로 셋업이 실제로 유효한지 직접 검증할 것.")})
    return items
