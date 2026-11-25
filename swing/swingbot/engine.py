"""판단 엔진. 모드(모의/미리보기/실거래)를 모른다 — 주입받은 Broker 에만 의존한다.

한 종목 처리 순서
  1. broker.sync      : 지난 실행 이후 체결·손절·익절 반영
  2. 규칙 로드         : 공통·시장·종목 지침(.md) + 수치 덮어쓰기
  3. 1차 필터          : 추세 점수 미달이면 LLM 생략(SKIP 으로 근거 기록)
  4. LLM 판단          : 지침·교훈을 넣은 프롬프트 → JSON
  5. 보유 중이면 관리(유지·손절 상향·청산), 아니면 리스크 게이트 → 진입
  6. 모든 판단과 결과를 decisions 테이블에 근거와 함께 기록
"""
from __future__ import annotations

from typing import Dict, List, Optional

from . import data, indicators, llm, portfolio, regime, risk, rules
from .brokers import Broker
from .journal import Journal


class Engine:
    def __init__(self, cfg: Dict, journal: Journal, broker: Broker, log=print):
        self.cfg = cfg
        self.j = journal
        self.broker = broker
        self.log = log
        self._index: Dict[str, Dict] = {}
        self._fx: Optional[float] = None

    # ------------------------------------------------------------ 공통 데이터
    def index(self, market: str) -> Dict:
        if market not in self._index:
            sym = self.cfg["index"].get(market)
            try:
                self._index[market] = indicators.summarize(data.fetch_daily(sym, market, source="yahoo"))
            except Exception as e:  # noqa: BLE001
                self._index[market] = {"error": str(e)}
        return self._index[market]

    def cash_state(self, market: str, cfg: Dict) -> Dict:
        """현재 포트폴리오 상태와 이 시장 국면의 현금 정책."""
        reg, reg_desc = regime.classify(self.index(market))
        snap = portfolio.snapshot(self.j, self.broker.name, cfg["account_equity_krw"], self.fx())
        st = portfolio.streak(self.j, self.broker.name, cfg["cash"]["losing_streak"]["window"], cfg["cash"]["losing_streak"].get("reset_on", ""))
        pol = portfolio.policy(cfg, reg, st)
        return {"snap": snap, "policy": pol, "room": portfolio.room(snap, pol),
                "text": f"{portfolio.describe(snap, pol)}\n- 국면 근거: {reg_desc}"}

    def fx(self) -> float:
        if self._fx is None:
            self._fx = data.fetch_fx_usdkrw(self.cfg["fx_usdkrw_fallback"])
        return self._fx

    def analyze(self, item: Dict) -> Dict:
        candles = data.fetch_daily(item["symbol"], item["market"], self.cfg["data"]["source"], yahoo=item.get("yahoo"))
        ind = indicators.summarize(candles)
        ix = self.index(item["market"])
        rs = bool(ind.get("ret_3m") is not None and ix.get("ret_3m") is not None and ind["ret_3m"] > ix["ret_3m"])
        ind["rs_beats_index_3m"] = rs
        ind["trend_template_score_calc"] = ind["trend_template_partial"] + int(rs)
        return {"candles": candles, "ind": ind}

    # ---------------------------------------------------------------- 실행
    def run(self, items: List[Dict], force: bool = False) -> None:
        self.log(f"모드={self.broker.name} 종목={len(items)}")
        self.broker.begin_run()
        for it in items:
            try:
                self.run_one(it, force)
            except Exception as e:  # noqa: BLE001 - 한 종목 실패가 전체를 멈추지 않게
                self.log(f"- {it['symbol']}: 오류 {e}")

    def run_one(self, it: Dict, force: bool = False) -> None:
        sym, mode = it["symbol"], self.broker.name
        a = self.analyze(it)
        ind, candles = a["ind"], a["candles"]
        as_of = candles[-1]["date"]

        for ev in self.broker.sync(it, candles):
            self.log(f"  · {ev}")

        rl = rules.load(it, self.cfg)
        cfg = rl["cfg"]
        base = dict(as_of=as_of, mode=mode, item=it, ind=ind, rules_digest=rl["digest"])

        if not rl["enabled"]:
            self.j.log_decision(**base, source="rule", d={"action": "SKIP", "thesis": "종목 지침 enabled: false"},
                                final_action="SKIP")
            self.log(f"- {sym}: 지침에서 비활성화됨")
            return
        if not force and self.j.decided(mode, sym, as_of):
            self.log(f"- {sym}: {as_of} 일봉 판단 이미 있음 → 생략(--force 로 다시)")
            return

        active = self.j.active(mode, sym)
        pos = next((p for p in active if p["status"] == "OPEN"), None)
        if any(p["status"] == "PENDING" for p in active):
            self.j.log_decision(**base, source="rule", d={"action": "SKIP", "thesis": "진입 대기 주문이 있어 판단 보류"},
                                final_action="SKIP")
            self.log(f"- {sym}: 진입 대기 주문 있음 → 판단 보류")
            return
        need = cfg["screen"]["min_trend_score_to_ask_llm"]
        if pos is None and ind["trend_template_score_calc"] < need:
            self.j.log_decision(**base, source="screen", final_action="SKIP", d={
                "action": "SKIP", "trend_template_score": ind["trend_template_score_calc"],
                "thesis": f"1차 필터: 추세 점수 {ind['trend_template_score_calc']} < {need} (LLM 생략)"})
            self.log(f"- {sym}: 추세 점수 {ind['trend_template_score_calc']} → LLM 생략")
            return

        values = {
            "as_of": as_of, "market": it["market"].upper(),
            "index_summary": indicators.fmt(self.index(it["market"])),
            "symbol": sym, "name": it.get("name", sym),
            "position": _position_text(pos),
            "indicator_summary": indicators.fmt(ind),
            "recent_candles": _candles_text(candles[-cfg["llm"]["candles_in_prompt"]:]),
            "notes": it.get("notes", "없음"),
            "rules": rl["text"],
            "lessons": self._lessons_text(sym),
            "portfolio": self.cash_state(it["market"], cfg)["text"],
        }
        d = llm.decide(values, cfg["llm"].get("model", ""), cfg["llm"]["timeout_sec"])
        if pos is not None:
            self._manage(pos, d, base, ind, it, as_of)
        else:
            self._enter(d, base, ind, it, cfg, as_of)

    # ------------------------------------------------------------ 신규 진입
    def _enter(self, d: Dict, base: Dict, ind: Dict, it: Dict, cfg: Dict, as_of: str) -> None:
        sym, mode = it["symbol"], self.broker.name
        cs = self.cash_state(it["market"], cfg)  # 같은 실행에서 앞 종목이 진입했을 수 있어 매번 다시 계산
        ctx = {"equity_krw": cfg["account_equity_krw"], "fx_usdkrw": self.fx(),
               "open_positions": len(self.j.active(mode)), "entries_today": self.j.entries_on(as_of, mode),
               "holding": False, "cash_policy": cs["policy"], "room": cs["room"], "snapshot": cs["snap"]}
        ok, reasons, plan = risk.check_entry(d, ind, it, cfg, ctx)
        action = d.get("action")
        if action != "BUY":
            # 미보유 상태의 HOLD·SELL·TIGHTEN_STOP 은 모두 "아무것도 안 함" = HOLD
            self.j.log_decision(**base, source="llm", d=d, final_action="HOLD")
            self.log(f"- {sym}: {action} — {_short(d.get('thesis'))}")
            return
        if not ok:
            self.j.log_decision(**base, source="llm", d=d, final_action="REJECTED", reasons=reasons)
            self.log(f"- {sym}: BUY 신호 → 리스크 게이트 거절 ({'; '.join(reasons)})")
            return
        did = self.j.log_decision(**base, source="llm", d=d, final_action="BUY")
        res = self.broker.place_entry(plan, did, as_of)
        sz = plan["sizing"]
        sizing = (f"수량 {plan['qty']}주 = '{sz['binding']}' 한도 ({', '.join(f'{k} {v}주' for k, v in sz['caps'].items())}, "
                  f"국면 {sz['regime']} 위험배수 ×{sz['risk_mult']}) · 진입 전 현금 {cs['snap']['cash_pct']:.1f}%")
        self.j.set_decision_result(did, "BUY" if res.ok else "FAILED", f"{res.message} | {sizing}", res.position_id)
        self.log(f"- {sym}: BUY {plan['entry_type']} {plan['qty']}주 @ {plan['price']} 손절 {plan['stop']} "
                 f"목표 {plan['target']} R:R {plan['rr']} → {res.message}")
        self.log(f"    근거: {_short(d.get('thesis'), 200)}")
        self.log(f"    수량: {sizing}")

    # ------------------------------------------------------------ 보유 관리
    def _manage(self, pos, d: Dict, base: Dict, ind: Dict, it: Dict, as_of: str) -> None:
        sym = it["symbol"]
        action = d.get("action")
        if action == "SELL":
            did = self.j.log_decision(**base, source="llm", d=d, final_action="SELL", position_id=pos["id"])
            res = self.broker.close_position(pos, ind["close"], "LLM_SELL", did, as_of)
            self.j.set_decision_result(did, "SELL" if res.ok else "FAILED", res.message, pos["id"])
            self.log(f"- {sym}: SELL → {res.message}\n    근거: {_short(d.get('thesis'), 200)}")
            return
        if action == "TIGHTEN_STOP" and d.get("stop_loss"):
            new_stop = risk.round_tick(float(d["stop_loss"]), it["market"], "down")
            if pos["stop"] < new_stop < ind["close"]:
                did = self.j.log_decision(**base, source="llm", d=d, final_action="TIGHTEN_STOP", position_id=pos["id"])
                res = self.broker.update_stop(pos, new_stop, did, as_of)
                self.j.set_decision_result(did, "TIGHTEN_STOP" if res.ok else "FAILED", res.message, pos["id"])
                self.log(f"- {sym}: {res.message}")
                return
            reason = f"손절 상향 제안 {new_stop} 무효(기존 {pos['stop']} 이하이거나 현재가 {ind['close']} 이상)"
            self.j.log_decision(**base, source="llm", d=d, final_action="HOLD", reasons=[reason], position_id=pos["id"])
            self.log(f"- {sym}: {reason} → 유지")
            return
        reasons = ["보유 중 추가매수 금지(v1)"] if action == "BUY" else []
        self.j.log_decision(**base, source="llm", d=d, final_action="HOLD", reasons=reasons, position_id=pos["id"])
        self.log(f"- {sym}: 보유 유지 (손절 {pos['stop']}, 목표 {pos['target']}) — {_short(d.get('thesis'))}")

    def _lessons_text(self, symbol: str) -> str:
        rows = self.j.lessons(symbol, 5) + self.j.lessons("_common", 3)
        return "\n".join(f"- [{r['as_of']}] {r['lesson']}" for r in rows) or "없음"


def _position_text(pos) -> str:
    if pos is None:
        return "미보유"
    return (f"보유 중: {pos['qty']}주, 체결가 {pos['fill_price']}, 최초 손절가 {pos['initial_stop']}, "
            f"현재 손절가 {pos['stop']}, 목표가 {pos['target']}, 체결일 {pos['filled_as_of']}")


def _candles_text(c: List[Dict]) -> str:
    rows = ["date,open,high,low,close,volume"]
    rows += [f"{x['date']},{x['open']:.6g},{x['high']:.6g},{x['low']:.6g},{x['close']:.6g},{int(x['volume'])}" for x in c]
    return "\n".join(rows)


def _short(s: Optional[str], n: int = 90) -> str:
    s = (s or "").replace("\n", " ")
    return s if len(s) <= n else s[:n] + "…"
