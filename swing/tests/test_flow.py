"""오프라인 흐름 테스트(네트워크·claude·tossctl 호출 없음).

  python3 -m unittest discover -s tests -v

같은 Engine 코드에 PaperBroker 와 TossBroker(live, tossctl 가짜) 를 각각 주입해 동작을 확인한다.
"""
from __future__ import annotations

import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from swingbot import data, engine, llm, review, rules, tossctl  # noqa: E402
from swingbot.brokers import make_broker  # noqa: E402
from swingbot.brokers.toss import TossBroker  # noqa: E402
from swingbot.journal import Journal  # noqa: E402

CFG = json.loads((ROOT / "config.example.json").read_text(encoding="utf-8"))


def uptrend(n: int, start: float = 50.0):
    """200일선 위 꾸준한 상승 추세 일봉(추세 점수 높게)."""
    out, p = [], start
    for i in range(n):
        p *= 1.004
        y, m, d = 2025 + i // 336, (i // 28) % 12 + 1, i % 28 + 1
        out.append({"date": f"{y:04d}-{m:02d}-{d:02d}", "open": p * 0.995, "high": p * 1.01,
                    "low": p * 0.99, "close": p, "volume": 1_000_000})
    return out


class Market:
    """테스트용 시장: 일봉을 하루씩 늘려 준다."""

    def __init__(self):
        self.c = uptrend(260)
        self.index = uptrend(260, 3000)

    def fetch(self, symbol, market, source="auto", count=260, yahoo=None):
        return copy.deepcopy(self.index if symbol.startswith("^") else self.c)

    def add_day(self, o, h, l, c):
        last = self.c[-1]["date"]
        y, m, d = map(int, last.split("-"))
        d += 1
        if d > 28:
            d, m = 1, m + 1
        if m > 12:
            m, y = 1, y + 1
        self.c.append({"date": f"{y:04d}-{m:02d}-{d:02d}", "open": o, "high": h, "low": l, "close": c,
                       "volume": 2_000_000})


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.cfg = copy.deepcopy(CFG)
        self.cfg["risk"]["min_trend_score"] = 3
        self.cfg["screen"]["min_trend_score_to_ask_llm"] = 0
        self.item = {"symbol": "TEST", "market": "us", "name": "테스트"}
        self.cfg["watchlist"] = [self.item]
        self.j = Journal(self.tmp / "j.sqlite")
        self.mk = Market()
        self.prompts = []
        rules_dir = self.tmp / "rules"
        (rules_dir / "symbols").mkdir(parents=True)
        self.patches = [
            mock.patch.object(data, "fetch_daily", self.mk.fetch),
            mock.patch.object(data, "fetch_fx_usdkrw", lambda default: 1400.0),
            mock.patch.object(rules, "RULES_DIR", rules_dir),
            mock.patch.object(review, "REVIEWS_DIR", self.tmp / "reviews"),
        ]
        for p in self.patches:
            p.start()
        self.rules_dir = rules_dir

    def tearDown(self):
        for p in self.patches:
            p.stop()

    def llm_says(self, decision):
        def fake(values, model="", timeout=0):
            self.prompts.append(values)
            return dict(decision)
        return mock.patch.object(llm, "decide", fake)

    def buy_decision(self):
        close = self.mk.c[-1]["close"]
        return {"action": "BUY", "setup": "PULLBACK", "confidence": 0.8, "trend_template_score": 5,
                "entry": {"type": "LIMIT", "price": round(close * 0.99, 2)},
                "stop_loss": round(close * 0.95, 2), "targets": [round(close * 1.10, 2)],
                "time_stop_days": 10, "thesis": "눌림목 반등", "risks": ["지수 약세"], "invalidation": "50일선 이탈"}

    def decisions(self):
        return [dict(r) for r in self.j.db.execute("SELECT * FROM decisions ORDER BY id")]


class PaperFlow(Base):
    def test_buy_fill_tighten_stop_exit_with_rationale(self):
        eng = engine.Engine(self.cfg, self.j, make_broker("paper", self.j, self.cfg), log=lambda *_: None)
        buy = self.buy_decision()
        with self.llm_says(buy):
            eng.run([self.item])
        pos = self.j.active("paper")[0]
        self.assertEqual(pos["status"], "PENDING")

        # 다음날 진입가까지 내려와 체결
        e = buy["entry"]["price"]
        self.mk.add_day(e * 1.01, e * 1.02, e * 0.999, e * 1.01)
        with self.llm_says({"action": "TIGHTEN_STOP", "stop_loss": e * 0.98, "thesis": "본전 근처로 상향",
                            "risks": ["변동성"], "invalidation": "x"}):
            eng.run([self.item])
        pos = self.j.get(pos["id"])
        self.assertEqual(pos["status"], "OPEN")
        self.assertAlmostEqual(pos["stop"], round(e * 0.98, 2), places=2)

        # 그다음날 손절가 이탈 → 청산
        self.mk.add_day(e, e * 1.001, e * 0.97, e * 0.975)
        with self.llm_says({"action": "HOLD", "thesis": "유지", "risks": [], "invalidation": ""}):
            eng.run([self.item])
        pos = self.j.get(pos["id"])
        self.assertEqual(pos["status"], "CLOSED")
        self.assertEqual(pos["exit_reason"], "STOP")
        # 최초 손절가 기준 R: 손실이 1R 보다 작아야 함(손절 상향 효과)
        self.assertGreater(pos["r_multiple"], -1)

        finals = [d["final_action"] for d in self.decisions()]
        self.assertEqual(finals, ["BUY", "TIGHTEN_STOP", "HOLD"])
        self.assertTrue(all(d["thesis"] for d in self.decisions()))
        events = [r["event"] for r in self.j.db.execute("SELECT event FROM position_events ORDER BY id")]
        self.assertEqual(events, ["ENTRY_ORDER", "FILL", "STOP_RAISED", "EXIT"])

    def test_same_candle_not_decided_twice(self):
        eng = engine.Engine(self.cfg, self.j, make_broker("paper", self.j, self.cfg), log=lambda *_: None)
        with self.llm_says({"action": "HOLD", "thesis": "관망", "risks": ["a"], "invalidation": "b"}):
            eng.run([self.item])
            eng.run([self.item])
        self.assertEqual(len(self.prompts), 1)
        self.assertEqual(self.decisions()[0]["final_action"], "HOLD")

    def test_gate_rejection_recorded(self):
        eng = engine.Engine(self.cfg, self.j, make_broker("paper", self.j, self.cfg), log=lambda *_: None)
        bad = self.buy_decision()
        bad["targets"] = [bad["entry"]["price"] * 1.01]  # R:R 부족
        with self.llm_says(bad):
            eng.run([self.item])
        d = self.decisions()[0]
        self.assertEqual(d["final_action"], "REJECTED")
        self.assertIn("R:R", d["reject_reasons"])
        self.assertEqual(self.j.active("paper"), [])


class Rules(Base):
    def test_symbol_override_and_disable(self):
        p = rules.new_symbol_file("TEST", "테스트")
        self.assertEqual(rules.load(self.item, self.cfg)["text"], "추가 지침 없음")  # 템플릿 그대로면 빈 지침
        p.write_text("---\nmax_stop_pct: 3\n---\n# 지침\n- 눌림목만 산다\n", encoding="utf-8")
        rl = rules.load(self.item, self.cfg)
        self.assertEqual(rl["cfg"]["risk"]["max_stop_pct"], 3)
        self.assertIn("눌림목만 산다", rl["text"])

        eng = engine.Engine(self.cfg, self.j, make_broker("paper", self.j, self.cfg), log=lambda *_: None)
        with self.llm_says(self.buy_decision()):  # 손절폭 ~4% > 종목 한도 3%
            eng.run([self.item])
        self.assertEqual(self.decisions()[0]["final_action"], "REJECTED")
        self.assertIn("눌림목만 산다", self.prompts[0]["rules"])

        p.write_text("---\nenabled: false\n---\n", encoding="utf-8")
        eng.run([self.item], force=True)
        self.assertEqual(self.decisions()[-1]["source"], "rule")


class LiveFlowWithFakeToss(Base):
    """같은 엔진 + TossBroker(live). tossctl 호출은 가짜로 바꿔 기록만 한다."""

    def test_same_engine_live_path(self):
        calls, held = [], {}
        fake = {
            "preview_order": lambda o: calls.append(("preview", o["side"])) or {"confirm_token": "tok"},
            "place_order": lambda o, t: calls.append(("place", o["side"], t)) or {"ok": True},
            "preview_oco": lambda *a: calls.append(("preview_oco",)) or {"confirm_token": "tok2"},
            "place_oco": lambda *a: calls.append(("place_oco", a[2], a[3])) or {"conditionalOrderId": "C1"},
            "modify_oco": lambda cid, q, s, t, e, tok="": calls.append(("modify_oco", cid, s, tok)) or {"confirm_token": "tok3"},
            "positions": lambda: [{"symbol": "TEST", **held}] if held else [],
            "completed_orders": lambda: [{"symbol": "TEST", "side": "sell", "average_execution_price": 1.0,
                                          "submitted_at": "z"}],
        }
        with mock.patch.multiple(tossctl, **fake), mock.patch.dict("os.environ", {"SWING_ALLOW_LIVE": "1"}):
            broker = make_broker("live", self.j, self.cfg, execute=True)
            self.assertIsInstance(broker, TossBroker)
            eng = engine.Engine(self.cfg, self.j, broker, log=lambda *_: None)
            buy = self.buy_decision()
            with self.llm_says(buy):
                eng.run([self.item])
            self.assertEqual(calls[:2], [("preview", "buy"), ("place", "buy", "tok")])
            pos = self.j.active("live")[0]

            # 체결 → OPEN + OCO 자동 설정
            held.update(quantity=pos["qty"], average_price=buy["entry"]["price"])
            self.mk.add_day(*(buy["entry"]["price"],) * 4)
            with self.llm_says({"action": "TIGHTEN_STOP", "stop_loss": buy["entry"]["price"] * 0.97,
                                "thesis": "상향", "risks": [], "invalidation": ""}):
                eng.run([self.item])
            pos = self.j.get(pos["id"])
            self.assertEqual((pos["status"], pos["protect_ref"]), ("OPEN", "C1"))
            self.assertIn("place_oco", [c[0] for c in calls])
            self.assertEqual([c for c in calls if c[0] == "modify_oco"][-1][3], "tok3")

            # 보유 수량 0 → OCO 발동으로 보고 청산 기록
            held.clear()
            self.mk.add_day(*(buy["entry"]["price"] * 0.96,) * 4)
            with self.llm_says({"action": "HOLD", "thesis": "-", "risks": [], "invalidation": ""}):
                eng.run([self.item])
            pos = self.j.get(pos["id"])
            self.assertEqual(pos["status"], "CLOSED")
            self.assertTrue(pos["exit_reason"].startswith("BROKER_EXIT"))

    def test_live_without_env_falls_back_to_preview(self):
        with mock.patch.dict("os.environ", {"SWING_ALLOW_LIVE": ""}), mock.patch("builtins.print"):
            b = make_broker("live", self.j, self.cfg, execute=True)
        self.assertEqual(b.name, "preview")
        self.assertFalse(b.live)


class ReviewFlow(Base):
    def test_review_writes_lessons_used_next_time(self):
        eng = engine.Engine(self.cfg, self.j, make_broker("paper", self.j, self.cfg), log=lambda *_: None)
        with self.llm_says({"action": "HOLD", "thesis": "박스 중간", "risks": ["r"], "invalidation": "i"}):
            eng.run([self.item])
        as_of = self.mk.c[-1]["date"]
        rv = {"summary": "관망 1건", "market_note": "-", "decision_reviews": [],
              "lessons": [{"symbol": "TEST", "lesson": "박스 중간에서는 관망이 맞았다"}],
              "rule_suggestions": [{"target": "symbols/TEST", "suggestion": "박스 상단 돌파만", "reason": "2회"}],
              "watch_next": ["상단 돌파"], "_cost_usd": 0.01}
        seen = {}
        with mock.patch.object(llm, "ask", lambda name, values, *a: seen.update(values) or dict(rv)):
            path = review.Reviewer(self.cfg, self.j, "paper", log=lambda *_: None).run("us", as_of)
        self.assertIn("박스 중간", seen["today_decisions"])
        md = path.read_text(encoding="utf-8")
        self.assertIn("박스 상단 돌파만", md)
        self.assertTrue(self.j.reviewed(as_of, "us", "paper"))

        self.mk.add_day(*(self.mk.c[-1]["close"],) * 4)
        with self.llm_says({"action": "HOLD", "thesis": "-", "risks": [], "invalidation": ""}):
            eng.run([self.item])
        self.assertIn("박스 중간에서는 관망이 맞았다", self.prompts[-1]["lessons"])


if __name__ == "__main__":
    unittest.main()
