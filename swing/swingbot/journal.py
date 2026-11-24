"""매매 일지(SQLite).

테이블
  decisions        : 매 판단(매수·매도·관망·손절상향·필터 제외)과 그 근거. 모의·실거래 공통(mode 로 구분)
  positions        : 포지션 상태(PENDING/OPEN/CLOSED/CANCELLED)
  position_events  : 포지션의 사건 이력(주문, 체결, 손절 상향, 청산)과 원인 판단(decision_id)
  reviews          : 장 마감 후 복기 결과
  lessons          : 복기에서 나온 종목별 교훈(다음 판단 프롬프트에 들어감)
  broker_log       : tossctl 요청·응답 원문
"""
from __future__ import annotations

import json
import shutil
import sqlite3
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Dict, List, Optional

SCHEMA_VERSION = 2

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS decisions (
  id INTEGER PRIMARY KEY, ts TEXT, as_of TEXT, mode TEXT, symbol TEXT, market TEXT,
  source TEXT,            -- llm | screen(1차 필터에서 제외) | rule(코드 규칙)
  action TEXT,            -- 모델(또는 필터)이 낸 신호: BUY SELL HOLD TIGHTEN_STOP SKIP
  final_action TEXT,      -- 실제 결과: BUY SELL HOLD TIGHTEN_STOP REJECTED SKIP FAILED
  setup TEXT, confidence REAL, trend_score INTEGER, close_price REAL,
  entry_price REAL, stop_loss REAL, target1 REAL,
  thesis TEXT,            -- 근거(진입·청산·관망 논리)
  risks TEXT,             -- 반론 JSON 배열
  invalidation TEXT,      -- 무효화 조건
  reject_reasons TEXT,    -- 리스크 게이트 거절 사유 JSON 배열
  execution_msg TEXT,     -- 브로커 실행 결과
  position_id INTEGER, llm_cost_usd REAL, rules_digest TEXT,
  decision_json TEXT, indicators_json TEXT
);
CREATE INDEX IF NOT EXISTS ix_dec ON decisions(mode, symbol, as_of);
CREATE TABLE IF NOT EXISTS positions (
  id INTEGER PRIMARY KEY, symbol TEXT, market TEXT, mode TEXT,
  status TEXT, entry_type TEXT, entry_price REAL,
  stop REAL, initial_stop REAL, target REAL, qty REAL,
  created_as_of TEXT, filled_as_of TEXT, fill_price REAL, last_synced_as_of TEXT,
  closed_as_of TEXT, exit_price REAL, exit_reason TEXT, pnl REAL, r_multiple REAL,
  time_stop_days INTEGER, decision_id INTEGER, broker_ref TEXT, protect_ref TEXT
);
CREATE TABLE IF NOT EXISTS position_events (
  id INTEGER PRIMARY KEY, ts TEXT, position_id INTEGER, as_of TEXT,
  event TEXT,             -- ENTRY_ORDER FILL CANCEL STOP_RAISED EXIT_ORDER EXIT
  price REAL, detail TEXT, decision_id INTEGER
);
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY, ts TEXT, as_of TEXT, market TEXT, mode TEXT,
  summary TEXT, review_json TEXT, markdown_path TEXT, llm_cost_usd REAL
);
CREATE TABLE IF NOT EXISTS lessons (
  id INTEGER PRIMARY KEY, ts TEXT, as_of TEXT, symbol TEXT, lesson TEXT, review_id INTEGER
);
CREATE TABLE IF NOT EXISTS screen_runs (
  id INTEGER PRIMARY KEY, ts TEXT, as_of TEXT, market TEXT, regime TEXT, funnel_json TEXT
);
CREATE TABLE IF NOT EXISTS screens (
  id INTEGER PRIMARY KEY, run_id INTEGER, as_of TEXT, market TEXT, rank INTEGER, symbol TEXT, name TEXT,
  yahoo TEXT, industry TEXT, setup TEXT, why TEXT, score REAL, score_parts TEXT, to_llm INTEGER, metrics_json TEXT
);
CREATE INDEX IF NOT EXISTS ix_screens ON screens(market, as_of);
CREATE TABLE IF NOT EXISTS broker_log (
  id INTEGER PRIMARY KEY, ts TEXT, kind TEXT, request_json TEXT, response_json TEXT
);
"""


class Journal:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        _migrate(path)
        self.db = sqlite3.connect(str(path))
        self.db.row_factory = sqlite3.Row
        self.db.executescript(SCHEMA)
        self.db.execute("INSERT OR REPLACE INTO meta VALUES('schema_version', ?)", (str(SCHEMA_VERSION),))
        self.db.commit()

    # ------------------------------------------------------------ decisions
    def log_decision(self, *, as_of: str, mode: str, item: Dict, source: str, d: Dict, final_action: str,
                     ind: Dict, reasons: Optional[List[str]] = None, execution_msg: str = "",
                     position_id: Optional[int] = None, rules_digest: str = "") -> int:
        entry = (d.get("entry") or {}).get("price") if isinstance(d.get("entry"), dict) else None
        targets = d.get("targets") or [None]
        cur = self.db.execute(
            "INSERT INTO decisions(ts,as_of,mode,symbol,market,source,action,final_action,setup,confidence,"
            "trend_score,close_price,entry_price,stop_loss,target1,thesis,risks,invalidation,reject_reasons,"
            "execution_msg,position_id,llm_cost_usd,rules_digest,decision_json,indicators_json)"
            " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (_now(), as_of, mode, item["symbol"], item["market"], source, d.get("action"), final_action,
             d.get("setup"), d.get("confidence"), d.get("trend_template_score"), ind.get("close"),
             entry, d.get("stop_loss"), targets[0], d.get("thesis"),
             _j(d.get("risks") or []), d.get("invalidation"), _j(reasons or []), execution_msg,
             position_id, d.get("_cost_usd"), rules_digest, _j(d), _j(ind)))
        self.db.commit()
        return int(cur.lastrowid)

    def set_decision_result(self, did: int, final_action: str, execution_msg: str,
                            position_id: Optional[int] = None) -> None:
        self.db.execute("UPDATE decisions SET final_action=?, execution_msg=?, position_id=COALESCE(?, position_id)"
                        " WHERE id=?", (final_action, execution_msg, position_id, did))
        self.db.commit()

    def decided(self, mode: str, symbol: str, as_of: str) -> bool:
        return self.db.execute("SELECT 1 FROM decisions WHERE mode=? AND symbol=? AND as_of=? AND source='llm' LIMIT 1",
                               (mode, symbol, as_of)).fetchone() is not None

    def decisions_on(self, mode: str, as_of: str, symbols: List[str]) -> List[sqlite3.Row]:
        q = f"SELECT * FROM decisions WHERE mode=? AND as_of=? AND symbol IN ({','.join('?' * len(symbols))}) ORDER BY id"
        return list(self.db.execute(q, (mode, as_of, *symbols)))

    def decisions_between(self, mode: str, start: str, end: str, symbols: List[str]) -> List[sqlite3.Row]:
        q = (f"SELECT * FROM decisions WHERE mode=? AND as_of>=? AND as_of<? AND source='llm'"
             f" AND symbol IN ({','.join('?' * len(symbols))}) ORDER BY as_of, id")
        return list(self.db.execute(q, (mode, start, end, *symbols)))

    # ------------------------------------------------------------ positions
    def add_position(self, plan: Dict, mode: str, as_of: str, decision_id: int, broker_ref: str = "") -> int:
        cur = self.db.execute(
            "INSERT INTO positions(symbol,market,mode,status,entry_type,entry_price,stop,initial_stop,target,qty,"
            "created_as_of,last_synced_as_of,time_stop_days,decision_id,broker_ref)"
            " VALUES(?,?,?,'PENDING',?,?,?,?,?,?,?,?,?,?,?)",
            (plan["symbol"], plan["market"], mode, plan["entry_type"], plan["price"], plan["stop"], plan["stop"],
             plan["target"], plan["qty"], as_of, as_of, plan["time_stop_days"], decision_id, broker_ref))
        self.db.commit()
        return int(cur.lastrowid)

    def get(self, pid: int) -> sqlite3.Row:
        return self.db.execute("SELECT * FROM positions WHERE id=?", (pid,)).fetchone()

    def active(self, mode: str, symbol: Optional[str] = None) -> List[sqlite3.Row]:
        q = "SELECT * FROM positions WHERE mode=? AND status IN ('PENDING','OPEN')"
        args: list = [mode]
        if symbol:
            q += " AND symbol=?"
            args.append(symbol)
        return list(self.db.execute(q + " ORDER BY id", args))

    def update(self, pid: int, **fields) -> None:
        cols = ",".join(f"{k}=?" for k in fields)
        self.db.execute(f"UPDATE positions SET {cols} WHERE id=?", (*fields.values(), pid))
        self.db.commit()

    def entries_on(self, as_of: str, mode: str) -> int:
        return self.db.execute("SELECT COUNT(*) FROM positions WHERE mode=? AND created_as_of=?",
                               (mode, as_of)).fetchone()[0]

    def closed(self, mode: str, since: str = "") -> List[sqlite3.Row]:
        return list(self.db.execute("SELECT * FROM positions WHERE mode=? AND status='CLOSED' AND closed_as_of>=?"
                                    " ORDER BY closed_as_of, id", (mode, since)))

    def event(self, pid: int, as_of: str, event: str, price: Optional[float], detail: str,
              decision_id: Optional[int]) -> None:
        self.db.execute("INSERT INTO position_events(ts,position_id,as_of,event,price,detail,decision_id)"
                        " VALUES(?,?,?,?,?,?,?)", (_now(), pid, as_of, event, price, detail, decision_id))
        self.db.commit()

    def events_on(self, mode: str, as_of: str, symbols: List[str]) -> List[sqlite3.Row]:
        q = (f"SELECT e.*, p.symbol FROM position_events e JOIN positions p ON p.id=e.position_id"
             f" WHERE p.mode=? AND e.as_of=? AND p.symbol IN ({','.join('?' * len(symbols))}) ORDER BY e.id")
        return list(self.db.execute(q, (mode, as_of, *symbols)))

    # -------------------------------------------------------------- reviews
    def add_review(self, as_of: str, market: str, mode: str, summary: str, review: Dict, md_path: str,
                   cost: Optional[float]) -> int:
        cur = self.db.execute("INSERT INTO reviews(ts,as_of,market,mode,summary,review_json,markdown_path,llm_cost_usd)"
                              " VALUES(?,?,?,?,?,?,?,?)", (_now(), as_of, market, mode, summary, _j(review), md_path, cost))
        self.db.commit()
        return int(cur.lastrowid)

    def reviewed(self, as_of: str, market: str, mode: str) -> bool:
        return self.db.execute("SELECT 1 FROM reviews WHERE as_of=? AND market=? AND mode=?",
                               (as_of, market, mode)).fetchone() is not None

    def add_lesson(self, as_of: str, symbol: str, lesson: str, review_id: int) -> None:
        self.db.execute("INSERT INTO lessons(ts,as_of,symbol,lesson,review_id) VALUES(?,?,?,?,?)",
                        (_now(), as_of, symbol, lesson, review_id))
        self.db.commit()

    def lessons(self, symbol: str, limit: int = 5) -> List[sqlite3.Row]:
        return list(self.db.execute("SELECT * FROM lessons WHERE symbol=? ORDER BY id DESC LIMIT ?", (symbol, limit)))

    # ------------------------------------------------------------ discovery
    def save_screen(self, as_of: str, market: str, regime: str, funnel: Dict, cands: List[Dict]) -> int:
        """같은 날·시장 결과는 덮어쓴다(재실행해도 한 벌만 남김)."""
        old = [r[0] for r in self.db.execute("SELECT id FROM screen_runs WHERE as_of=? AND market=?", (as_of, market))]
        for rid in old:
            self.db.execute("DELETE FROM screens WHERE run_id=?", (rid,))
            self.db.execute("DELETE FROM screen_runs WHERE id=?", (rid,))
        cur = self.db.execute("INSERT INTO screen_runs(ts,as_of,market,regime,funnel_json) VALUES(?,?,?,?,?)",
                              (_now(), as_of, market, regime, _j(funnel)))
        rid = int(cur.lastrowid)
        for c in cands:
            self.db.execute(
                "INSERT INTO screens(run_id,as_of,market,rank,symbol,name,yahoo,industry,setup,why,score,score_parts,"
                "to_llm,metrics_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (rid, as_of, market, c["rank"], c["symbol"], c["name"], c["yahoo"], c["industry"], c["setup"],
                 c["why"], c["score"], _j(c["score_parts"]), int(c["to_llm"]), _j(c["metrics"])))
        self.db.commit()
        return rid

    def latest_screen(self, market: str, max_age_days: int = 3) -> List[sqlite3.Row]:
        cutoff = (date.today() - timedelta(days=max_age_days)).isoformat()
        run = self.db.execute("SELECT * FROM screen_runs WHERE market=? AND as_of>=? ORDER BY as_of DESC, id DESC LIMIT 1",
                              (market, cutoff)).fetchone()
        if not run:
            return []
        return list(self.db.execute("SELECT * FROM screens WHERE run_id=? ORDER BY rank", (run["id"],)))

    def screens_between(self, market: str, start: str, end: str) -> List[sqlite3.Row]:
        return list(self.db.execute("SELECT * FROM screens WHERE market=? AND as_of>=? AND as_of<? ORDER BY as_of, rank",
                                    (market, start, end)))

    # ------------------------------------------------------------------ etc
    def log_broker(self, kind: str, req: Dict, resp) -> None:
        self.db.execute("INSERT INTO broker_log(ts,kind,request_json,response_json) VALUES(?,?,?,?)",
                        (_now(), kind, _j(req), _j(resp)))
        self.db.commit()


def _migrate(path: Path) -> None:
    """v1(초기 시험판) DB는 백업으로 옮기고 새로 만든다."""
    if not path.exists():
        return
    con = sqlite3.connect(str(path))
    try:
        has_meta = con.execute("SELECT 1 FROM sqlite_master WHERE name='meta'").fetchone()
        ver = con.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone() if has_meta else None
    finally:
        con.close()
    if not ver or int(ver[0]) < SCHEMA_VERSION:
        backup = path.with_suffix(f".v1-{datetime.now():%Y%m%d%H%M%S}.bak")
        shutil.move(str(path), str(backup))
        print(f"구버전 일지를 백업했습니다: {backup}")


def _j(x) -> str:
    return json.dumps(x, ensure_ascii=False, default=str)


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")
