import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import server


class CacheTests(unittest.TestCase):
    def test_expire_before_capacity_and_ignore_old_expiry_after_replacement(self):
        cache = server.Cache(100, 20)
        with patch("receiver_cache.time.time", return_value=100):
            cache.set("old", "transient", ttl_seconds=1)
            for i in range(19):
                cache.set("plot:edge:" + str(i), i, ttl_seconds=1, category="live:edge")
            cache.set("old", "kept")
            for i in range(17):
                cache.set("tile:" + str(i), i)
        with patch("receiver_cache.time.time", return_value=102):
            cache.set("next", "new")
            self.assertEqual(cache.get("old"), "kept")
            self.assertEqual(cache.stats()["entries"], 19)
            self.assertEqual(cache.counters["edge_expired"], 2)
            self.assertEqual(cache.counters["history_evictions"], 0)
            for _ in range(500):
                cache.set("next", b"x")
            self.assertLessEqual(len(cache.expirations), 128 + 2 * len(cache.data))

    def test_byte_pressure_and_admission_control(self):
        c = server.Cache(60, max_bytes=32768)
        for i in range(10):
            c.set("plot:" + str(i), bytes(6000), {"m"})
        self.assertLessEqual(c.stats()["estimated_bytes"], c.max_bytes)
        self.assertGreater(c.counters["live_evictions"], 0)
        c.set("large", bytes(12000))
        self.assertIsNone(c.get("large"))
        self.assertEqual(c.counters["other_bypasses"], 1)
        c.invalidate({"m"})
        self.assertEqual(c.stats()["estimated_bytes"], 0)
        self.assertFalse(c.by_dependency)

    def test_scans_protect_reused_history_and_allow_new_hot_data(self):
        c = server.Cache(60, 20)
        c.set("tile:hot", 1)
        self.assertEqual(c.get("tile:hot"), 1)
        for i in range(80):
            c.set("tile:" + str(i), i)
        self.assertEqual(c.get("tile:hot"), 1)
        self.assertEqual(c.get("tile:79"), 79)
        self.assertEqual(c.stats()["entries"], 20)
        with patch.dict(os.environ, CACHE_POOL_WEIGHTS="1,0,1,1"):
            with self.assertRaises(ValueError):
                server.Cache(60)

    def test_fill_guards_include_both_endpoints_and_fail_closed_after_log_wrap(self):
        c = server.Cache(60)
        def write(version):
            return c.set_if_generation("key", 42, version, {"a", "b"}, {"a": (10, 20)})
        version = c.snapshot_generation()
        c.invalidate({"c"})
        c.invalidate_changes({"a": [(0, 9), (21, 25)]})
        self.assertTrue(write(version))
        for change in (10, 20):
            version = c.snapshot_generation()
            c.invalidate_changes({"a": [(change, change)]})
            self.assertFalse(write(version))
            self.assertIsNone(c.get("key"))
        version = c.snapshot_generation()
        c.invalidate({"b"})
        self.assertFalse(write(version))
        version = c.snapshot_generation()
        for _ in range(130):
            c.invalidate({"z"})
        self.assertFalse(write(version))

    def test_clipping_reuse_and_correction_at_leading_edge(self):
        app = SimpleNamespace(cache=server.Cache(60), singleflight=server.SingleFlight())
        points = [[1, 10000], [8, 2], [9, 7], [10, 9], [97, 5]]
        reads = []
        def query(start, end):
            reads.append((start, end))
            return [row[:] for row in points if start <= row[0] <= end]

        def window(start):
            return server.performance.live_window(
                app, query, server.series_statistics, "a", [], start, 100, 2, "minmax",
                [], server.downsample_minmax,
            )[1]
        self.assertEqual(window(8)["maximum"], 9)
        self.assertEqual(window(10)["count"], 2)
        self.assertEqual(reads, [(0, 95), (96, 100)])
        points[3][1] = 18
        app.cache.invalidate_changes({"a": [(10, 10)]})
        self.assertEqual(window(10)["maximum"], 18)
        self.assertEqual(len(reads), 3)
