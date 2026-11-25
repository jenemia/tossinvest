"""가치투자(불곰식 3단계) — 1단계 정량 필터는 코드, 2·3단계 조사·결정은 Claude + 사람.

출처: 박선목(불곰) 『불곰의 가치투자 따라 하기』 서평(brunch @seungwhanlee83/93)과 저자 강의(815머니톡).
전략 전체와 수치 근거는 docs/value_strategy.md. 스윙(swing/swingbot)과는 코드·설정·데이터를 공유하지 않는다.

  1단계(선별) : 부채비율 ≤ 100%, 영업이익 성장 전망, FD PER ≤ 10   ← 이 파일이 계산
               FD PER = 희석 시가총액 ÷ 예상 당기순이익
               (희석: 최근 1년 CB·BW·유상증자 등 공시가 있으면 assumed_dilution_pct 만큼 시총을 늘려 본다)
  2단계(조사) : 공시·IR·리포트·뉴스로 진입장벽·사업 리스크 확인   ← Claude(prompts/value_investor_ko.md)
  3단계(결정) : IR·현업 확인 후 FD PER 재확인, 1년에 걸쳐 저가 분할매수 ← 사람(질문 목록은 Claude가 만든다)
  매도        : 수익률 기준(목표 수익률) 또는 가치 대비 비싸짐(FD PER ≥ fair_per) 또는 투자 근거 훼손

수량·분할 일정·매도 판정 같은 수치는 코드가 정하고, Claude 는 "이 회사를 살 이유와 틀릴 이유"만 판단한다.
"""
from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from . import llm, market
from . import fundamentals as fd
from .market import sma

DEFAULTS: Dict = {
    "universe": {"KOSPI": 500, "KOSDAQ": 700},
    "workers": 6,
    "max_debt_ratio": 100,         # 부채비율(%) 상한 — 강의 사례 92%
    "min_op_growth_pct": 0,        # 예상 영업이익 성장률(%) 하한 — "영업이익은 성장 중"
    "max_fd_per": 10,              # FD PER 상한 — 강의 사례 8.8, 서평의 'FD PER 10'
    "min_fd_per": 1,               # 이보다 낮으면 일회성 이익 의심(제외)
    "max_ni_to_op": 1.5,           # 순이익 ÷ 영업이익 상한 — 넘으면 영업외(일회성·지분법) 이익 의심
    "assumed_dilution_pct": 10,    # 희석 요인 공시가 있을 때 시총 가산(%) — 정확한 수치는 2단계에서 확인
    "fair_per": 15,                # 적정 PER 가정 — 상승 여력 계산·'비싸짐' 매도 기준
    "min_mcap_eok": 300,           # 시총 하한(억원)
    "min_avg_value_20d": 300_000_000,  # 20일 평균 거래대금 하한(원)
    "max_ret_3m_pct": 40,          # 급등 주의: 3개월 수익률 상한
    "max_ext_sma200_pct": 40,      # 급등 주의: 200일선 이격 상한
    "max_positions": 10,           # 보유 종목 수(종목당 목표 비중 = 1/N)
    "tranches": 4,                 # 분할매수 횟수 — "적어도 1년 정도 나눠서"
    "tranche_gap_days": 90,        # 회차 간격(달력일)
    "target_return_pct": 50,       # 수익률 기준 매도 — 강의 사례 61%(2년), 98%
    "max_hold_days": 1095,         # 3년 지나도 목표 미달이면 재검토
    "keep_top": 20,
}


def vcfg(cfg: Dict) -> Dict:
    return {**DEFAULTS, **(cfg.get("strategy") or {})}


# ------------------------------------------------------------- 1단계 계산
def _actuals(rows: List[Dict]) -> List[Dict]:
    return [r for r in rows if not r["consensus"] and (r.get("op") is not None or r.get("ni") is not None)]


def _ni(r: Dict) -> Optional[float]:
    return r.get("ni_ctrl") if r.get("ni_ctrl") is not None else r.get("ni")


def expected_earnings(ann: List[Dict], qtr: List[Dict]) -> Dict:
    """예상 순이익·영업이익과 그 출처. 컨센서스 > 최근 4분기 합 > 직전 연도 순으로 쓴다."""
    act = _actuals(ann)
    last = act[-1] if act else {}
    cns = next((r for r in ann if r["consensus"] and (_ni(r) is not None or r.get("op") is not None)), None)
    qa = _actuals(qtr)
    out = {"base_period": last.get("period"), "base_op": last.get("op"), "base_ni": _ni(last),
           "debt_ratio": last.get("debt_ratio"), "roe": last.get("roe")}
    # ni_op: 예상 순이익과 같은 기간의 영업이익(순이익이 영업외이익으로 부풀었는지 비교용)
    if cns and _ni(cns) is not None:
        out.update(exp_ni=_ni(cns), ni_op=cns.get("op"), ni_source=f"컨센서스 {cns['period'][:4]}")
    elif len(qa) >= 4 and all(_ni(q) is not None for q in qa[-4:]):
        ops = [q.get("op") for q in qa[-4:]]
        out.update(exp_ni=sum(_ni(q) for q in qa[-4:]), ni_op=None if None in ops else sum(ops),
                   ni_source="최근 4분기 합(컨센서스 없음)")
    else:
        out.update(exp_ni=_ni(last), ni_op=last.get("op"),
                   ni_source=f"{(last.get('period') or '????')[:4]} 실적(컨센서스 없음)")
    # 영업이익 성장: 컨센서스 vs 직전 연도 > 최근 분기 전년 동기 대비 > 최근 2개 연도
    if cns and cns.get("op") is not None and last.get("op") is not None:
        out.update(exp_op=cns["op"], growth_base=last["op"], growth_source=f"컨센서스 {cns['period'][:4]} vs {last['period'][:4]}")
    else:
        yoy = None
        if qa:
            q = qa[-1]
            prev_key = f"{int(q['period'][:4]) - 1}{q['period'][4:]}"
            yoy = next((x for x in qa if x["period"] == prev_key), None)
        if yoy and qa[-1].get("op") is not None and yoy.get("op") is not None:
            out.update(exp_op=qa[-1]["op"], growth_base=yoy["op"], growth_source=f"{qa[-1]['period']} 분기 전년 동기 대비")
        elif len(act) >= 2:
            out.update(exp_op=act[-1].get("op"), growth_base=act[-2].get("op"),
                       growth_source=f"{act[-1]['period'][:4]} vs {act[-2]['period'][:4]} 실적")
    e, b = out.get("exp_op"), out.get("growth_base")
    out["op_growth_pct"] = round((e / b - 1) * 100, 1) if e is not None and b and b > 0 else None
    return out


def price_features(c: List[Dict]) -> Dict:
    closes = [x["close"] for x in c]
    s200 = sma(closes, 200)
    return {"close": closes[-1],
            "ret_3m_pct": round((closes[-1] / closes[-64] - 1) * 100, 1) if len(closes) > 63 else None,
            "ext_sma200_pct": round((closes[-1] / s200 - 1) * 100, 1) if s200 else None,
            "avg_value_20d": sum(x["close"] * x["volume"] for x in c[-20:]) / max(1, len(c[-20:])),
            "from_52w_high_pct": round((closes[-1] / max(closes[-252:]) - 1) * 100, 1),
            "from_52w_low_pct": round((closes[-1] / min(closes[-252:]) - 1) * 100, 1)}


def evaluate(e: Dict, mcap_eok: Optional[float], vc: Dict, dilution: bool = False,
             pf: Optional[Dict] = None) -> Dict:
    """1단계 판정. e = expected_earnings(), pf = price_features()(없으면 급등·유동성 검사 생략)."""
    fails: List[str] = []
    debt = e.get("debt_ratio")
    if debt is None or debt > vc["max_debt_ratio"]:
        fails.append(f"부채비율 {debt if debt is not None else '?'}% > {vc['max_debt_ratio']}%")
    exp_op, base = e.get("exp_op"), e.get("growth_base")
    growth_ok = exp_op is not None and exp_op > 0 and (
        base is None or base <= 0 or exp_op > base * (1 + vc["min_op_growth_pct"] / 100))
    if not growth_ok:
        fails.append(f"영업이익 성장 전망 없음({e.get('growth_source', '데이터 없음')}: {base} → {exp_op})")
    dil_pct = vc["assumed_dilution_pct"] if dilution else 0
    fd_mcap = mcap_eok * (1 + dil_pct / 100) if mcap_eok else None
    exp_ni = e.get("exp_ni")
    fd_per = round(fd_mcap / exp_ni, 2) if fd_mcap and exp_ni and exp_ni > 0 else None
    if fd_per is None or not vc["min_fd_per"] <= fd_per <= vc["max_fd_per"]:
        fails.append(f"FD PER {fd_per if fd_per is not None else '적자/계산 불가'} (기준 {vc['min_fd_per']}~{vc['max_fd_per']})")
    ni_op = e.get("ni_op")
    ni_to_op = round(exp_ni / ni_op, 2) if exp_ni and ni_op and ni_op > 0 else None
    if exp_ni and exp_ni > 0 and ni_op is not None and (ni_op <= 0 or ni_to_op > vc["max_ni_to_op"]):
        fails.append(f"일회성 이익 의심(순이익 {exp_ni:,.0f}억 / 영업이익 {ni_op if ni_op is not None else '?'}억"
                     f" > {vc['max_ni_to_op']}배)")
    if mcap_eok is not None and mcap_eok < vc["min_mcap_eok"]:
        fails.append(f"시총 {mcap_eok:,.0f}억 < {vc['min_mcap_eok']:,}억")
    if pf:
        if pf["avg_value_20d"] < vc["min_avg_value_20d"]:
            fails.append(f"거래대금 {pf['avg_value_20d'] / 1e8:.1f}억 < {vc['min_avg_value_20d'] / 1e8:.0f}억")
        if (pf["ret_3m_pct"] or 0) > vc["max_ret_3m_pct"] or (pf["ext_sma200_pct"] or 0) > vc["max_ext_sma200_pct"]:
            fails.append(f"급등 주의(3개월 {pf['ret_3m_pct']}%, 200일선 이격 {pf['ext_sma200_pct']}%)")
    upside = round((vc["fair_per"] / fd_per - 1) * 100, 1) if fd_per else None
    m = {"fd_per": fd_per, "fd_mcap_eok": round(fd_mcap) if fd_mcap else None, "dilution_pct": dil_pct,
         "debt_ratio": debt, "ni_to_op": ni_to_op, "op_growth_pct": e.get("op_growth_pct"), "roe": e.get("roe"), "upside_pct": upside,
         "exp_ni": exp_ni, "ni_source": e.get("ni_source"), "growth_source": e.get("growth_source"),
         **(pf or {})}
    return {"passed": not fails, "fails": fails, "metrics": m, "score": score(m, vc) if not fails else 0.0}


def score(m: Dict, vc: Dict) -> float:
    """100점: FD PER 40(낮을수록) + 이익 성장 30 + 재무 안정 15 + ROE 15."""
    lin = lambda x, lo, hi: max(0.0, min(1.0, (x - lo) / (hi - lo)))  # noqa: E731
    s = 40 * lin(vc["max_fd_per"] - (m["fd_per"] or vc["max_fd_per"]), 0, vc["max_fd_per"] - 4)
    s += 30 * lin(m["op_growth_pct"] if m["op_growth_pct"] is not None else 10, 0, 50)
    s += 15 * lin(vc["max_debt_ratio"] - (m["debt_ratio"] or vc["max_debt_ratio"]), 0, vc["max_debt_ratio"] - 30)
    s += 15 * lin(m["roe"] or 0, 0, 15)
    return round(s, 1)


# ----------------------------------------------------- 분할매수·매도 판정
def tranche_plan(price: float, equity: float, vc: Dict, done: int = 0, start: Optional[date] = None) -> Dict:
    """종목당 목표 금액 = 계좌 ÷ max_positions, 이를 tranches 회로 나눠 tranche_gap_days 간격으로 산다.
    하락했다고 회차 금액을 늘리지 않는다(물타기 금지 — "최저점이라 왕창 사는 건 위험")."""
    target = equity / vc["max_positions"]
    per = target / vc["tranches"]
    start = start or date.today()
    sched = [{"n": i + 1, "date": (start + timedelta(days=vc["tranche_gap_days"] * (i - done))).isoformat(),
              "amount": round(per), "qty_at_now": int(per // price) if price else 0}
             for i in range(done, vc["tranches"])]
    return {"target_amount": round(target), "per_tranche": round(per), "schedule": sched}


def sell_check(avg_cost: float, price: float, fd_per: Optional[float], held_days: int, vc: Dict,
               thesis_broken: bool = False) -> Tuple[Optional[str], str]:
    """(사유 코드 | None, 설명). 손절은 없다 — 가격이 아니라 근거가 틀렸을 때 판다."""
    ret = (price / avg_cost - 1) * 100
    if ret >= vc["target_return_pct"]:
        return "TARGET", f"수익률 {ret:.1f}% ≥ 목표 {vc['target_return_pct']}%"
    if fd_per is not None and fd_per >= vc["fair_per"]:
        return "OVERVALUED", f"FD PER {fd_per} ≥ 적정 {vc['fair_per']} (가치 대비 비싸짐)"
    if thesis_broken:
        return "THESIS", "1단계 조건(부채비율·이익 성장) 훼손"
    if held_days >= vc["max_hold_days"]:
        return "TIME", f"{held_days}일 보유, 목표 미달 → 재검토"
    return None, f"수익률 {ret:.1f}%, 보유 {held_days}일"


# --------------------------------------------------------------- 스크리너
class ValueScreener:
    def __init__(self, cfg: Dict, out_dir: Path, log=print):
        self.cfg, self.vc, self.out_dir, self.log = cfg, vcfg(cfg), out_dir, log

    def inspect(self, item: Dict, full: bool = True) -> Dict:
        """한 종목의 1단계 결과. full=False 면 연간·시세만으로 빠르게(사전 거르기용)."""
        code = item["symbol"]
        q = fd.quote(code)
        ann = fd.annual(code)
        qtr = fd.quarter(code) if full else []
        e = expected_earnings(ann, qtr)
        dil_events, pf = [], None
        if full:
            since = (date.today() - timedelta(days=365)).isoformat()
            dil_events = fd.dilution_events(fd.disclosures(code), since)
            c = market.daily(code, item.get("yahoo"))
            pf = price_features(c) if len(c) >= 200 else None
        r = evaluate(e, q.get("mcap_eok"), self.vc, bool(dil_events), pf)
        return {"symbol": code, "name": item.get("name") or q.get("name") or code, "yahoo": item.get("yahoo"),
                "quote": q, "earnings": e, "annual": ann, "quarter": qtr, "dilution_events": dil_events, **r}

    def run(self) -> List[Dict]:
        """국내만 지원한다(재무·컨센서스가 네이버 국내 API 기준)."""
        vc = self.vc
        items = market.universe(vc["universe"])
        self.log(f"[가치] 유니버스 {len(items)}개 — 연간 재무·시세 수집…")

        def quick(it):
            try:
                return self.inspect(it, full=False)
            except Exception as ex:  # noqa: BLE001
                return {"symbol": it["symbol"], "error": str(ex), "passed": False, "fails": [str(ex)]}

        with ThreadPoolExecutor(max_workers=vc["workers"]) as ex:
            first = list(ex.map(quick, items))
        by_sym = {it["symbol"]: it for it in items}
        # 사전 거르기: 희석·급등·분기 데이터를 빼고 봐서 통과한 종목만 정밀 검사(희석은 FD PER 를 올리기만 하므로 손실 없음)
        pre = [r for r in first if _worth_full(r)]
        self.log(f"[가치] 1차 통과 {len(pre)}개 / 오류 {sum(1 for r in first if 'error' in r)}개 — 분기·공시·일봉 확인…")

        def full(r):
            try:
                return self.inspect(by_sym[r["symbol"]], full=True)
            except Exception as ex:  # noqa: BLE001
                return {**r, "passed": False, "fails": [f"정밀 검사 실패: {ex}"]}

        with ThreadPoolExecutor(max_workers=vc["workers"]) as ex:
            done = list(ex.map(full, pre))
        passed = sorted((r for r in done if r["passed"]), key=lambda r: r["score"], reverse=True)
        picks = passed[:vc["keep_top"]]
        for i, r in enumerate(picks):
            r["rank"] = i + 1
        pre_syms = {r["symbol"] for r in pre}
        stats = {"universe": len(items), "pre": len(pre), "passed": len(passed), "kept": len(picks),
                 "fail_reasons": _count_reasons([r for r in first if r["symbol"] not in pre_syms] + done)}
        self.out_dir.mkdir(parents=True, exist_ok=True)
        f = self.out_dir / f"screen-{date.today().isoformat()}-kr.json"
        f.write_text(json.dumps({"date": date.today().isoformat(), "stats": stats, "picks": picks},
                                ensure_ascii=False, indent=1), encoding="utf-8")
        self.log(f"[가치] 통과 {len(passed)}개 중 상위 {len(picks)}개 → {f}  탈락 사유: {stats['fail_reasons']}")
        return picks


def _worth_full(r: Dict) -> bool:
    """사전 결과로 정밀 검사할 가치가 있는지. 부채비율·시총 탈락은 분기 데이터로 바뀌지 않으니 확정 탈락.
    성장·FD PER 은 컨센서스가 없으면 분기 데이터(최근 4분기 합, 전년 동기 대비)로 달라질 수 있어 여유를 둔다."""
    if "error" in r:
        return False
    if r["passed"]:
        return True
    if any(f.startswith(("부채비율", "시총")) for f in r["fails"]):
        return False
    m = r["metrics"]
    if any(f.startswith("FD PER") for f in r["fails"]):
        if (m["ni_source"] or "").startswith("컨센서스"):
            return False  # 컨센서스 순이익은 정밀 검사에서도 같고, 희석은 FD PER 을 올리기만 한다
    if any(f.startswith("영업이익") for f in r["fails"]) and (m["growth_source"] or "").startswith("컨센서스"):
        return False
    return True  # 컨센서스가 없어 분기 데이터로 다시 볼 여지가 있음


REASONS = [("부채비율", "부채비율"), ("영업이익", "영업이익성장"), ("FD PER", "FD PER"), ("일회성", "일회성이익"),
           ("시총", "시총"), ("거래대금", "거래대금"), ("급등", "급등")]


def _count_reasons(rows: List[Dict]) -> Dict[str, int]:
    out: Dict[str, int] = {}
    for r in rows:
        for x in r.get("fails") or []:
            k = next((v for p, v in REASONS if x.startswith(p)), x.split(" ")[0])
            out[k] = out.get(k, 0) + 1
    return out


def latest_screen(out_dir: Path) -> Optional[Dict]:
    files = sorted(out_dir.glob("screen-*-kr.json"))
    return json.loads(files[-1].read_text(encoding="utf-8")) if files else None


# ------------------------------------------------------- 2·3단계: Claude
def _table(rows: List[Dict], keys: List[Tuple[str, str]]) -> str:
    head = "| 기간 | " + " | ".join(k for _, k in keys) + " |\n|---|" + "---:|" * len(keys) + "\n"
    body = ""
    for r in rows:
        label = r["period"][:4] + "." + r["period"][4:] + (" (E)" if r["consensus"] else "")
        cells = [("-" if r.get(k) is None else f"{r[k]:,.2f}".rstrip("0").rstrip(".")) for k, _ in keys]
        body += f"| {label} | " + " | ".join(cells) + " |\n"
    return head + body


def prompt_values(r: Dict, vc: Dict, equity: float, avg_cost: Optional[float] = None, tranches_done: int = 0,
                  first_buy: Optional[str] = None, notes: str = "") -> Dict[str, str]:
    m, q, e = r["metrics"], r["quote"], r["earnings"]
    price = q.get("price") or m.get("close") or 0
    plan = tranche_plan(price, equity, vc, tranches_done)
    if avg_cost:
        held = (date.today() - date.fromisoformat(first_buy)).days if first_buy else 0
        code, why = sell_check(avg_cost, price, m["fd_per"], held, vc, thesis_broken=not r["passed"])
        position = (f"보유 중 — 평균단가 {avg_cost:,.0f}, 분할 {tranches_done}/{vc['tranches']}회 완료, "
                    f"{why}. 코드 매도 판정: {code or '없음'}")
    else:
        position = "미보유"
    screen = "통과" if r["passed"] else "미통과 — " + "; ".join(r["fails"])
    pf = "" if m.get("ret_3m_pct") is None else (
        f"3개월 수익률 {m['ret_3m_pct']}%, 200일선 이격 {m['ext_sma200_pct']}%, 52주 고점 대비 {m['from_52w_high_pct']}%, "
        f"52주 저점 대비 +{m['from_52w_low_pct']}%, 20일 평균 거래대금 {m['avg_value_20d'] / 1e8:,.1f}억원")
    keys = [("revenue", "매출"), ("op", "영업이익"), ("ni", "순이익"), ("ni_ctrl", "지배순이익"), ("op_margin", "영업이익률%"),
            ("roe", "ROE%"), ("debt_ratio", "부채비율%"), ("eps", "EPS"), ("per", "PER"), ("pbr", "PBR"), ("dps", "주당배당")]
    discl = "\n".join(f"- {d['date']} {d['title']}" for d in fd.disclosures(r["symbol"])[:30]) or "없음"
    dil = "\n".join(f"- {d['date']} {d['title']}" for d in r["dilution_events"]) or "최근 1년 희석 요인 공시 없음"
    return {
        "as_of": date.today().isoformat(), "symbol": r["symbol"], "name": r["name"],
        "quote": (f"현재가 {price:,.0f}원, 시가총액 {q.get('mcap_eok') or 0:,.0f}억원, PER {q.get('per')}, "
                  f"추정PER {q.get('cns_per')}, PBR {q.get('pbr')}, 배당수익률 {q.get('div_yield')}%"),
        "screen": screen,
        "metrics": (f"FD PER {m['fd_per']} (희석 시총 {m['fd_mcap_eok'] or 0:,}억 = 시총 × (1+{m['dilution_pct']}%) ÷ "
                    f"예상 순이익 {m['exp_ni'] or 0:,.0f}억 [{m['ni_source']}])\n"
                    f"부채비율 {m['debt_ratio']}% · 영업이익 성장 {m['op_growth_pct']}% [{m['growth_source']}] · ROE {m['roe']}%\n"
                    f"적정 PER {vc['fair_per']} 가정 시 상승 여력 {m['upside_pct']}% · 1단계 점수 {r['score']}"),
        "price": pf or "일봉 없음",
        "annual": _table(r["annual"], keys), "quarter": _table(r["quarter"], keys) if r["quarter"] else "없음",
        "dilution": dil, "disclosures": discl, "position": position,
        "plan": (f"종목당 목표 {plan['target_amount']:,}원(계좌 {equity:,.0f} ÷ {vc['max_positions']}), "
                 f"{vc['tranches']}회 분할 × 회당 {plan['per_tranche']:,}원, 간격 {vc['tranche_gap_days']}일\n"
                 + "\n".join(f"- {s['n']}회차 {s['date']} {s['amount']:,}원 (현재가 기준 {s['qty_at_now']}주)"
                             for s in plan["schedule"])),
        "rules": (f"목표 수익률 {vc['target_return_pct']}% 도달 시 매도, FD PER {vc['fair_per']} 이상이면 비싸짐, "
                  f"최대 보유 {vc['max_hold_days']}일 후 재검토, 손절 없음(근거 훼손 시 매도)"),
        "notes": notes or "없음",
    }


def analyze(cfg: Dict, item: Dict, report_dir: Path, avg_cost: Optional[float] = None, tranches_done: int = 0,
            first_buy: Optional[str] = None, notes: str = "", log=print) -> Dict:
    vc = vcfg(cfg)
    r = ValueScreener(cfg, report_dir, log).inspect(item, full=True)
    values = prompt_values(r, vc, float(cfg["account_equity_krw"]), avg_cost, tranches_done, first_buy, notes)
    out = llm.ask("value_investor_ko.md", values, cfg["llm"].get("model", ""), cfg["llm"]["timeout_sec"])
    report_dir.mkdir(parents=True, exist_ok=True)
    f = report_dir / f"{date.today().isoformat()}-{r['symbol']}.md"
    f.write_text(render_report(r, values, out), encoding="utf-8")
    out["_report"], out["_name"] = str(f), r["name"]
    return out


def render_report(r: Dict, v: Dict, out: Dict) -> str:
    li = lambda xs: "\n".join(f"- {x}" for x in (xs or [])) or "- 없음"  # noqa: E731
    return f"""# 가치투자 분석 — {r['name']} ({r['symbol']}) · {v['as_of']}

**판단: {out.get('verdict')}** (확신도 {out.get('confidence')}) · 1단계 {v['screen']}

{out.get('summary', '')}

## 1단계 숫자
{v['quote']}

{v['metrics']}

## 2단계 조사
**사업·해자**: {out.get('business', '')}

**이익 전망 근거**: {out.get('earnings_view', '')}

**적정가치**: {json.dumps(out.get('valuation', {}), ensure_ascii=False)}

**희석 점검**: {out.get('dilution_check', '')}

### 투자 근거
{li(out.get('thesis'))}

### 틀릴 수 있는 이유
{li(out.get('risks'))}

### 판단이 바뀌는 조건
{li(out.get('invalidation'))}

## 3단계 확인할 것 (IR·현업)
{li(out.get('ir_questions'))}

## 매수·매도 계획
{v['plan']}

{out.get('action_plan', '')}

매도 기준: {v['rules']}
"""
