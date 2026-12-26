"""Offline moving-window replay. Run with the receiver directory on PYTHONPATH."""
import hashlib
import json
import sqlite3
import statistics
import time
from types import SimpleNamespace
from unittest.mock import patch

import server


def replay(cadence):
    cache = server.Cache(10, 1024)
    app = SimpleNamespace(cache=cache, singleflight=server.SingleFlight())
    digest = hashlib.sha256()
    reads = 0
    samples = []
    db = sqlite3.connect(":memory:")
    db.execute("CREATE TABLE samples(ts INTEGER PRIMARY KEY, value INTEGER)")
    db.executemany("INSERT INTO samples VALUES (?, ?)",
                   ((ts, ts % 43) for ts in range(1798155000, 1798266000, cadence)))

    def query(left, right):
        nonlocal reads
        reads += 1
        return [list(row) for row in db.execute(
            "SELECT ts, value FROM samples WHERE ts BETWEEN ? AND ? ORDER BY ts", (left, right)
        )]

    for tick in range(90):
        now = 1798257650 + 60 * tick
        with patch.object(server.time, "time", return_value=now):
            start = time.perf_counter()
            for i in range(16):
                result = server.performance.live_window(
                    app, query, server.series_statistics, "metric" + str(i), [],
                    now - 86400, now, 145, "minmax", [], server.downsample_minmax,
                )
                if i == 0:
                    digest.update(json.dumps(result, sort_keys=True).encode())
            samples.append((time.perf_counter() - start) * 1000)
    db.close()
    return {
        "reads": reads, "entries": len(cache.data),
        "evictions": sum(n for k, n in cache.counters.items() if k.endswith("_evictions")),
        "sample_digest": digest.hexdigest(),
        "median_ms": round(statistics.median(samples), 3),
        "p95_ms": round(sorted(samples)[85], 3),
        "hits": cache.hits, "misses": cache.misses,
    }


if __name__ == "__main__":
    print(json.dumps({step: replay(step) for step in (300, 60, 5)}))
