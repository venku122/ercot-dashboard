"""Read-only public heartbeat. Compare timestamps against the runner's clock."""

import json
import time
from urllib.request import Request, urlopen

SITE = "https://ercot.tarazevits.io"
# These are scheduled collection cadences for this deployment. The daily
# actual-load product is still polled hourly and can return a valid empty page.
PUBLICATIONS = {
    "ercot_public_np3_565_weather_zone_forecast": 3600,
    "ercot_public_np3_763_system_adequacy": 3600,
    "ercot_public_np6_345_weather_zone_actual_load": 3600,
    "ercot_mis_np4_732": 3600,
    "ercot_mis_np4_737": 3600,
}
CADENCE = {
    "ercot_realtime": 60, "operations_messages": 180, "ercot_ancillary": 300,
    "energy_storage": 300, "fuel_mix": 300, "generation_outages": 300,
    "supply_demand": 300, "wind_solar": 300, "ercot_eea": 600,
    "ercot_pricing": 300, "metar": 1800,
    **PUBLICATIONS,
}


def problems(payload, now):
    def recent(ts, limit):
        return type(ts) is int and -60 <= now - ts <= limit

    if not recent(payload.get("as_of"), 180):
        return ["source health response expired"]
    sources = {row["source_id"]: row for row in payload["sources"]}
    failures = []
    for name, cadence in CADENCE.items():
        row = sources.get(name)
        if not row:
            failures.append(f"{name} missing")
            continue
        if row.get("missing_fields"):
            failures.append(f"{name} missing required fields")
        if not recent(row.get("last_success_ts"), max(300, cadence * 3)):
            failures.append(f"{name} no recent successful collection")
        if not recent(row.get("updated_at"), max(300, cadence * 3)):
            failures.append(f"{name} no recent receiver report")
        if row.get("collection_state") not in ("healthy", "delayed"):
            failures.append(f"{name} collection failed or unknown")
        elif name in PUBLICATIONS and row.get("consecutive_failures", 0):
            failures.append(f"{name} latest publication check failed")
        # Event-driven notices can legitimately go days without new messages.
        if name != "operations_messages" and row.get("freshness_state") not in ("fresh", "delayed"):
            failures.append(f"{name} observation {row.get('freshness_state', 'unknown')}")
    return failures


def read(path):
    request = Request(SITE + path, headers={
        "User-Agent": "ERCOT-Dashboard-Heartbeat/1.0 (+https://github.com/venku122/ercot-dashboard)"
    })
    return urlopen(request, timeout=10)


def check():
    with read("/") as response:
        if b"/assets/" not in response.read(65536):
            raise ValueError("dashboard entry missing")
    with read("/api/v1/source-health") as response:
        payload = json.loads(response.read(1024 * 1024))
    return problems(payload, int(time.time()))


if __name__ == "__main__":
    for attempt in range(3):
        try:
            errors = check()
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
            errors = [type(exc).__name__]
        if not errors:
            print("Dashboard available and all configured feeds reporting")
            break
        print(", ".join(errors), flush=True)
        if attempt == 2:
            raise SystemExit(1)
        time.sleep(30)
