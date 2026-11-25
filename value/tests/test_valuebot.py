"""valuebot 테스트 — 네트워크 없음.  python3 -m unittest discover -s tests -v"""
from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from valuebot import backtest, strategy  # noqa: E402
from valuebot import fundamentals as fd  # noqa: E402

CFG = json.loads((ROOT / "config.example.json").read_text(encoding="utf-8"))
VC = strategy.vcfg(CFG)


def row(period, consensus=False, **kw):
    return {"period": period, "consensus": consensus, **kw}


# 강의 사례(우리손에프앤지)를 닮은 회사: 부채비율 92%, 영업이익 성장, 순이익 100억
ANN = [row("202312", op=60, ni=50, ni_ctrl=50, debt_ratio=110, roe=8),
       row("202412", op=80, ni=70, ni_ctrl=70, debt_ratio=92, roe=10),
       row("202512", op=100, ni=90, ni_ctrl=90, debt_ratio=92, roe=12),
       row("202612", True, op=120, ni=100, ni_ctrl=None)]


class Parse(unittest.TestCase):
    def test_num(self):
        self.assertEqual(fd.num("3,336,059"), 3336059.0)
        self.assertEqual(fd.num("5.49배"), 5.49)
        self.assertEqual(fd.num("-720"), -720.0)
        self.assertIsNone(fd.num("-"))
        self.assertIsNone(fd.num("N/A"))
        self.assertEqual(fd.num("1,021조 3,449억"), 10213449.0)
        self.assertEqual(fd.num("958억"), 958.0)

    def test_parse_table(self):
        raw = {"financeInfo": {"trTitleList": [{"key": "202512", "isConsensus": "N"}, {"key": "202612", "isConsensus": "Y"}],
                               "rowList": [{"title": "영업이익", "columns": {"202512": {"value": "1,000"}, "202612": {"value": "-"}}},
                                           {"title": "부채비율", "columns": {"202512": {"value": "92.5"}}}]}}
        t = fd.parse_table(raw)
        self.assertEqual(t[0], {"period": "202512", "consensus": False, "op": 1000.0, "debt_ratio": 92.5})
        self.assertTrue(t[1]["consensus"])
        self.assertIsNone(t[1]["op"])

    def test_dilution_events(self):
        d = [{"date": "2026-05-01", "title": "제3회 전환사채 발행결정"}, {"date": "2026-06-01", "title": "분기보고서"},
             {"date": "2025-01-01", "title": "유상증자 결정"}]
        self.assertEqual([x["title"] for x in fd.dilution_events(d, "2025-11-25")], ["제3회 전환사채 발행결정"])


class Stage1(unittest.TestCase):
    def test_consensus_first(self):
        e = strategy.expected_earnings(ANN, [])
        self.assertEqual(e["exp_ni"], 100)  # 지배순이익 컨센서스가 없으면 당기순이익
        self.assertTrue(e["ni_source"].startswith("컨센서스"))
        self.assertEqual(e["op_growth_pct"], 20.0)
        self.assertEqual(e["debt_ratio"], 92)

    def test_ttm_when_no_consensus(self):
        ann = ANN[:3] + [row("202612", True)]
        qtr = [row(p, op=30, ni=25) for p in ("202509", "202512", "202603", "202606")] + [row("202609", op=40, ni=30)]
        e = strategy.expected_earnings(ann, qtr)
        self.assertEqual(e["exp_ni"], 25 * 3 + 30)
        self.assertIn("4분기", e["ni_source"])
        self.assertIn("전년 동기", e["growth_source"])  # 202609 vs 202509
        self.assertAlmostEqual(e["op_growth_pct"], 33.3)

    def test_pass_and_fd_per(self):
        e = strategy.expected_earnings(ANN, [])
        r = strategy.evaluate(e, 880, VC)  # 시총 880억 / 순이익 100억 = 8.8
        self.assertTrue(r["passed"], r["fails"])
        self.assertEqual(r["metrics"]["fd_per"], 8.8)

    def test_dilution_raises_fd_per(self):
        e = strategy.expected_earnings(ANN, [])
        r = strategy.evaluate(e, 950, VC, dilution=True)  # 950 × 1.1 / 100 = 10.45 > 10
        self.assertFalse(r["passed"])
        self.assertTrue(any(f.startswith("FD PER") for f in r["fails"]))

    def test_fails(self):
        bad = [dict(x) for x in ANN]
        bad[2]["debt_ratio"] = 150
        bad[3]["op"] = 90  # 영업이익 역성장 전망
        r = strategy.evaluate(strategy.expected_earnings(bad, []), 880, VC)
        kinds = {f.split(" ")[0] for f in r["fails"]}
        self.assertEqual(kinds, {"부채비율", "영업이익"})

    def test_one_off_income(self):
        ann = [dict(x) for x in ANN]
        ann[3]["ni"] = 300  # 영업이익 120 인데 순이익 300 → 영업외 이익
        r = strategy.evaluate(strategy.expected_earnings(ann, []), 880, VC)
        self.assertTrue(any(f.startswith("일회성") for f in r["fails"]))

    def test_surge_excluded(self):
        e = strategy.expected_earnings(ANN, [])
        pf = {"avg_value_20d": 1e10, "ret_3m_pct": 80, "ext_sma200_pct": 10}
        self.assertTrue(any(f.startswith("급등") for f in strategy.evaluate(e, 880, VC, pf=pf)["fails"]))


class Plan(unittest.TestCase):
    def test_tranches_equal(self):
        p = strategy.tranche_plan(10_000, 10_000_000, VC)
        self.assertEqual(p["target_amount"], 1_000_000)
        self.assertEqual(len(p["schedule"]), 4)
        self.assertEqual({s["amount"] for s in p["schedule"]}, {250_000})  # 하락해도 회차 금액 같음
        self.assertEqual(len(strategy.tranche_plan(10_000, 10_000_000, VC, done=3)["schedule"]), 1)

    def test_sell_order(self):
        self.assertEqual(strategy.sell_check(100, 150, 8, 10, VC)[0], "TARGET")
        self.assertEqual(strategy.sell_check(100, 120, 15, 10, VC)[0], "OVERVALUED")
        self.assertEqual(strategy.sell_check(100, 70, 8, 10, VC, thesis_broken=True)[0], "THESIS")
        self.assertIsNone(strategy.sell_check(100, 70, 8, 10, VC)[0])  # 손절 없음


class Backtest(unittest.TestCase):
    def test_available_from(self):
        self.assertEqual(backtest.available_from("202412"), "2025-04-02")
        self.assertEqual(backtest.available_from("202506"), "2025-09-30")

    def test_view_no_lookahead(self):
        self.assertIsNone(backtest.view_at(ANN, "2025-03-01", "trailing"))  # 2024 실적 공개 전엔 2023 하나뿐
        v = backtest.view_at(ANN, "2025-05-01", "trailing")
        self.assertEqual((v["exp_ni"], v["exp_op"], v["growth_base"]), (70, 80, 60))
        f = backtest.view_at(ANN, "2025-05-01", "foresight")
        self.assertEqual((f["exp_ni"], f["exp_op"]), (90, 100))  # 2025 실제 = 선견
        self.assertIn("컨센서스", backtest.view_at(ANN, "2026-05-01", "foresight")["ni_source"])

    def test_simulate_buys_in_tranches_and_sells_at_target(self):
        # 2025-04~ 매일 0.2% 오르는 종목, 시총 = 가격 × 주식 수. 2024 순이익 70억 → 시총 560억이면 FD PER 8
        days, c, p = [], [], 8000.0
        from datetime import date, timedelta
        d = date(2024, 1, 2)
        while d <= date(2026, 6, 30):
            if d.weekday() < 5:
                days.append(d.isoformat())
                c.append({"date": d.isoformat(), "open": p, "high": p * 1.01, "low": p * 0.99, "close": p, "volume": 1e6})
                p *= 1.002 if d >= date(2025, 4, 1) else 1.0
            d += timedelta(days=1)
        series = {"A": {"item": {"symbol": "A", "name": "가상"}, "ann": ANN, "shares": 560e8 / 8000, "c": c,
                        "idx": {x["date"]: i for i, x in enumerate(c)}}}
        cfg = {**CFG, "strategy": {**CFG["strategy"], "max_ret_3m_pct": 100, "max_ext_sma200_pct": 100}}
        res = backtest.simulate(cfg, "trailing", "2025-04-01", None, None, series=series, index=c, log=lambda *_: None)
        self.assertTrue(res["closed"], res["open"])
        t = res["closed"][0]
        self.assertIn(t["reason"], ("TARGET", "OVERVALUED"))
        self.assertGreaterEqual(t["tranches"], 2)  # 1회에 다 사지 않음
        self.assertGreater(backtest.summarize(res)["ret_pct"], 0)


if __name__ == "__main__":
    unittest.main()
