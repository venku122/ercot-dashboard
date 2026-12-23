import { coverage, finiteReading } from "./accuracy.ts";
import {
  epochSeconds,
  fetch,
  headers,
  metricSeries,
  parseErcotTimestamp,
  payloadHash,
  runSourceLoop,
  type NormalizedMetric,
  type SourceAdapter,
  type SourceResult,
} from "./_lib.ts";

const SOURCE_ID = "supply_demand";
const URL = "https://www.ercot.com/api/1/services/read/dashboards/supply-demand.json";

type SupplyRow = Record<string, unknown> & { epoch?: unknown; timestamp?: unknown };
type SupplyPayload = {
  data?: SupplyRow[];
  forecast?: SupplyRow[];
  lastUpdated?: unknown;
};

function points(rows: SupplyRow[], field: string) {
  return rows
    .flatMap((row) => {
      const value = finiteReading(row[field]);
      return value === null
        ? []
        : [
            {
              timestamp: row.epoch ? epochSeconds(row.epoch) : parseErcotTimestamp(row.timestamp),
              value,
            },
          ];
    })
    .sort((left, right) => left.timestamp - right.timestamp);
}

export async function parseSupplyDemand(payload: SupplyPayload): Promise<SourceResult> {
  const sourceTimestamp = parseErcotTimestamp(payload.lastUpdated);
  const sourceRows = payload.data ?? [];
  const actualRows = sourceRows.filter((row) => Number(row.forecast ?? 0) === 0);
  const forecastRows = payload.forecast ?? [];
  const definitions: Array<[string, SupplyRow[], string]> = [
    ["ercot.supply_demand.demand_mw", actualRows, "demand"],
    ["ercot.supply_demand.available_capacity_mw", actualRows, "capacity"],
    ["ercot.supply_demand.committed_capacity_mw", actualRows, "available"],
    ["ercot.supply_demand.forecast_demand_mw", forecastRows, "forecastedDemand"],
    ["ercot.supply_demand.forecast_available_capacity_mw", forecastRows, "availCapGen"],
  ];
  const metrics: NormalizedMetric[] = [];
  for (const [metricName, rows, field] of definitions) {
    const series = points(rows, field);
    if (series.length) metrics.push(metricSeries(SOURCE_ID, metricName, series));
  }
  const latest = (metric: string) =>
    metrics.find((m) => m.metric_name === metric)?.points.at(-1)?.timestamp ?? null;
  const demand = latest("ercot.supply_demand.demand_mw");
  const capacity = latest("ercot.supply_demand.available_capacity_mw");
  if (!demand && !capacity) throw new Error("supply_demand_zero_core_rows");
  const dataTimestamp = Math.max(demand ?? 0, capacity ?? 0);
  const expected = Math.max(
    ...actualRows.map((row) =>
      row.epoch ? epochSeconds(row.epoch) : parseErcotTimestamp(row.timestamp),
    ),
  );
  return {
    metrics,
    events: [],
    sourceTimestamp,
    dataTimestamp,
    payloadHash: await payloadHash(payload),
    diagnostics: {
      ...coverage({ demand, capacity }, expected),
      sourceRows: sourceRows.length,
      actualRows: actualRows.length,
      forecastRows: forecastRows.length,
    },
  };
}

async function gather() {
  const payload = (await fetch(URL, headers("application/json")).then((response) =>
    response.json(),
  )) as SupplyPayload;
  return parseSupplyDemand(payload);
}

export const adapter: SourceAdapter = {
  sourceId: SOURCE_ID,
  displayName: "ERCOT Supply and Demand",
  expectedIntervalSeconds: 300,
  mutableMetricNames: [
    "ercot.supply_demand.forecast_demand_mw",
    "ercot.supply_demand.forecast_available_capacity_mw",
  ],
  overlapSeconds: 90000,
  gather,
};

export async function start() {
  await runSourceLoop(adapter, 75);
}

if (import.meta.main) await start();
