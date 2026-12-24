import unittest
from check_ercot_health import CADENCE, problems


class HealthTests(unittest.TestCase):
    def test_frozen_payload_missing_source_failure_and_recovery(self):
        now = 1700000000
        sources = [
            dict(source_id=name, last_success_ts=now, updated_at=now,
                 freshness_state="fresh", collection_state="healthy")
            for name in CADENCE
        ]
        payload = dict(as_of=now, sources=sources)
        self.assertEqual(problems(payload, now), [])
        self.assertTrue(problems(payload, now + 3600))
        self.assertTrue(problems(dict(as_of=now, sources=sources[1:]), now))
        grid = sources[0]
        grid["missing_fields"] = ["frequency"]
        self.assertIn("ercot_realtime missing required fields", problems(payload, now))
        grid["missing_fields"] = []
        self.assertEqual(problems(payload, now), [])
        for field, value in [
            ("last_success_ts", now - 600), ("updated_at", now - 600),
            ("last_success_ts", now + 120), ("collection_state", "failed"),
            ("freshness_state", "stale"),
        ]:
            old = grid[field]
            grid[field] = value
            self.assertTrue(problems(payload, now), field)
            grid[field] = old
            self.assertEqual(problems(payload, now), [])

    def test_forecast_inventory_failure_and_recovery(self):
        now = 1700000000
        sources = {
            name: dict(source_id=name, last_success_ts=now, updated_at=now,
                       freshness_state="fresh", collection_state="healthy")
            for name in CADENCE
        }
        payload = dict(as_of=now, sources=list(sources.values()))
        for name in ("ercot_public_np3_565_weather_zone_forecast",
                     "ercot_public_np3_763_system_adequacy",
                     "ercot_public_np6_345_weather_zone_actual_load",
                     "ercot_mis_np4_732", "ercot_mis_np4_737"):
            row = sources[name]
            row.update(consecutive_failures=1, collection_state="delayed")
            self.assertEqual(problems(payload, now), [f"{name} latest publication check failed"])
            row.update(consecutive_failures=0, collection_state="healthy")
            self.assertEqual(problems(payload, now), [])
        sources["ercot_public_np6_345_weather_zone_actual_load"]["availability_status"] = "empty"
        self.assertEqual(problems(payload, now), [])
