"""Transactional diagnostic counters. Only the background worker reconciles."""

from collections import Counter
from contextlib import contextmanager


VERIFY_SECONDS = 24 * 3600

# Keep the common path (normalized inserts) to one integer update. Missing
# rows are grouped by name, so readiness does not depend on the catalog version.
_TRIGGERS = {
    "insert": (
        "INSERT", "WHEN (SELECT batching=0 FROM diagnostic_totals)",
        "UPDATE diagnostic_totals SET n = n + 1;",
    ),
    "delete": ("DELETE", "", "UPDATE diagnostic_totals SET n = n - 1;"),
}
for _row, _event, _delta in (("NEW", "INSERT", 1), ("OLD", "DELETE", -1)):
    _body = f"""
        INSERT INTO diagnostic_missing(metric_name, n) VALUES ({_row}.metric_name, {_delta})
        ON CONFLICT(metric_name) DO UPDATE SET n = n + excluded.n;
        DELETE FROM diagnostic_missing WHERE metric_name = {_row}.metric_name AND n = 0;
    """
    _condition = f"WHEN {_row}.series_id IS NULL"
    _TRIGGERS[f"missing_{_event}"] = (_event, _condition, _body)
    _TRIGGERS[f"change_{_row}"] = (
        "UPDATE OF metric_name, series_id", _condition, _body,
    )


@contextmanager
def _transaction(conn, *, write=False):
    conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
    try:
        yield
        conn.commit()
    except BaseException:
        conn.rollback()
        raise


def install(conn):
    """Install atomically, without counting a legacy database at startup."""
    with _transaction(conn, write=True):
        prior = {row[0] for row in conn.execute(
            "SELECT name FROM sqlite_schema WHERE name GLOB 'diagnostic_*'"
        )}
        conn.execute("""
            CREATE TABLE IF NOT EXISTS diagnostic_totals (
                singleton INTEGER PRIMARY KEY CHECK (singleton=1),
                n INTEGER NOT NULL, batching INTEGER NOT NULL,
                verified_at INTEGER, generation INTEGER NOT NULL
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS diagnostic_missing (
                metric_name TEXT PRIMARY KEY, n INTEGER NOT NULL
            ) WITHOUT ROWID
        """)
        conn.execute("INSERT OR IGNORE INTO diagnostic_totals VALUES (1, 0, 0, NULL, 0)")
        for name, (event, condition, body) in _TRIGGERS.items():
            conn.execute(f"""
                CREATE TRIGGER IF NOT EXISTS diagnostic_{name} AFTER {event} ON metrics
                {condition} BEGIN {body} END
            """)
        required = {"diagnostic_missing", "diagnostic_totals"} | {
            f"diagnostic_{name}" for name in _TRIGGERS
        }
        if not required <= prior:
            # A missing trigger means some deltas may have been lost. Never
            # publish those as a valid snapshot, even after an interrupted boot.
            conn.execute("UPDATE diagnostic_totals SET verified_at=NULL, generation=generation+1")


def _read(conn):
    n, verified, generation = conn.execute(
        "SELECT n, verified_at, generation FROM diagnostic_totals"
    ).fetchone()
    missing = Counter(dict(conn.execute("SELECT metric_name,n FROM diagnostic_missing")))
    return n, missing, verified, generation


def _measure(conn):
    total = conn.execute("SELECT count(*) FROM metrics").fetchone()[0]
    missing = Counter(dict(conn.execute("""
        SELECT metric_name, count(*) FROM metrics INDEXED BY idx_metrics_unbackfilled_name
        WHERE series_id IS NULL GROUP BY metric_name
    """)))
    return total, missing


def snapshot(conn, now):
    """Verify at most daily. The normal read does not touch the metrics table."""
    with _transaction(conn):
        total, missing, verified, generation = _read(conn)
        if (verified is not None and 0 <= now - verified < VERIFY_SECONDS
                and total >= sum(missing.values()) and all(n > 0 for n in missing.values())):
            return total, missing, verified
        # Both measurements see the same WAL snapshot. Only the discrepancy
        # needs applying, so concurrent inserts/backfill are never overwritten.
        measured, grouped = _measure(conn)
        grouped.subtract(missing)
    with _transaction(conn, write=True):
        current, pending, verified, revision = _read(conn)
        if generation != revision:
            if verified is None:
                raise RuntimeError("diagnostic schema changed during reconciliation")
            return current, pending, verified
        conn.execute("""
            UPDATE diagnostic_totals SET n=n+?, verified_at=?, generation=generation+1
        """, (measured - total, now))
        conn.executemany("""
            INSERT INTO diagnostic_missing(metric_name,n) VALUES (?,?)
            ON CONFLICT(metric_name) DO UPDATE SET n=n+excluded.n
        """, ((name, delta) for name, delta in grouped.items() if delta))
        conn.execute("DELETE FROM diagnostic_missing WHERE n=0")
        return current + measured - total, pending + grouped, now
