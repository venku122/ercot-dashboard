import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import diagnostic_rollup as rollup
import server


DEMAND = "ercot.supply_demand.demand_mw"
INSERT = "INSERT INTO metrics(metric_name,ts,value,series_id) VALUES (?,100,1,?)"


class DiagnosticRollupTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "metrics.db"
        self.conn = self.connect()
        server.init_db(self.conn)

    def connect(self):
        conn = sqlite3.connect(self.path, timeout=0.2)
        self.addCleanup(conn.close)
        return conn

    def test_upgrade_does_not_count_or_assume_contiguous_ids(self):
        c = self.conn
        for (name,) in c.execute(
            "SELECT name FROM sqlite_schema WHERE type='trigger' AND name GLOB 'diagnostic_*'"
        ).fetchall():
            c.execute(f"DROP TRIGGER {name}")
        c.execute("DROP TABLE diagnostic_totals")
        c.execute("DROP TABLE diagnostic_missing")
        c.executemany(INSERT, [(DEMAND, None), ("old", 1), ("private", None)])
        c.execute("DELETE FROM metrics WHERE id=2")
        c.commit()
        queries = []
        c.set_trace_callback(queries.append)
        with patch.object(server, "SERIES_BACKFILL_MAX_BATCHES", 0):
            server.init_db(c)
            server.init_db(c)
        self.assertFalse(any("count(*) from metrics" in q.lower() for q in queries))
        self.assertIsNone(c.execute("SELECT verified_at FROM diagnostic_totals").fetchone()[0])
        with patch.object(server, "DB_PATH", self.path):
            result = server.diagnostic_counts()
        self.assertEqual(result["rows"], 2)
        self.assertEqual(result["normalized_series"], {
            "ready": False, "unassigned_rows": 2,
            "blocked_tile_series": [{"metric": DEMAND, "unassigned_rows": 1}],
        })
        self.assertEqual(server.backfill_metric_series(c, commit_each_batch=True), 2)
        with patch.object(server, "backfill_metric_series", side_effect=AssertionError):
            server.init_db(c)
        with patch.object(rollup, "_measure", side_effect=AssertionError):
            self.assertEqual(rollup.snapshot(c, result["counts_as_of"])[:2], (2, {}))

    def test_ingest_replays_revisions_rollbacks_and_manual_repairs(self):
        c = self.conn
        self.assertEqual(rollup.snapshot(c, 100), (0, {}, 100))
        point = {"timestamp": 100, "value": 50000, "dedupe_key": "fixture"}
        payload = [{"metric_name": DEMAND, "points": [point]}]
        for value in (50000, 50000, 50001):
            point["value"] = value
            server.ingest_metrics(c, payload, current_ts=101)
        self.assertEqual(rollup.snapshot(c, 101), (1, {}, 100))
        c.execute(INSERT, (DEMAND, None))
        c.execute("DELETE FROM metrics")
        c.rollback()
        self.assertEqual(rollup.snapshot(c, 102), (1, {}, 100))
        c.execute("UPDATE metrics SET series_id=NULL")
        c.execute("UPDATE metrics SET metric_name='renamed'")
        c.commit()
        self.assertEqual(rollup.snapshot(c, 103), (1, {"renamed": 1}, 100))
        c.execute("DELETE FROM metrics")
        c.commit()
        self.assertEqual(rollup.snapshot(c, 104), (0, {}, 100))

    def test_batch_counter_rolls_back_on_failure_and_old_writers_still_count(self):
        c = self.conn
        rollup.snapshot(c, 10)
        payload = [{"metric_name": DEMAND, "points": [
            {"timestamp": i, "value": 42, "dedupe_key": str(i)} for i in range(100, 300)
        ]}]
        c.execute("""
            CREATE TRIGGER fail_mid_batch BEFORE INSERT ON metrics WHEN NEW.ts=150
            BEGIN SELECT RAISE(ABORT, 'test failure'); END
        """)
        with self.assertRaises(sqlite3.IntegrityError):
            server.ingest_metrics(c, payload, current_ts=300)
        self.assertEqual(rollup.snapshot(c, 11), (0, {}, 10))
        self.assertEqual(c.execute("SELECT batching FROM diagnostic_totals").fetchone()[0], 0)
        c.execute("DROP TRIGGER fail_mid_batch")
        server.ingest_metrics(c, payload, current_ts=300)
        server.ingest_metrics(c, payload, current_ts=300)
        with self.connect() as other:
            other.execute(INSERT, ("old_writer", 1))
        self.assertEqual(rollup.snapshot(c, 12), (201, {}, 10))
        self.assertEqual(rollup._measure(c), (201, {}))

    def test_warm_reads_do_not_access_metrics(self):
        c = self.conn
        c.execute(INSERT, (DEMAND, None))
        c.commit()
        rollup.snapshot(c, 10)
        c.set_authorizer(lambda op, table, *_: sqlite3.SQLITE_DENY
                         if op == sqlite3.SQLITE_READ and table == "metrics" else sqlite3.SQLITE_OK)
        self.assertEqual(rollup.snapshot(c, 20), (1, {DEMAND: 1}, 10))

    def test_reconciliation_merges_concurrent_changes_and_repairs_drift(self):
        c, other = self.conn, self.connect()
        c.executemany(INSERT, [(DEMAND, None), ("old", 1)])
        c.commit()
        rollup.snapshot(c, 10)
        c.execute("UPDATE diagnostic_totals SET n = 999")
        c.execute("UPDATE diagnostic_missing SET n = 8")
        c.commit()
        measure = rollup._measure

        def concurrent_read(conn):
            with other:
                other.execute("UPDATE metrics SET series_id=3 WHERE series_id IS NULL")
                other.execute("DELETE FROM metrics WHERE metric_name='old'")
                other.executemany(INSERT, [("late", None), ("late", None)])
            return measure(conn)

        now = 10 + rollup.VERIFY_SECONDS
        with patch.object(rollup, "_measure", concurrent_read):
            self.assertEqual(rollup.snapshot(c, now), (3, {"late": 2}, now))
        self.assertEqual(rollup.snapshot(c, now + 1)[:2], measure(c))

    def test_concurrent_verification_applies_a_correction_only_once(self):
        c, other = self.conn, self.connect()
        c.execute("UPDATE diagnostic_totals SET n = 999")
        c.commit()
        measure = rollup._measure

        def overlapping(conn):
            with patch.object(rollup, "_measure", measure):
                self.assertEqual(rollup.snapshot(other, 101), (0, {}, 101))
            return measure(conn)

        with patch.object(rollup, "_measure", overlapping):
            self.assertEqual(rollup.snapshot(c, 100), (0, {}, 101))

    def test_lost_trigger_or_interrupted_seed_retries_without_publishing_drift(self):
        c = self.conn
        rollup.snapshot(c, 10)
        c.execute("DROP TRIGGER diagnostic_insert")
        c.execute(INSERT, ("late", 1))
        c.commit()
        rollup.install(c)
        with patch.object(rollup, "_measure", side_effect=sqlite3.OperationalError):
            with self.assertRaises(sqlite3.OperationalError):
                rollup.snapshot(c, 11)
        self.assertFalse(c.in_transaction)
        self.assertIsNone(c.execute("SELECT verified_at FROM diagnostic_totals").fetchone()[0])
        self.assertEqual(rollup.snapshot(self.connect(), 12), (1, {}, 12))
