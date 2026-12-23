import { coverage } from "./accuracy.ts";
import {
  epochSeconds,
  fetch,
  headers,
  metricSeries,
  numeric,
  parseErcotTimestamp,
  payloadHash,
  runSourceLoop,
  type NormalizedMetric,
  type SourceAdapter,
  type SourceResult,
} from "./_lib.ts";

const SOURCE_ID = "wind_solar";
const URL = "https://www.ercot.com/api/1/services/read/dashboards/combine-wind-solar.json";

type RenewableRow = Record<string, unknown> & { epoch?: unknown; timestamp?: unknown };
type RenewablePayload = {
  currentDay?: { data?: Record<string, RenewableRow> };
  lastUpdated?: unknown;
  nextDay?: { data?: Record<string, RenewableRow> };
};

// At Central midnight the dashboard replaces yesterday with a new forecast
// before the first hour has ended. Never treat forecasts as observations.
function firstPublication(payload: RenewablePayload, published: number, now: number) {
  const rows = Object.values(payload.currentDay?.data ?? {}).sort(
    (a, b) => Number(a.epoch) - Number(b.epoch),
  );
  if (rows.length < 23 || rows.length > 25 || rows[0].hourEnding !== 1) return false;
  const first = epochSeconds(rows[0].epoch);
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  });
  return (
    clock.format((first - 3600) * 1000) === "00:00" &&
    clock.format((first + (rows.length - 1) * 3600) * 1000) === "00:00" &&
    published >= first - 3600 &&
    published < first &&
    now >= published - 60 &&
    now < first + 3600 &&
    rows.every(
      (r, i) =>
        epochSeconds(r.epoch) === first + i * 3600 &&
        r.actualWind === null &&
        r.actualSolar === null &&
        Number.isFinite(r.stwpf) &&
        Number.isFinite(r.stppf),
    )
  );
}

export async function parseWindSolar(
  payload: RenewablePayload,
  now = Math.floor(Date.now() / 1000),
): Promise<SourceResult> {
  const sourceTimestamp = parseErcotTimestamp(payload.lastUpdated);
  const rows = {
    ...payload.currentDay?.data,
    ...payload.nextDay?.data,
  };
  const definitions = [
    ["actual_mw", "wind", "actualWind"],
    ["forecast_mw", "wind", "stwpf"],
    ["hsl_mw", "wind", "copHslWind"],
    ["forecast_day_ahead_mw", "wind", "stwpfDayAhead"],
    ["hsl_day_ahead_mw", "wind", "copHslWindDayAhead"],
    ["actual_mw", "solar", "actualSolar"],
    ["forecast_mw", "solar", "stppf"],
    ["hsl_mw", "solar", "copHslSolar"],
    ["forecast_day_ahead_mw", "solar", "stppfDayAhead"],
    ["hsl_day_ahead_mw", "solar", "copHslSolarDayAhead"],
  ] as const;
  const metrics: NormalizedMetric[] = [];
  for (const [suffix, resource, field] of definitions) {
    const points = Object.entries(rows)
      .flatMap(([epoch, row]) => {
        const raw = row[field];
        if (raw === null || raw === undefined) return [];
        return [
          {
            timestamp: row.epoch ? epochSeconds(row.epoch) : epochSeconds(epoch),
            value: numeric(raw, field),
          },
        ];
      })
      .sort((left, right) => left.timestamp - right.timestamp);
    if (points.length) {
      metrics.push(
        metricSeries(
          SOURCE_ID,
          `ercot.renewables.${suffix}`,
          points,
          [`resource:${resource}`],
          3600,
        ),
      );
    }
  }
  const actualMetrics = metrics.filter(
    (entry) => entry.metric_name === "ercot.renewables.actual_mw",
  );
  const actualTimestamps = actualMetrics.flatMap((entry) =>
    entry.points.map((point) => point.timestamp ?? 0),
  );
  const awaitingActuals = actualTimestamps.length === 0;
  if (awaitingActuals && !firstPublication(payload, sourceTimestamp, now))
    throw new Error("wind_solar_zero_core_rows");
  return {
    metrics,
    events: [],
    sourceTimestamp,
    dataTimestamp: awaitingActuals ? null : Math.max(...actualTimestamps),
    payloadHash: await payloadHash(payload),
    diagnostics: {
      rows: Object.keys(rows).length,
      awaiting_actuals: awaitingActuals,
      ...(awaitingActuals
        ? {}
        : coverage(
            Object.fromEntries(
              ["wind", "solar"].map((resource) => [
                resource,
                actualMetrics.find((m) => m.tags?.includes("resource:" + resource))?.points.at(-1)
                  ?.timestamp ?? null,
              ]),
            ),
            Math.max(...actualTimestamps),
          )),
    },
  };
}

async function gather() {
  const payload = (await fetch(URL, headers("application/json")).then((response) =>
    response.json(),
  )) as RenewablePayload;
  return parseWindSolar(payload);
}

export const adapter: SourceAdapter = {
  sourceId: SOURCE_ID,
  displayName: "ERCOT Combined Wind and Solar",
  expectedIntervalSeconds: 300,
  mutableMetricNames: [
    "ercot.renewables.forecast_mw",
    "ercot.renewables.hsl_mw",
    "ercot.renewables.forecast_day_ahead_mw",
    "ercot.renewables.hsl_day_ahead_mw",
  ],
  overlapSeconds: 7200,
  publicationIntervalSeconds: 3600,
  gather,
};

export async function start() {
  await runSourceLoop(adapter, 135);
}

if (import.meta.main) await start();
