"""Current real-time SPP cross-section, independent of the historical chart window."""
import json
import math

# Same published hubs, hub averages and load zones as ercot-collector/prices.ts.
POINTS = (
    "HB_BUSAVG HB_HOUSTON HB_HUBAVG HB_NORTH HB_PAN HB_SOUTH HB_WEST "
    "LZ_AEN LZ_CPS LZ_HOUSTON LZ_LCRA LZ_NORTH LZ_RAYBN LZ_SOUTH LZ_WEST"
).split()
TAGS = tuple(json.dumps(["ercot_region:" + name]) for name in POINTS)
INTERVAL = 900
WINDOW = 3 * 86400


def settlement_snapshot(conn, now):
    # Join the current revision only. A timestamp on a quarter-hour boundary
    # alone is not evidence of delivery, even for this exact product.
    # Drive the indexed time range from the small, fixed series allowlist.
    records = conn.execute(
        f"""
        WITH observations AS (
            SELECT s.tags_json, m.ts, m.value, e.revision, e.published_at,
                   e.retrieved_at, e.payload_hash
            FROM series s
            CROSS JOIN metrics m ON m.series_id = s.id
            CROSS JOIN point_evidence e ON e.metric_id = m.id
            WHERE s.metric_name='ercot.pricing' AND s.tags_json IN ({','.join('?' for _ in TAGS)})
              AND m.ts BETWEEN ? AND ? AND m.ts % 900 = 0
              AND e.source_id='ercot_pricing' AND e.time_basis='interval_end'
              AND e.value=m.value
              AND e.revision=(SELECT MAX(revision) FROM point_evidence WHERE metric_id=m.id)
        )
        SELECT * FROM observations WHERE ts=(SELECT MAX(ts) FROM observations)
        ORDER BY value DESC, tags_json
        """,
        (*TAGS, now - WINDOW, now),
    ).fetchall()
    rows = [
        {"tag": json.loads(tags)[0], "ts": ts, "value": value, "revision": rev,
         "published_at": published, "retrieved_at": retrieved, "payload_hash": digest}
        for tags, ts, value, rev, published, retrieved, digest in records
        if math.isfinite(value)
    ]
    end = rows[0]["ts"] if rows else None
    return {
        "metric": "ercot.pricing", "basis": "interval_end", "product": "real_time_spp",
        "interval_start": end - INTERVAL if end is not None else None,
        "interval_end": end, "expected": len(POINTS), "rows": rows, "as_of": now,
    }
