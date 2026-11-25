"""현금 비중 정책 테스트 — 네트워크 없음."""
from __future__ import annotations

import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from swingbot import portfolio, regime, risk  # noqa: E402
from swingbot.journal import Journal  # noqa: E402

CFG = json.loads((ROOT / "config.example.json").read_text(encoding="utf-8"))
EQ = 10_000_000
ITEM = {"symbol": "000001", "market": "kr"}


def buy(entry=100_000, stop=95_000, target=115_000):
    return {"action": "BUY", "entry": {"type": "LIMIT", "price": entry}, "stop_loss": stop, "targets": [target],
            "confidence": 0.8, "trend_template_score": 5}


class Base(unittest.TestCase):
    def setUp(self):
        self.cfg = copy.deepcopy(CFG)
        self.j = Journal(Path(tempfile.mkdtemp()) / "j.sqlite")

    def ctx(self, reg):
        snap = portfolio.snapshot(self.j, "paper", EQ, 1400)
        st = portfolio.streak(self.j, "paper", 10, self.cfg["cash"]["losing_streak"]["reset_on"])
        pol = portfolio.policy(self.cfg, reg, st)
        return {"equity_krw": EQ, "fx_usdkrw": 1400, "open_positions": len(self.j.active("paper")),
                "entries_today": 0, "holding": False, "cash_policy": pol, "room": portfolio.room(snap, pol),
                "snapshot": snap}

    def check(self, reg, d=None):
        return risk.check_entry(d or buy(), {"close": 100_000}, ITEM, self.cfg, self.ctx(reg))

    def add(self, qty, price, stop, status="OPEN", market="kr"):
        pid = self.j.add_position({"symbol": f"S{qty}{price}", "market": market, "entry_type": "LIMIT", "price": price,
                                   "stop": stop, "target": price * 1.2, "qty": qty, "time_stop_days": 10},
                                  "paper", "2026-01-01", 0)
        if status == "OPEN":
            self.j.update(pid, status="OPEN", fill_price=price, filled_as_of="2026-01-02")
        return pid

    def close(self, r, day):
        pid = self.add(1, 100, 90)
        self.j.update(pid, status="CLOSED", closed_as_of=day, r_multiple=r)


class Regime(unittest.TestCase):
    def test_three_states(self):
        self.assertEqual(regime.classify({"close": 110, "sma50": 105, "sma200": 100})[0], "강세")
        self.assertEqual(regime.classify({"close": 90, "sma50": 105, "sma200": 100})[0], "약세")
        self.assertEqual(regime.classify({"close": 103, "sma50": 105, "sma200": 100})[0], "중립")
        self.assertEqual(regime.classify({})[0], "약세")  # 데이터 없으면 보수적으로


class Sizing(Base):
    def test_bull_full_risk(self):
        ok, why, plan = self.check("강세")
        self.assertTrue(ok, why)
        self.assertEqual(plan["qty"], 20)  # 1R 100,000원 / 5,000원 = 20주 = 비중 20% (종목비중 한도와 동일)

    def test_bear_half_risk_test_entry(self):
        ok, _, plan = self.check("약세")
        self.assertTrue(ok)
        self.assertEqual(plan["qty"], 10)  # ×0.5
        self.assertEqual(plan["sizing"]["binding"], "1회위험")

    def test_cash_room_caps_quantity(self):
        self.add(60, 100_000, 99_000)  # 노출 60%, 위험 0.6%
        ok, why, plan = self.check("강세")  # 최대 노출 80% → 여유 2,000,000원 = 20주
        self.assertTrue(ok, why)
        self.add(10, 100_000, 100_000)  # 노출 70% (손절가=원가라 위험 없음)
        ok, why, plan = self.check("강세")
        self.assertTrue(ok, why)
        self.assertEqual((plan["qty"], plan["sizing"]["binding"]), (10, "현금여유"))

    def test_cash_full_rejects(self):
        self.add(80, 100_000, 100_000)  # 노출 80% = 강세 한도
        ok, why, _ = self.check("강세")
        self.assertFalse(ok)
        self.assertTrue(any("현금여유" in w for w in why), why)

    def test_tiny_position_rejected(self):
        self.add(78, 100_000, 100_000)  # 여유 2% → 최소 포지션 3% 미만
        ok, why, _ = self.check("강세")
        self.assertFalse(ok)
        self.assertTrue(any("너무 작음" in w for w in why), why)

    def test_heat_caps(self):
        for _ in range(2):
            self.add(10, 100_000, 72_000)  # 위험 280,000원씩 → heat 5.6%
        ok, _, plan = self.check("강세")  # 남은 위험 40,000원 / 5,000원 = 8주
        self.assertTrue(ok)
        self.assertEqual((plan["qty"], plan["sizing"]["binding"]), (8, "위험여유"))

    def test_bear_second_entry_blocked_until_stop_above_cost(self):
        pid = self.add(5, 100_000, 95_000)
        ok, why, _ = self.check("약세")
        self.assertFalse(ok)
        self.assertTrue(any("위험이 남은 포지션" in w for w in why), why)
        self.j.update(pid, stop=100_000)  # 손절가를 원가로 올리면 허용
        self.assertTrue(self.check("약세")[0])

    def test_usd_exposure_converted(self):
        self.add(40, 100.0, 100.0, market="us")  # $4,000 × 1,400 = 5,600,000원 = 56%
        snap = portfolio.snapshot(self.j, "paper", EQ, 1400)
        self.assertAlmostEqual(snap["exposure_pct"], 56.0)
        self.assertAlmostEqual(snap["by_market_pct"]["us"], 56.0)


class LosingStreak(Base):
    def test_sum_r_shifts_one_level(self):
        for i, r in enumerate([-1, -1, 1, -1, -1, -1.5]):
            self.close(r, f"2026-02-{i + 10:02d}")
        pol = self.ctx("강세")["cash_policy"]
        self.assertEqual(pol["applied"], "중립")
        self.assertFalse(pol["halt_new_entries"])

    def test_five_losses_halt_and_manual_reset(self):
        for i in range(5):
            self.close(-1, f"2026-02-{i + 10:02d}")
        ok, why, _ = self.check("강세")
        self.assertFalse(ok)
        self.assertTrue(any("신규 진입 중단" in w for w in why))
        self.cfg["cash"]["losing_streak"]["reset_on"] = "2026-02-14"
        self.assertTrue(self.check("강세")[0])


if __name__ == "__main__":
    unittest.main()
