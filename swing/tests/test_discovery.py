"""발굴(스크리너) 테스트 — 네트워크 없음."""
from __future__ import annotations

import copy
import json
import sys
import tempfile
import unittest
from argparse import Namespace
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from swingbot import cli, data, discovery, universe  # noqa: E402
from swingbot.journal import Journal  # noqa: E402

CFG = json.loads((ROOT / "config.example.json").read_text(encoding="utf-8"))


def series(n=260, start=50.0, daily=1.004, vol=1_000_000):
    out, p = [], start
    for i in range(n):
        p *= daily
        y, m, d = 2025 + i // 336, (i // 28) % 12 + 1, i % 28 + 1
        out.append({"date": f"{y:04d}-{m:02d}-{d:02d}", "open": p * 0.998, "high": p * 1.01, "low": p * 0.99,
                    "close": p, "volume": vol})
    return out


def breakout(c):
    """마지막 날: 20일 고점을 2% 넘게 돌파, 거래량 3배, 고가 마감."""
    c = copy.deepcopy(c)
    hi = max(x["high"] for x in c[-21:-1])
    last = c[-1]
    last.update(open=hi * 0.995, low=hi * 0.99, close=hi * 1.02, high=hi * 1.021, volume=3_000_000)
    return c


def base_features(**kw):
    f = {"close": 100.0, "prior20_high": 101.0, "pivot50": 102.0, "vol_ratio_vs_50d": 1.0, "close_loc": 0.5,
         "range10_pct": 10.0, "range50_pct": 15.0, "atr10": 2.0, "atr50": 2.0, "vol5": 1.0, "vol10": 1.0,
         "vol50": 1.0, "sma20": 98.0, "sma50": 95.0, "sma50_10d_ago": 94.0, "max_close_30d": 105.0,
         "rsi14": 50.0, "low3": 99.0}
    f.update(kw)
    return f


class Classify(unittest.TestCase):
    def test_breakout(self):
        s, why = discovery.classify(base_features(close=102.0, vol_ratio_vs_50d=2.0, close_loc=0.9))
        self.assertEqual(s, "BREAKOUT")
        self.assertIn("돌파", why)

    def test_breakout_too_extended_is_not_breakout(self):
        s, _ = discovery.classify(base_features(close=110.0, vol_ratio_vs_50d=2.0, close_loc=0.9))
        self.assertNotEqual(s, "BREAKOUT")

    def test_vcp(self):
        s, _ = discovery.classify(base_features(close=99.0, range10_pct=4.0, range50_pct=15.0, atr10=1.5, atr50=2.0,
                                                vol10=0.7, vol50=1.0))
        self.assertEqual(s, "VCP")

    def test_pullback(self):
        s, why = discovery.classify(base_features(close=98.5, low3=98.5, vol5=0.7, rsi14=46))
        self.assertEqual(s, "PULLBACK")
        self.assertIn("20일선", why)

    def test_none(self):
        self.assertEqual(discovery.classify(base_features(vol5=1.2))[0], "NONE")

    def test_kr_price_format(self):
        self.assertEqual(discovery.px(30140.4), "30,140")
        self.assertEqual(discovery.px(23.912), "23.91")


class ScreenerFlow(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.cfg = copy.deepcopy(CFG)
        self.cfg["watchlist"] = []
        self.j = Journal(self.tmp / "j.sqlite")
        strong = breakout(series(daily=1.004))
        weak = series(daily=0.999, vol=3_000_000)  # 하락 추세(유동성은 충분) → 2단계 탈락
        illiquid = breakout(series(daily=1.004, vol=10))  # 거래대금 부족 → 1단계 탈락
        self.charts = {"BRK1": strong, "BRK2": breakout(series(daily=1.0035)), "DOWN": weak, "THIN": illiquid,
                       "^GSPC": series(start=3000)}
        for i in range(10):  # RS 백분위 분모를 채울 평범한 종목들
            self.charts[f"AVG{i}"] = series(daily=1.0005 + i * 0.0001)
        uni = [{"symbol": s, "market": "us", "name": s, "yahoo": s, "industry": "반도체" if s.startswith("BRK") else ""}
               for s in self.charts if not s.startswith("^")]
        self.p = [mock.patch.object(universe, "load", lambda m, sizes: copy.deepcopy(uni)),
                  mock.patch.object(data, "fetch_daily",
                                    lambda sym, m, source="auto", count=260, yahoo=None: copy.deepcopy(self.charts[sym]))]
        for p in self.p:
            p.start()

    def tearDown(self):
        for p in self.p:
            p.stop()

    def test_funnel_and_candidates(self):
        self.cfg["discovery"]["max_per_industry"] = 1
        out = discovery.Screener(self.cfg, self.j, log=lambda *_: None).run("us")
        syms = [c["symbol"] for c in out]
        self.assertEqual(len([s for s in syms if s.startswith("BRK")]), 1)  # 같은 업종은 1개만
        self.assertNotIn("DOWN", syms)
        self.assertNotIn("THIN", syms)
        self.assertEqual(out[0]["setup"], "BREAKOUT")
        run = self.j.db.execute("SELECT * FROM screen_runs").fetchone()
        funnel = json.loads(run["funnel_json"])
        self.assertEqual(funnel["0_유니버스"], 14)
        self.assertEqual(funnel["1_유동성"], 13)
        self.assertEqual(run["regime"], "강세")

        # 같은 날 다시 돌리면 덮어쓴다
        discovery.Screener(self.cfg, self.j, log=lambda *_: None).run("us")
        self.assertEqual(self.j.db.execute("SELECT COUNT(*) FROM screen_runs").fetchone()[0], 1)

    def test_candidates_feed_run_items_with_notes(self):
        discovery.Screener(self.cfg, self.j, log=lambda *_: None).run("us")
        orig = Journal.latest_screen  # 테스트 일봉 날짜(2025년)가 오래돼 기간 제한을 푼다
        with mock.patch.object(Journal, "latest_screen", lambda self, m, age=3: orig(self, m, 10_000)):
            items = cli._run_items(self.cfg, self.j, Namespace(market="us", symbol=None), "paper")
        brk = [i for i in items if i["symbol"].startswith("BRK")]
        self.assertTrue(brk)
        self.assertIn("발굴 스크리너", brk[0]["notes"])
        self.assertEqual(brk[0]["yahoo"], brk[0]["symbol"])


if __name__ == "__main__":
    unittest.main()
