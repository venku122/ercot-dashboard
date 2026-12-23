import { coverage, finiteReading } from "./accuracy.ts";
import {
  fetch,
  headers,
  metric,
  metricSeries,
  numeric,
  parseErcotTimestamp,
  payloadHash,
  runSourceLoop,
  tagValue,
  type NormalizedMetric,
  type SourceAdapter,
  type SourceResult,
} from "./_lib.ts";

const SOURCE_ID = "fuel_mix";
const URL = "https://www.ercot.com/api/1/services/read/dashboards/fuel-mix.json";

type FuelPayload = {
  data?: Record<string, Record<string, Record<string, { gen?: unknown }>>>;
  lastUpdated?: unknown;
  monthlyCapacity?: Record<string, unknown>;
};

export async function parseFuelMix(payload: FuelPayload): Promise<SourceResult> {
  const sourceTimestamp = parseErcotTimestamp(payload.lastUpdated);
  if (!payload.data || typeof payload.data !== "object") {
    throw new Error("fuel_mix_schema_invalid");
  }
  const byFuel = new Map<string, Array<{ timestamp: number; value: number }>>();
  for (const day of Object.values(payload.data)) {
    for (const [rawTimestamp, fuels] of Object.entries(day)) {
      const timestamp = parseErcotTimestamp(rawTimestamp);
      for (const [fuel, values] of Object.entries(fuels)) {
        const generation = finiteReading(values.gen);
        if (generation === null) continue;
        const points = byFuel.get(fuel) ?? [];
        points.push({ timestamp, value: generation });
        byFuel.set(fuel, points);
      }
    }
  }
  const metrics: NormalizedMetric[] = [];
  for (const [fuel, points] of byFuel) {
    points.sort((left, right) => left.timestamp - right.timestamp);
    metrics.push(
      metricSeries(SOURCE_ID, "ercot.fuel_mix.generation_mw", points, [`fuel:${tagValue(fuel)}`]),
    );
  }
  for (const [fuel, rawCapacity] of Object.entries(payload.monthlyCapacity ?? {})) {
    metrics.push(
      metric(
        SOURCE_ID,
        "ercot.fuel_mix.seasonal_capacity_mw",
        sourceTimestamp,
        numeric(rawCapacity, "seasonal_capacity"),
        [`fuel:${tagValue(fuel)}`],
      ),
    );
  }
  if (byFuel.size === 0) throw new Error("fuel_mix_zero_core_rows");
  const dataTimestamp = Math.max(...[...byFuel.values()].flat().map((point) => point.timestamp));
  return {
    metrics,
    events: [],
    sourceTimestamp,
    dataTimestamp,
    payloadHash: await payloadHash(payload),
    diagnostics: {
      ...coverage(
        Object.fromEntries(
          ["natural_gas", "solar", "wind", "coal_and_lignite", "nuclear", "power_storage"].map(
            (fuel) => [
              fuel,
              metrics
                .find(
                  (m) =>
                    m.metric_name === "ercot.fuel_mix.generation_mw" &&
                    m.tags?.includes("fuel:" + fuel),
                )
                ?.points.at(-1)?.timestamp ?? null,
            ],
          ),
        ),
        dataTimestamp,
      ),
      fuels: byFuel.size,
      generationPoints: [...byFuel.values()].flat().length,
    },
  };
}

async function gather() {
  const payload = (await fetch(URL, headers("application/json")).then((response) =>
    response.json(),
  )) as FuelPayload;
  return parseFuelMix(payload);
}

export const adapter: SourceAdapter = {
  sourceId: SOURCE_ID,
  displayName: "ERCOT Fuel Mix",
  expectedIntervalSeconds: 300,
  overlapSeconds: 3600,
  gather,
};

export async function start() {
  await runSourceLoop(adapter, 15);
}

if (import.meta.main) await start();
