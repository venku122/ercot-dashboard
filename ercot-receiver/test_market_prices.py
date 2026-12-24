import sqlite3
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import server
from market_prices import settlement_snapshot


class SettlementSnapshotTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        server.init_db(self.db)
        self.end = 1793516400  # November 1, 2026 01:00 CST (second occurrence)

    def add(self, point, value, end=None, retrieved=None, basis="interval_end"):
        ts = end or self.end
        item = {
            "metric_name": "ercot.pricing",
            "tags": ["ercot_region:" + point],
            "points": [{"timestamp": ts, "value": value, "dedupe_key": f"pricing:{point}:{ts}"}],
        }
        if basis:
            item["provenance"] = {
                "source_id": "ercot_pricing",
                "time_basis": basis,
                "retrieved_at": retrieved or self.end + 300,
                "published_at": (retrieved or self.end + 300) - 10,
                "payload_hash": "a" * 64,
            }
        return server.ingest_metrics(self.db, [item], current_ts=self.end + 1800)

    def test_interval_membership_negative_spike_and_ties(self):
        self.add("HB_NORTH", -40, retrieved=self.end + 90)
        self.add("HB_WEST", 5000)
        self.add("HB_HOUSTON", -40)
        self.add("LZ_WEST", 8000, self.end - 900)
        self.add("LZ_NORTH", 9000, self.end + 900)
        self.add("LZ_AEN", 12000, basis=None)
        self.add("LZ_LCRA", 10000, basis="observation")
        self.add("HB_UNKNOWN", 15000)
        result = settlement_snapshot(self.db, self.end + 600)
        self.assertEqual(result["expected"], 15)
        self.assertEqual(result["interval_end"], self.end)
        self.assertEqual(result["interval_start"], self.end - 900)
        self.assertEqual([r["tag"] for r in result["rows"]],
                         ["ercot_region:HB_WEST", "ercot_region:HB_HOUSTON", "ercot_region:HB_NORTH"])
        self.assertEqual([r["value"] for r in result["rows"]], [5000, -40, -40])
        self.assertEqual(result["rows"][-1]["retrieved_at"], self.end + 90)
        self.assertEqual(len(settlement_snapshot(self.db, self.end + 1000)["rows"]), 1)

    def test_correction_retry_legacy_and_stale_window(self):
        self.add("HB_NORTH", 0, basis=None)
        self.assertEqual(settlement_snapshot(self.db, self.end + 300)["rows"], [])
        self.add("HB_WEST", -1)
        self.add("HB_WEST", -2, retrieved=self.end + 500)
        self.add("HB_WEST", -2, retrieved=self.end + 550)
        row, = settlement_snapshot(self.db, self.end + 600)["rows"]
        self.assertEqual((row["revision"], row["value"]), (2, -2))
        self.assertEqual(row["published_at"], self.end + 490)
        self.assertEqual(settlement_snapshot(self.db, self.end + 4 * 86400)["rows"], [])

    def test_ranking_route_isolates_interval_cache_and_refreshes_corrections(self):
        handler = server.Handler.__new__(server.Handler)
        handler.server = SimpleNamespace(cache=server.Cache(60))
        handler._rate_limit = Mock(return_value=True)
        handler._send_json = Mock()
        path = "/api/v1/ranking?metric=ercot.pricing&tag_prefix=ercot_region:"

        def get(query, status=200):
            handler.path = path + query
            handler._send_json.reset_mock()
            with patch.object(server, "get_db", return_value=self.db), \
                    patch.object(server, "now_ts", return_value=self.end + 600):
                handler.do_GET()
            handler._send_json.assert_called_once()
            code, body = handler._send_json.call_args.args
            self.assertEqual(code, status)
            return body

        self.add("HB_WEST", 15)
        self.add("HB_NORTH", -12)
        self.add("LZ_WEST", 40, basis=None)
        get("&basis=unknown", 400)
        self.assertNotIn("basis", get(""))
        query = "&basis=interval_end"
        self.assertEqual(len(get(query + "&limit=1")["rows"]), 1)
        self.assertEqual(len(get(query)["rows"]), 2)
        self.assertEqual(handler.server.cache.hits, 1)
        self.add("HB_WEST", 16, retrieved=self.end + 500)
        handler.server.cache.invalidate_changes({"ercot.pricing": [(self.end, self.end)]})
        self.assertEqual(get(query)["rows"][0]["value"], 16)
