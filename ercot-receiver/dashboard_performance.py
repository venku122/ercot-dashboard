"""Bounded live window projections and process-local performance diagnostics."""
import bisect
import gzip
import hashlib
import json
import math
import re
import threading
import time
from collections import Counter


def compact(value):
    return json.dumps(value, separators=(",", ":"), sort_keys=True).encode()


def project(rows, step, mode, statistics):
    """Build the plot and exact summary together from ordered native samples."""
    points = []
    i = 0
    while i < len(rows):
        start = rows[i][0] // step * step
        j = i + 1
        while j < len(rows) and rows[j][0] < start + step:
            j += 1
        if mode == "minmax":
            low = min(range(i, j), key=lambda k: rows[k][1])
            high = max(range(i, j), key=lambda k: rows[k][1])
            points.extend(rows[k] for k in sorted({low, high}))
        else:
            points.append([start, sum(row[1] for row in rows[i:j]) / (j - i)])
        i = j
    stats = statistics(rows)
    return (points, hashlib.sha256(compact(points)).hexdigest()[:32],
            stats, rows[0] if rows else None, rows[-1] if rows else None)


def combine(parts, statistics):
    """Include the trapezoid crossing each non-empty segment boundary exactly once."""
    result = statistics([])
    previous = None
    energy = 0.0
    totals = []
    for _, _, stats, first, last in parts:
        if not first:
            continue
        if previous:
            energy += (previous[1] + first[1]) / 2 * ((first[0] - previous[0]) / 3600)
        energy += stats["energy_mwh"] or 0
        previous = last
        for key, choose in (("minimum", min), ("maximum", max)):
            result[key] = choose(result[key], stats[key]) if result["count"] else stats[key]
        result["latest"] = last[1]
        totals.append(stats["average"] * stats["count"])
        result["count"] += stats["count"]
    if result["count"]:
        result["average"] = math.fsum(totals) / result["count"]
    if result["count"] > 1:
        result["energy_mwh"] = energy
    return result


def live_window(app, query, statistics, metric, tags, start, end, step, mode, previous, downsample):
    # Align to complete plot buckets. Rebuild both partial edges. A missing
    # sample never implies a missing request. The client retains blocks by digest.
    width = step * 48
    known = set(previous) if isinstance(previous, list) and len(previous) <= 40 and all(
        isinstance(v, str) and len(v) == 32 for v in previous
    ) else set()
    parts = []
    for boundary in range(start // width * width, end + 1, width):
        left, right = max(start, boundary), min(end, boundary + width - 1)
        # The leading boundary moves every refresh. Reuse its aligned raw
        # observations and clip BEFORE projecting so extrema, energy and
        # counts never include observations outside the requested interval.
        # Bound extra SQL work on long, high-frequency requests.
        leading = left > boundary and right == boundary + width - 1 and width <= 7200
        complete = right - left + 1 == width
        if leading:
            key = "plot:raw:" + json.dumps([metric, tags, boundary, right])
        else:
            prefix = "plot:" if complete else "plot:edge:"
            key = prefix + json.dumps([metric, tags, left, right, mode, step])
        cached = app.cache.get(key)
        if cached is None:
            generation = app.cache.snapshot_generation()

            def build():
                first = boundary if leading else left
                rows = query(first, right)
                value = rows if leading else project(rows, step, mode, statistics)
                if not leading or len(rows) <= 7200:
                    app.cache.set_if_generation(
                        key, value, generation, {metric}, {metric: (first, right)},
                        ttl_seconds=3600 if complete or leading else 45,
                        category="live:raw" if leading else "live:interior" if complete else "live:edge",
                    )
                return value
            cached, _ = app.singleflight.do((key, generation), build)
        if leading:
            index = bisect.bisect_left(cached, left, key=lambda row: row[0])
            cached = project(cached[index:], step, mode, statistics)
        parts.append(cached)
    blocks = [{"id": digest, **({} if digest in known else {"points": points})}
              for points, digest, *_ in parts if points]
    # The two partial buckets can push the plot past its point budget.
    # Preserve the legacy final min/max projection without retransmitting
    # unchanged blocks when the sample selected at an edge changes.
    omitted = []
    if sum(len(part[0]) for part in parts) > 1200:
        raw = [point for part in parts for point in part[0]]
        selected = iter(downsample(raw, 1200))
        current = next(selected, None)
        for i, point in enumerate(raw):
            if point == current:
                current = next(selected, None)
            else:
                omitted.append(i)
    return blocks, combine(parts, statistics), omitted


class Diagnostics:
    def __init__(self):
        self.lock = threading.Lock()
        self.snapshot = {"rows": None, "counts_as_of": None, "normalized_series": None}
        self.running = False
        self.worker = None
        self.next_check = 0
        self.histograms = Counter()

    def record(self, payload):
        if not isinstance(payload, dict):
            return False
        device, window = payload.get("device"), payload.get("window")
        if device not in ("mobile", "desktop") or window not in ("day", "week", "long"):
            return False
        values = payload.get("values")
        if not isinstance(values, dict) or not values or not set(values) <= {
            "chart", "shift_milli", "largest_paint", "interaction", "range"
        } or any(type(v) is not int or not 0 <= v <= 120000 for v in values.values()):
            return False
        with self.lock:
            for key, value in values.items():
                upper = next(n for n in (50, 100, 200, 300, 500, 750, 1000, 1500, 2500, 5000, 120000) if value <= n)
                self.histograms[f"{device}.{window}.{key}.{upper}"] += 1
        return True

    def read(self, load):
        with self.lock:
            if not self.running and time.monotonic() >= self.next_check:
                self.running = True
                self.worker = threading.Thread(target=self._update, args=(load,), daemon=True)
                self.worker.start()
            return {**self.snapshot, "refreshing": self.running, "browser_histograms": dict(self.histograms)}

    def _update(self, load):
        try:
            snapshot = load()
        except Exception:
            with self.lock:
                self.next_check = time.monotonic() + 60
                self.snapshot["refresh_failed"] = True
        else:
            with self.lock:
                self.snapshot = snapshot
                self.next_check = time.monotonic() + 300
        finally:
            with self.lock:
                self.running = False


def bundle(handler, parsed, catalog, spans):
    """Resolve a mutable address to an immutable, content-addressed gzip file."""
    app = handler._app_server()
    def error(code):
        handler._send_json(code, {"error": "invalid_history_bundle"}, cache_control="no-store")
    match = re.fullmatch(r"/api/v2/history/([a-z0-9.-]+)/([a-z0-9.~]+)(?:/([a-f0-9]{64})\.json\.gz)?", parsed.path)
    if not match or parsed.query or parsed.params or len(parsed.path) > 420:
        return error(400)
    series, parts, expected = match.groups()
    definition = catalog.get(series)
    if not definition or parts.count("~") >= 8:
        return error(400)
    tiles = []
    for token in parts.split("~"):
        part = re.fullmatch(r"(1h|1d)\.(0|[1-9][0-9]{0,9})\.(native|5m|15m|1h)", token)
        if not part:
            return error(400)
        span, start, lod = part.groups()
        start = int(start)
        if start % spans[span] or lod not in definition["supported_lods"] or (
            tiles and start != tiles[-1][2]
        ):
            return error(400)
        tiles.append((span, start, start + spans[span], lod))
    key = f"bundle:{series}/{parts}"
    cached = app.cache.get(key)
    if cached is None:
        generation = app.cache.snapshot_generation()
        def build():
            entries, dependencies = [], set()
            for span, start, _, lod in tiles:
                payload, deps, _ = handler._generate_tile(definition, span, start, lod)
                entries.append(payload)
                dependencies.update(deps)
            data = compact(entries)
            version = hashlib.sha256(data).hexdigest()
            result = version, gzip.compress(data, compresslevel=3, mtime=0)
            bounds = (tiles[0][1], tiles[-1][2] - 1)
            app.cache.set_if_generation(key, result, generation, dependencies,
                {dep: bounds for dep in dependencies}, ttl_seconds=3600, category="tile:bundle")
            return result
        cached, _ = app.singleflight.do((key, generation), build)
    digest, body = cached
    if not expected:
        # A client retaining the verified bundle can cheaply check for corrections.
        # Never cache the redirect, which would pin the old revision.
        tag = f'"{digest}"'
        unchanged = handler._matches_etag(tag)
        handler.send_response(304 if unchanged else 302)
        handler.send_header("ETag", tag)
        handler.send_header("Cache-Control", "no-store")
        handler.send_header("CDN-Cache-Control", "no-store")
        handler._set_cors_headers()
        if not unchanged:
            handler.send_header("Location", f"{parsed.path}/{digest}.json.gz")
            handler.send_header("Content-Length", "0")
        handler.end_headers()
        return
    if expected != digest:
        return error(409)
    handler._send_bytes(
        200, body, "application/json", "public, max-age=31536000, immutable",
        etag_value=digest, extra_headers={"Content-Encoding": "gzip"},
    )
