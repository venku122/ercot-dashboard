# ERCOT Grid Monitor

Live ERCOT grid metrics with a self-hosted collector, receiver, and analytical dashboard UI.

Live site:

```
https://ercot.tarazevits.io
```

## What this is

Hello, I am a Texas resident and the health and status of the Texas power grid is of immense importance to me and my family. This project was originally created by @danopia and visualized in Datadog. This is a fork/reimplementation of that with self-hosted data collection and dashboards. Ironically, this site is hosted in Texas and if the Texas power grid goes down, so will this site!

## Using the dashboard

- Open **More → Layouts & alerts** to choose, order, and save favorite charts. Select **Standard overview** to restore the default, or start another layout. Up to 12 layouts are saved in this browser.
- Alerts are off by default. Choose active operations notices, negative Houston Hub prices, a Houston Hub price threshold, or a matched capacity-headroom threshold. Checks use live readings even while viewing history. Missing or stale inputs pause the affected checks. Alerts run while the dashboard is open and refreshing. Browser notifications require explicit permission, and background tabs may be suspended. There is no server-side delivery.
- Tap a chart to pin a time. With keyboard focus on a chart, use the arrows to move among observations, Home or End to jump, Enter or Space to pin, and Escape to clear. Gaps remain unavailable in comparisons.
- The settlement comparison uses the latest verified real-time 15-minute interval across up to 15 locations. Its CSV carries publication and retrieval times and revision evidence. The Overview price chart has history for Houston, North, and West.
- The historical demand panel compares the selected hourly peak with the same local hour on the previous 60 dates. It requires at least 30 qualifying peers. These highs and lows refer to the comparison window.

## Forecast recovery

The hourly load collector starts 45 seconds after launch. A retryable catalog failure triggers two further attempts with fresh API clients after 15 and 60 seconds, subject to bounded server backoff. Only a fully validated catalog from this process can be reused, for at most six hours. Authentication errors, invalid responses and withdrawn products invalidate the cache. A catalog HTTP 302 also clears the cache and triggers bounded retries against the original URL. The client never follows the redirect. The cache holds catalog metadata only. Each artifact is still fetched and validated.

Source diagnostics record catalog attempts, error codes, available HTTP status and cache age on fallback. Failed reads do not advance the successful checkpoint. Recovery uses two hours of overlap and a maximum 27-hour lookback, so longer outages can require a separate backfill. Outlook flags retained projections and withholds the compact summary when either core forecast is stale or unavailable.

## Quick start (Docker)

```bash
docker compose -f docker-compose.dev.yml up -d
```

The dashboard will be available at:

```text
http://localhost:8080
```

The collector polls ERCOT's public dashboard resources and reports metrics, operations events, and structured source health to the receiver. The receiver stores data in SQLite WAL mode and serves the built React dashboard.

## Dashboard capabilities

- Global presets, custom ranges, live/pause, one-window navigation, and previous-period/day/week/custom-offset comparison.
- Inspect mode, bounded drag/wheel/pinch zoom, modified pan, a linked RAF-throttled cursor, and click-to-pin.
- Stable interactive legends with solo mode, exact latest values, raw-window min/max/average, and
  trapezoidal MW-to-MWh integration where energy is meaningful.
- Operations-message annotations, CSV export, copyable URL-restored state, explicit loading/empty/stale/failed/partial states, and accessible data tables.
- Lazy chart mounting and server-side bounded aggregation, including min/max preservation for spike-critical series.

See [architecture](docs/architecture.md), [legacy parity matrix](docs/parity-matrix.md),
[ERCOT sources and schemas](docs/ercot-sources.md), [operations and rollback](docs/operations.md),
and [verification evidence](docs/verification.md). The complete 23-PR review,
promotion, and rollback sequence is in the
[integrated Observatory handoff](docs/pr23-integrated-hardening-handoff.md).
The opt-in NWS collector and its representative-point limitations are documented in
[Predictive weather](docs/PREDICTIVE_WEATHER.md).
The opt-in credential-free eGRID collector and its non-operational limitations are documented in
[External context](docs/EXTERNAL_CONTEXT.md).

## Frontend development

The dashboard frontend now uses React, TypeScript, Vite, `oxlint`, `oxfmt`, and `tsgo` while still being served by the existing Python receiver in production.

```bash
pnpm install
pnpm run build
python3 ercot-receiver/server.py
```

For a separate Vite dev server with `/api` proxied to the local receiver:

```bash
python3 ercot-receiver/server.py
pnpm run dev
```

## Verification

```bash
pnpm run check
pnpm run test:frontend
pnpm run test:receiver
pnpm run test:collector
pnpm run test:e2e
pnpm run test:performance
METRICS_API_KEY=local-dev-key docker compose -f docker-compose.dev.yml build --no-cache
METRICS_API_KEY=local-dev-key docker compose -f docker-compose.dev.yml up -d
```

The production `docker-compose.yml` has no API-key fallback and fails configuration unless
`METRICS_API_KEY` is set. Development uses a separate file whose published receiver port is bound
to loopback.

`pnpm run test:collector:live` performs a one-shot schema/value check against the current ERCOT resources after the collector image has been built. It is intentionally separate from deterministic fixture tests.

## Pre-commit hook

This repo includes a lightweight pre-commit hook at `.githooks/pre-commit` that runs:

```bash
pnpm run validate:commit
```

Enable it once per clone with:

```bash
git config core.hooksPath .githooks
```

## Attribution and sources

Original Datadog dashboard:

```
https://p.datadoghq.com/sb/5c2fc00be-393be929c9c55c3b80b557d08c30787a
```

Source code:

```
https://github.com/venku122/ercot-dashboard
```

The complete source inventory, exact current payload shapes, cadence, timestamp handling, DST behavior, and known limitations are maintained in [docs/ercot-sources.md](docs/ercot-sources.md).

## Reliability checks

- Receiver `GET /healthz` answers while the HTTP process is alive. `GET /readyz` uses a read-only, indexed SQLite lookup with a 75 ms lock timeout. A new database can accept writes before a collector has reported. Missing or unreadable storage returns 503. The Compose collector waits for receiver readiness.
- `GET /api/status` returns immediately with a background snapshot independent of cache churn. Until the first count finishes, `rows`, `counts_as_of` and `normalized_series` are null. A request after five minutes schedules a refresh while serving the previous snapshot. Check `refreshing`, `refresh_failed`, `count_ms` and `coverage_ms`.
- Collector `127.0.0.1:9091/healthz` reports a stalled core cycle or delivery after the longer of five minutes and three polling periods. Failed attempts do not advance the delivery clock. Core HTTP requests include the response body in the `FETCH_TIMEOUT_MS` deadline (default 30 seconds). The next scheduled success clears the stall.
- Docker marks a failing container unhealthy. An unhealthy state alone does not trigger a restart. Check storage and the receiver first, then collector delivery and upstream freshness. Confirm both probes recover and successful timestamps advance.
- The **ERCOT public heartbeat** workflow runs outside the host every 15 minutes, subject to Actions scheduling. It checks dashboard availability, the age of the health response, and all 16 production feeds, including the five hourly publication checks. Three failed checks 30 seconds apart fail the run. Run `python3 scripts/check_ercot_health.py` or dispatch the workflow to verify recovery. GitHub notification settings control delivery. Check scheduled workflow status after repository inactivity.
- `GET /api/v1/events?active=1` selects active alert records independently of the chart range. Open-ended operations notices must have been observed within 15 minutes. An explicit end time takes precedence. The headline ignores notification drills and recognizes same-key cancellations, exact ERCOT cancellation references and paired emergency base point deactivation. Other free-text changes require review. Chart history is preserved.

## Cache operation

The receiver defaults to 1,024 entries (`CACHE_MAX_ENTRIES`) and 64 MiB of estimated payload and key memory (`CACHE_MAX_BYTES`). These limits exclude interpreter and index overhead. `CACHE_POOL_WEIGHTS=40,35,10,15` sets the relative weights for history, live blocks, changing edges and other responses. Edges have a hard share. The other pools can borrow unused space. Responses over a quarter of the byte budget bypass storage.

Moving charts reuse aligned blocks and clip the leading block to the requested window before projection. Writes invalidate overlapping dependencies. A bounded change log checks in-flight fills and rejects uncertain results. Check pool hits, expirations, evictions, rejected fills and estimated bytes in the status response before tuning.

The browser keeps up to 64 history payloads and 96 rolling blocks in IndexedDB. Fixed history requires validation against its digest and the current server response. The server confirms rolling block identities before reuse. Disabled or unavailable storage falls back to ordinary requests. Active alerts bypass HTTP storage.

SQLite maintains diagnostic counts during writes. Initial and daily reconciliation scan the historical table in the background. Check snapshot age separately from feed freshness. The additional tables and triggers remain compatible with the prior receiver on rollback.

Run `PYTHONPATH=ercot-receiver python3 scripts/benchmark_receiver_cache.py` to replay 90 moving windows across 16 synthetic series at three sampling cadences. Compare sample digests and read counts before interpreting machine-dependent timings.

## Source timing and gap recovery

System Health distinguishes observation or interval time, report publication, collector retrieval and receiver health reporting. Core field checks flag partial reports even when the HTTP request succeeded. Last observed times survive an omitted field. The public heartbeat checks for missing required fields. Matching timestamps are required for current supply ratios and fuel shares.

Use `GET /api/v1/point-history?metric=ercot.pricing&tag=ercot_region:HB_HOUSTON&ts=1796547600` for up to 100 revisions at a Unix second, newest first within each point. New metric evidence includes a normalized payload hash, time basis and receipt times. Identical observations do not create revisions. Legacy points have limited timing evidence. A dated archive's Last Updated describes the retrieved report and may be later than the original interval.

Prices are polled every five minutes for quarter-hour intervals. The collector revisits the current report and checks recent supply rows for late arrivals. For an older operating day run the following from ercot-collector.

```sh
deno run --allow-env --allow-net=www.ercot.com recover_prices.ts 20261206 > reviewed-prices.json
```

Review the JSON against the dated ERCOT report and native series before submitting eligible rows to the authenticated receiver's /api/ingest endpoint. The command only generates a payload. It requires complete days including both fall-back hours. Archive writes skip occupied quarters and the quarter before a legacy capture that may have arrived late. Repeat submissions do not overwrite existing prices. Compare native series before and after, retaining the original export and ingest counts. Leave uncertain gaps open. Aggregated views can hide short gaps.
