"""Process-local response cache. Ranges include both endpoints."""
from collections import Counter, OrderedDict, defaultdict, deque
from dataclasses import dataclass
import heapq
import math
import os
import sys
import threading
import time

import dashboard_performance as performance


CACHE_MAX_ENTRIES = int(os.environ.get("CACHE_MAX_ENTRIES", "1024"))
CACHE_MAX_BYTES = int(os.environ.get("CACHE_MAX_BYTES", str(64 * 1024 * 1024)))
POOLS = ("history", "live", "edge", "other")


def _weights():
    raw = os.environ.get("CACHE_POOL_WEIGHTS", "40,35,10,15")
    values = [float(v) for v in raw.split(",")]
    if len(values) != len(POOLS) or not all(math.isfinite(v) and v > 0 for v in values):
        raise ValueError("CACHE_POOL_WEIGHTS needs four positive weights")
    return dict(zip(POOLS, values))


def _pool(key, category):
    if category == "live:edge":
        return "edge"
    if key.startswith("plot:"):
        return "live"
    if key.startswith(("tile:", "bundle:", "series_chunk:", "chunk:")):
        return "history"
    return "other"


def _size(value):
    # Cache values are acyclic JSON trees, bytes, or projected point tuples.
    # Count shared objects conservatively. Avoid walking large byte buffers.
    size = sys.getsizeof(value)
    if isinstance(value, dict):
        return size + sum(sys.getsizeof(k) + _size(v) for k, v in value.items())
    if isinstance(value, (list, tuple)):
        return size + sum(map(_size, value))
    return size


@dataclass(slots=True)
class Entry:
    expires: float
    token: int
    value: object
    dependencies: frozenset
    ranges: dict
    category: str
    pool: str
    size: int


def _affected(bounds, changes):
    if bounds is None or changes is None:
        return True
    start, end = bounds
    return any(left <= end and right >= start for left, right in changes)


class Cache:
    def __init__(self, ttl_seconds, max_entries=CACHE_MAX_ENTRIES, max_bytes=CACHE_MAX_BYTES):
        self.ttl = ttl_seconds
        self.max_entries = max(1, max_entries)
        self.max_bytes = max(1, max_bytes)
        self.data = OrderedDict()
        self.lock = threading.Lock()
        self.hits = self.misses = self.generation = self.serial = self.bytes = 0
        self.counters = Counter()
        self.pool_bytes = Counter()
        self.weights = _weights()
        self.pools = {name: OrderedDict() for name in POOLS}
        self.expirations = []
        self.cold_history = OrderedDict()
        self.by_dependency = defaultdict(set)
        # A bounded log allows fills spanning unrelated writes. Old snapshots
        # and oversized change sets fall back to conservative rejection.
        self.changes = deque(maxlen=128)
        self.diagnostics = performance.Diagnostics()

    def _drop(self, key, reason=None):
        entry = self.data.pop(key)
        self.pools[entry.pool].pop(key)
        self.cold_history.pop(key, None)
        self.pool_bytes[entry.pool] -= entry.size
        self.bytes -= entry.size
        for dep in entry.dependencies:
            keys = self.by_dependency[dep]
            keys.remove(key)
            if not keys:
                del self.by_dependency[dep]
        if reason:
            self.counters[entry.pool + "_" + reason] += 1

    def _expire(self, now, limit=16):
        while limit and self.expirations and self.expirations[0][0] <= now:
            _, token, key = heapq.heappop(self.expirations)
            entry = self.data.get(key)
            if entry and entry.token == token:
                self._drop(key, "expired")
            limit -= 1

    def get(self, key):
        with self.lock:
            now = time.time()
            self._expire(now)
            entry = self.data.get(key)
            if entry and entry.expires <= now:
                self._drop(key, "expired")
                entry = None
            if entry is None:
                pool = _pool(key, "live:edge" if key.startswith("plot:edge:") else None)
                self.counters[pool + "_misses"] += 1
                self.misses += 1
                return None
            self.cold_history.pop(key, None)
            self.data.move_to_end(key)
            self.pools[entry.pool].move_to_end(key)
            self.counters[entry.pool + "_hits"] += 1
            self.hits += 1
            return entry.value

    def snapshot_generation(self):
        with self.lock:
            return self.generation

    def _valid(self, generation, dependencies, ranges):
        if generation is None or generation == self.generation:
            return True
        if not dependencies or not 0 < self.generation - generation <= len(self.changes):
            return False
        for version, changes in reversed(self.changes):
            if version <= generation:
                break
            if changes is None or any(
                dep in changes and _affected(ranges.get(dep), changes[dep])
                for dep in dependencies
            ):
                return False
        return True

    def set(self, key, value, dependencies=None, ranges=None, ttl_seconds=None, category="generic"):
        self.set_if_generation(key, value, None, dependencies, ranges, ttl_seconds, category)

    def set_if_generation(self, key, value, expected_generation, dependencies=None,
                          ranges=None, ttl_seconds=None, category="generic"):
        deps = frozenset(dependencies or ())
        ranges = dict(ranges or {})
        pool = _pool(key, category)
        ttl = self.ttl if ttl_seconds is None else ttl_seconds
        size = 512 + sys.getsizeof(key) + _size(value) + _size(ranges) + sum(map(sys.getsizeof, deps))
        with self.lock:
            if not self._valid(expected_generation, deps, ranges):
                self.counters[pool + "_races"] += 1
                return False
            now = time.time()
            self._expire(now)
            if key in self.data:
                self._drop(key)
            if ttl <= 0 or size > self.max_bytes // 4:
                self.counters[pool + "_bypasses"] += 1
                return False
            self.serial += 1
            entry = Entry(now + ttl, self.serial, value, deps, ranges, category, pool, size)
            self.data[key] = entry
            self.pools[pool][key] = None
            if pool == "history":
                self.cold_history[key] = None
            for dep in deps:
                self.by_dependency[dep].add(key)
            self.bytes += size
            self.pool_bytes[pool] += size
            heapq.heappush(self.expirations, (entry.expires, self.serial, key))
            if len(self.expirations) > 2 * len(self.data) + 128:
                self.expirations = [(e.expires, e.token, k) for k, e in self.data.items()]
                heapq.heapify(self.expirations)
            self._trim(now)
            return key in self.data

    def _trim(self, now):
        if len(self.data) > self.max_entries or self.bytes > self.max_bytes:
            self._expire(now, len(self.expirations))
        # Bound churn from partial windows even when other pools are idle.
        edges = self.pools["edge"]
        edge_fraction = self.weights["edge"] / sum(self.weights.values())
        while len(edges) > max(1, int(self.max_entries * edge_fraction)):
            self._drop(next(iter(edges)), "evictions")
        while len(self.data) > self.max_entries or self.bytes > self.max_bytes:
            if self.max_entries < 16:
                self._drop(next(iter(self.data)), "evictions")
                continue
            pressure = self.pool_bytes if self.bytes > self.max_bytes else None
            pool = max(POOLS, key=lambda p: (
                pressure[p] if pressure else len(self.pools[p])
            ) / self.weights[p])
            # A sequential history scan should not flush the frequently
            # revisited working set. Reserve a probationary share for new keys.
            victims = self.pools[pool]
            if pool == "history" and len(self.cold_history) > len(victims) // 4:
                victims = self.cold_history
            self._drop(next(iter(victims)), "evictions")

    def invalidate(self, dependencies):
        self._invalidate(dict.fromkeys(dependencies))

    def invalidate_changes(self, changes):
        return self._invalidate(changes)

    def _invalidate(self, changes):
        if not changes:
            return {"entries": 0, "tile_entries": 0}
        with self.lock:
            self.generation += 1
            stamp = None
            if len(changes) <= 64:
                stamp = {dep: tuple(bounds) if bounds is not None and len(bounds) <= 16 else None
                         for dep, bounds in changes.items()}
            self.changes.append((self.generation, stamp))
            keys = set()
            for dep, updates in changes.items():
                for key in self.by_dependency.get(dep, ()):
                    if _affected(self.data[key].ranges.get(dep), updates):
                        keys.add(key)
            tiles = sum(self.data[k].category.startswith("tile:") for k in keys)
            for key in keys:
                self._drop(key, "invalidations")
            return {"entries": len(keys), "tile_entries": tiles}

    def stats(self):
        with self.lock:
            self._expire(time.time(), len(self.expirations))
            total = self.hits + self.misses
            return {
                "entries": len(self.data), "max_entries": self.max_entries,
                "estimated_bytes": self.bytes, "max_bytes": self.max_bytes,
                "pool_bytes": dict(self.pool_bytes),
                "hits": self.hits, "misses": self.misses, "pools": dict(self.counters),
                "hit_ratio": self.hits / total if total else 0.0,
                "categories": dict(Counter(e.category for e in self.data.values())),
                "generation": self.generation,
            }
