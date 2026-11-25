"""장 마감 후 복기.

오늘의 판단 근거 + 포지션 사건 + 과거 판단의 사후 결과를 모아 복기 프롬프트로 Claude 에 묻고,
결과를 DB(reviews, lessons)와 reviews/<날짜>-<시장>-<모드>.md 로 남긴다.
교훈은 다음 판단 프롬프트에 자동으로 들어가고, 지침 변경 제안은 사람이 보고 rules/*.md 에 반영한다.
"""
from __future__ import annotations

import json
from datetime import date, timedelta
from pathlib import Path
from typing import Dict, List, Optional

from . import data, indicators, llm, portfolio, regime, rules
from .journal import Journal

REVIEWS_DIR = Path(__file__).resolve().parent.parent / "reviews"


class Reviewer:
    def __init__(self, cfg: Dict, journal: Journal, mode: str, log=print):
        self.cfg = cfg
        self.j = journal
        self.mode = mode
        self.log = log
        self._candles: Dict[str, List[Dict]] = {}

    def candles(self, it: Dict) -> List[Dict]:
        if it["symbol"] not in self._candles:
            self._candles[it["symbol"]] = data.fetch_daily(it["symbol"], it["market"], self.cfg["data"]["source"],
                                                           yahoo=it.get("yahoo") or None)
        return self._candles[it["symbol"]]

    def run(self, market: str, as_of: Optional[str] = None, force: bool = False) -> Optional[Path]:
        idx_c = data.fetch_daily(self.cfg["index"][market], market, source="yahoo")
        as_of = as_of or idx_c[-1]["date"]
        if not force and self.j.reviewed(as_of, market, self.mode):
            self.log(f"[복기] {as_of} {market} 이미 완료 → 생략(--force 로 다시)")
            return None
        items = self._items(market)
        symbols = [i["symbol"] for i in items]
        today = self.j.decisions_on(self.mode, as_of, symbols)
        events = self.j.events_on(self.mode, as_of, symbols)
        values = {
            "as_of": as_of, "market": market.upper(), "mode": self.mode,
            "index_summary": indicators.fmt(indicators.summarize(idx_c)),
            "today_decisions": _fmt_decisions(today) or "오늘 기록된 판단 없음",
            "today_events": "\n".join(f"- {e['symbol']} {e['event']} {e['price'] or ''} {e['detail']}" for e in events)
                            or "없음",
            "open_positions": self._open_text(items) or "없음",
            "past_outcomes": self._past_outcomes(items, as_of) or "없음",
            "closed_stats": self._closed_stats(as_of, symbols),
            "rules_summary": self._rules_summary(items),
            "existing_lessons": self._lessons(symbols),
            "discovery_outcomes": self._discovery_outcomes(market, as_of),
            "portfolio": self._portfolio(idx_c),
        }
        self.log(f"[복기] {as_of} {market} 판단 {len(today)}건 · 사건 {len(events)}건 → Claude 복기 중…")
        rv = llm.ask(llm.REVIEW_PROMPT, values, self.cfg["llm"].get("model", ""), self.cfg["llm"]["timeout_sec"])
        md_path = REVIEWS_DIR / f"{as_of}-{market}-{self.mode}.md"
        rid = self.j.add_review(as_of, market, self.mode, rv.get("summary", ""), rv, str(md_path), rv.get("_cost_usd"))
        for les in rv.get("lessons") or []:
            if les.get("lesson"):
                self.j.add_lesson(as_of, str(les.get("symbol") or "_common"), les["lesson"], rid)
        REVIEWS_DIR.mkdir(parents=True, exist_ok=True)
        md_path.write_text(_markdown(as_of, market, self.mode, rv, today, values), encoding="utf-8")
        self.log(f"[복기] 요약: {rv.get('summary', '')}")
        self.log(f"[복기] 교훈 {len(rv.get('lessons') or [])}건 · 지침 제안 {len(rv.get('rule_suggestions') or [])}건 → {md_path}")
        return md_path

    # ------------------------------------------------------------ 자료 모으기
    def _items(self, market: str) -> List[Dict]:
        items = [i for i in self.cfg["watchlist"] if i["market"] == market]
        have = {i["symbol"] for i in items}
        for p in self.j.active(self.mode):
            if p["market"] == market and p["symbol"] not in have:
                items.append({"symbol": p["symbol"], "market": market})
                have.add(p["symbol"])
        return items

    def _open_text(self, items: List[Dict]) -> str:
        lines = []
        bym = {i["symbol"]: i for i in items}
        for p in self.j.active(self.mode):
            if p["symbol"] not in bym:
                continue
            close = self.candles(bym[p["symbol"]])[-1]["close"]
            if p["status"] == "OPEN":
                risk = p["fill_price"] - p["initial_stop"]
                r = (close - p["fill_price"]) / risk if risk > 0 else 0
                lines.append(f"- {p['symbol']} 보유 {p['qty']}주 체결 {p['fill_price']}({p['filled_as_of']}) 현재 {close:.4g} "
                             f"= {r:+.2f}R, 손절 {p['stop']}(최초 {p['initial_stop']}) 목표 {p['target']}")
            else:
                lines.append(f"- {p['symbol']} 진입 대기 {p['entry_type']} @ {p['entry_price']} (현재 {close:.4g})")
        return "\n".join(lines)

    def _past_outcomes(self, items: List[Dict], as_of: str) -> str:
        start = (date.fromisoformat(as_of) - timedelta(days=30)).isoformat()
        rows = self.j.decisions_between(self.mode, start, as_of, [i["symbol"] for i in items])
        bym = {i["symbol"]: i for i in items}
        lines = []
        for d in rows[-30:]:
            c = [x for x in self.candles(bym[d["symbol"]]) if x["date"] > d["as_of"]]
            base = d["close_price"]
            if not c or not base:
                continue
            hi, lo, last = max(x["high"] for x in c), min(x["low"] for x in c), c[-1]["close"]
            line = (f"- #{d['id']} {d['as_of']} {d['symbol']} {d['action']}→{d['final_action']} 당시 {base:.4g} | "
                    f"{len(c)}거래일 후 종가 {(last / base - 1) * 100:+.1f}%, 최고 {(hi / base - 1) * 100:+.1f}%, "
                    f"최저 {(lo / base - 1) * 100:+.1f}%")
            if d["stop_loss"] and d["target1"]:
                first = _first_touch(c, d["stop_loss"], d["target1"])
                line += f" | 제시한 손절 {d['stop_loss']}·목표 {d['target1']} 중 먼저 닿은 것: {first}"
            line += f" | 당시 근거: {(d['thesis'] or '')[:120]}"
            lines.append(line)
        return "\n".join(lines)

    def _portfolio(self, idx_c: List[Dict]) -> str:
        reg, desc = regime.classify(indicators.summarize(idx_c))
        snap = portfolio.snapshot(self.j, self.mode, self.cfg["account_equity_krw"],
                                  data.fetch_fx_usdkrw(self.cfg["fx_usdkrw_fallback"]))
        st = portfolio.streak(self.j, self.mode, self.cfg["cash"]["losing_streak"]["window"], self.cfg["cash"]["losing_streak"].get("reset_on", ""))
        pol = portfolio.policy(self.cfg, reg, st)
        rejected = self.j.db.execute(
            "SELECT COUNT(*) FROM decisions WHERE mode=? AND final_action='REJECTED' AND as_of>=date(?, '-30 day') "
            "AND (reject_reasons LIKE '%현금%' OR reject_reasons LIKE '%위험여유%' OR reject_reasons LIKE '%위험이 남은%')",
            (self.mode, idx_c[-1]["date"])).fetchone()[0]
        return (f"{portfolio.describe(snap, pol)}\n- 국면 근거: {desc}\n"
                f"- 최근 {st['n']}건 청산 합계 {st['sum_r']:+.2f}R, 연속 손실 {st['consecutive_losses']}건\n"
                f"- 최근 30일 현금·위험 한도로 거절된 BUY: {rejected}건 (4번 자료에서 그 종목의 사후 결과 확인)")

    def _discovery_outcomes(self, market: str, as_of: str) -> str:
        """지난 30일 발굴 후보의 사후 성과(스크리너 자체의 품질 점검용)."""
        start = (date.fromisoformat(as_of) - timedelta(days=30)).isoformat()
        rows = self.j.screens_between(market, start, as_of)
        if not rows:
            return "발굴 기록 없음"
        stats: Dict[str, List] = {}
        lines = []
        for r in rows:
            try:
                c = [x for x in self.candles({"symbol": r["symbol"], "market": market, "yahoo": r["yahoo"]})
                     if x["date"] > r["as_of"]]
            except Exception:  # noqa: BLE001
                continue
            base = json.loads(r["metrics_json"])["close"]
            if not c:
                continue
            fwd = (c[-1]["close"] / base - 1) * 100
            hit = _first_touch(c, base * 0.95, base * 1.08)  # +8% 가 -5% 보다 먼저인가
            stats.setdefault(r["setup"], []).append((fwd, hit.startswith("목표"), hit.startswith("손절")))
            if len(lines) < 15:
                lines.append(f"- {r['as_of']} {r['rank']}위 {r['symbol']} {r['setup']} 점수 {r['score']} "
                             f"{'(LLM 대상)' if r['to_llm'] else ''} → {len(c)}거래일 {fwd:+.1f}%, +8%/-5% 중 먼저: {hit}")
        head = []
        for k, v in stats.items():
            n = len(v)
            head.append(f"{k}: {n}건, 평균 {sum(x[0] for x in v) / n:+.1f}%, +8% 먼저 {sum(x[1] for x in v)}건, "
                        f"-5% 먼저 {sum(x[2] for x in v)}건")
        return "\n".join(["셋업별 요약: " + " / ".join(head)] + lines)

    def _closed_stats(self, as_of: str, symbols: List[str]) -> str:
        since = (date.fromisoformat(as_of) - timedelta(days=30)).isoformat()
        rs = [p for p in self.j.closed(self.mode, since) if p["symbol"] in symbols]
        if not rs:
            return "청산 없음"
        r = [p["r_multiple"] or 0 for p in rs]
        lines = [f"{len(r)}건, 승률 {sum(1 for x in r if x > 0) / len(r) * 100:.0f}%, 평균 {sum(r) / len(r):+.2f}R, 합계 {sum(r):+.2f}R"]
        lines += [f"- {p['closed_as_of']} {p['symbol']} {p['exit_reason']} {p['r_multiple']:+.2f}R" for p in rs[-10:]]
        return "\n".join(lines)

    def _rules_summary(self, items: List[Dict]) -> str:
        out, seen_market = [], False
        for it in items:
            rl = rules.load(it, self.cfg)
            text = rl["text"]
            if seen_market:  # 공통·시장 지침은 첫 종목에서 한 번만
                text = "\n".join(p for p in text.split("\n\n### ") if p.lstrip("# ").startswith("종목(")) or "(종목 지침 없음)"
            seen_market = True
            out.append(f"#### {it['symbol']}\n{text[:1500]}")
        return "\n\n".join(out)

    def _lessons(self, symbols: List[str]) -> str:
        rows = []
        for s in symbols + ["_common"]:
            rows += [f"- [{r['as_of']}] {s}: {r['lesson']}" for r in self.j.lessons(s, 10)]
        return "\n".join(rows) or "없음"


def _target_path(t) -> str:
    return {"discovery": "config.json → discovery (docs/discovery_strategy.md)",
            "cash": "config.json → cash (docs/cash_policy.md)"}.get(t, f"rules/{t}.md")


def _first_touch(c: List[Dict], stop: float, target: float) -> str:
    for x in c:
        if x["low"] <= stop:
            return f"손절({x['date']})"
        if x["high"] >= target:
            return f"목표({x['date']})"
    return "아직 없음"


def _fmt_decisions(rows) -> str:
    out = []
    for d in rows:
        risks = ", ".join(json.loads(d["risks"] or "[]"))
        rej = ", ".join(json.loads(d["reject_reasons"] or "[]"))
        out.append(
            f"- #{d['id']} {d['symbol']} [{d['source']}] {d['action']}→{d['final_action']} "
            f"셋업 {d['setup'] or '-'} 확신 {d['confidence'] if d['confidence'] is not None else '-'} 종가 {d['close_price']}\n"
            f"  진입 {d['entry_price'] or '-'} 손절 {d['stop_loss'] or '-'} 목표 {d['target1'] or '-'}\n"
            f"  근거: {d['thesis'] or '-'}\n  반론: {risks or '-'}\n  무효화: {d['invalidation'] or '-'}"
            + (f"\n  거절 사유: {rej}" if rej else "") + (f"\n  실행: {d['execution_msg']}" if d["execution_msg"] else ""))
    return "\n".join(out)


def _markdown(as_of: str, market: str, mode: str, rv: Dict, today, values: Dict) -> str:
    L = [f"# 복기 {as_of} · {market.upper()} · {mode}", "", f"**요약** {rv.get('summary', '')}", "",
         f"**시장** {rv.get('market_note', '')}", "", "## 오늘의 판단", "",
         "| # | 종목 | 출처 | 신호→결과 | 근거 |", "|---|---|---|---|---|"]
    for d in today:
        L.append(f"| {d['id']} | {d['symbol']} | {d['source']} | {d['action']}→{d['final_action']} | "
                 f"{(d['thesis'] or '').replace('|', '/').replace(chr(10), ' ')[:160]} |")
    L += ["", "## 판단 평가", ""]
    for x in rv.get("decision_reviews") or []:
        L.append(f"- **#{x.get('decision_id')} {x.get('symbol')} — {x.get('verdict')}**: {x.get('why')}")
    L += ["", "## 교훈 (다음 판단 프롬프트에 자동 반영)", ""]
    L += [f"- `{x.get('symbol')}` {x.get('lesson')}" for x in rv.get("lessons") or []] or ["- 없음"]
    L += ["", "## 지침 변경 제안 (검토 후 rules/*.md 에 직접 반영)", ""]
    L += [f"- [ ] `{_target_path(x.get('target'))}` ← {x.get('suggestion')}  \n  근거: {x.get('reason')}"
          for x in rv.get("rule_suggestions") or []] or ["- 없음"]
    L += ["", "## 다음 거래일 관찰", ""] + [f"- {w}" for w in rv.get("watch_next") or []]
    L += ["", "## 보유·대기", "", values["open_positions"], "", "## 최근 30일 청산", "", values["closed_stats"], "",
          f"<sub>복기 비용 ${rv.get('_cost_usd') or 0:.3f}</sub>", ""]
    return "\n".join(L)
