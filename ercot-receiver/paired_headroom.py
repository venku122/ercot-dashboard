"""Overview headroom from native Supply and Demand observations only."""
from bisect import bisect_right
from collections import Counter
import math
import re
from urllib.parse import parse_qs

DAY = 86400
WEEK = 7 * DAY
KEYS = ("supply-demand.available-capacity", "supply-demand.demand")


class TileBackfillIncomplete(RuntimeError):
    """Series metadata is still being backfilled."""


def pairs(capacity, demand):
    # Ambiguous duplicates cannot establish which two observations belong together.
    def unique(rows):
        counts = Counter(row[0] for row in rows)
        return {ts: value for ts, value, _ in rows if counts[ts] == 1 and math.isfinite(value)}

    supply = unique(capacity)
    return [[ts, supply[ts] - value] for ts, value in unique(demand).items() if ts in supply]


def project(rows, start, end, statistics, sample, cadence):
    stats = statistics(rows)
    gaps = [b[0] for a, b in zip(rows, rows[1:]) if b[0] - a[0] > cadence * 1.5]
    # Never integrate through an unknown interval.
    if gaps:
        stats["energy_mwh"] = None
    points = sample(rows, 1198)
    if rows and points[0] != rows[0]:
        points.insert(0, rows[0])
    if rows and points[-1] != rows[-1]:
        points.append(rows[-1])
    breaks = [b[0] for a, b in zip(points, points[1:])
              if bisect_right(gaps, b[0]) != bisect_right(gaps, a[0])]
    return {"points": points, "breaks": breaks, "basis": "native_timestamp_pairs",
            "meta": {"since": start, "until": end, "bucket_seconds": cadence, "stats": stats}}


def serve(handler, query, conn, catalog, statistics, sample):
    try:
        params = parse_qs(query, keep_blank_values=True, strict_parsing=True, max_num_fields=3)
        realtime = params.pop("source", ["supply"])
        if realtime not in (["supply"], ["realtime"]):
            raise ValueError
        realtime = realtime == ["realtime"]
        if set(params) != {"since", "until"} or not all(
            len(v) == 1 and re.fullmatch("[0-9]{1,10}", v[0]) for v in params.values()
        ):
            raise ValueError
        start, end = (int(params[key][0]) for key in ("since", "until"))
        if not 0 < end - start <= 367 * DAY:
            raise ValueError
    except ValueError:
        return handler._send_json(400, {"error": "invalid_headroom_window"}, cache_control="no-store")
    rows, cadence = read_pairs(handler, conn, catalog, start, end, realtime)
    handler._send_json(200, project(rows, start, end, statistics, sample, cadence), cache_control="no-store")


def read_pairs(handler, conn, catalog, start, end, realtime):
    app = handler._app_server()
    definitions = [catalog[key] for key in KEYS]
    if realtime:
        definitions = [{"metric": "ercot.Real_Time_Data." + name, "match": "exact", "tags": []}
                       for name in ("Total_System_Capacity", "Actual_System_Demand")]
    cadence = 60 if realtime else 300
    metrics = {entry["metric"] for entry in definitions}

    def block(left):
        right = left + WEEK
        key = f"tile:paired-headroom:v1:{cadence}:{left}"
        cached = app.cache.get(key)
        if cached is not None:
            return cached
        generation = app.cache.snapshot_generation()

        def build():
            result = pairs(*(handler._tile_storage_points(conn, entry, left, right)[0]
                             for entry in definitions))
            app.cache.set_if_generation(key, result, generation, metrics,
                                        {metric: (left, right - 1) for metric in metrics},
                                        ttl_seconds=3600, category="tile:paired")
            return result

        return app.singleflight.do((key, generation), build)[0]

    rows = [row for left in range(start // WEEK * WEEK, end + 1, WEEK)
            for row in block(left) if start <= row[0] <= end]
    return rows, cadence
