import {
  fetch,
  headers,
  parseErcotTimestamp,
  payloadHash,
  runSourceLoop,
  type NormalizedMetric,
  type SourceResult,
} from "./_lib.ts";
import { coverage, finiteReading, identify } from "./accuracy.ts";
const url =
  "https://www.ercot.com/api/1/services/read/dashboards/ancillary-service-capacity-monitor.json";

export async function parseAncillary(body: {
  lastUpdated?: string;
  data?: Record<string, Array<[string, unknown]>>;
}): Promise<SourceResult> {
  const ts = parseErcotTimestamp(body.lastUpdated);
  const metrics: NormalizedMetric[] = [];
  let prc = false;
  for (const [group, rows] of Object.entries(body.data ?? {})) {
    if (rows[0]?.[0] !== "key" || rows[0]?.[1] !== "value")
      throw new Error("invalid_ancillary_columns");
    for (const [key, raw] of rows.slice(1)) {
      const value = finiteReading(raw);
      if (!key || value === null) continue;
      if (key === "prc" && group === "ercotWidePhysicalResponsiveCapabilityGroup") prc = true;
      metrics.push({
        metric_name: "ercot_ancillary." + key,
        tags: ["group:" + group],
        points: [{ timestamp: ts, value }],
        interval: 60,
        metric_type: "gauge",
      });
    }
  }
  if (!metrics.length) throw new Error("ancillary_zero_core_rows");
  return {
    metrics: identify("ercot_ancillary", metrics),
    events: [],
    sourceTimestamp: ts,
    dataTimestamp: ts,
    payloadHash: await payloadHash(body),
    diagnostics: coverage({ prc: prc ? ts : null }, ts),
    provenance: { time_basis: "publication", source_url: url },
  };
}
export async function start() {
  await runSourceLoop({
    sourceId: "ercot_ancillary",
    displayName: "ERCOT ancillary services",
    expectedIntervalSeconds: 300,
    gather: async () =>
      parseAncillary(await (await fetch(url, headers("application/json"))).json()),
  });
}
if (import.meta.main) await start();
