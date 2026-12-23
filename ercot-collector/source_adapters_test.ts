import {
  boundedSourceMetadata,
  incrementalMetrics,
  metricBatches,
  payloadHash,
  sourceResultAvailability,
} from "./_lib.ts";
import { parseFuelMix } from "./fuel_mix.ts";
import { parseGenerationOutages } from "./generation_outages.ts";
import { parseMetar } from "./metar.ts";
import { parseOperationsMessages, parseOperationsTimestamp } from "./operations_messages.ts";
import { adapter as storageAdapter, parseStorage } from "./storage.ts";
import { parseSupplyDemand } from "./supply_demand.ts";
import { adapter as windSolarAdapter, parseWindSolar } from "./wind_solar.ts";

const fixture = (name: string) => new URL(`./fixtures/${name}`, import.meta.url);

async function jsonFixture(name: string) {
  return JSON.parse(await Deno.readTextFile(fixture(name)));
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function assertRejects(callback: () => Promise<unknown>, expected: string) {
  try {
    await callback();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    assert(message.includes(expected), `expected ${expected}, received ${message}`);
    return;
  }
  throw new Error(`expected rejection containing ${expected}`);
}

Deno.test("source health metadata is bounded, redacted, and supports valid empty availability", () => {
  const metadata = boundedSourceMetadata({
    provider: "ERCOT",
    access_token: "must-not-leak",
    nested: { subscriptionKey: "must-not-leak", fields: ["one", "two"] },
  });
  assert(metadata?.provider === "ERCOT", "safe provenance preserved");
  assert(metadata?.access_token === "[redacted]", "token redacted");
  const nested = metadata?.nested as Record<string, unknown> | undefined;
  assert(nested?.subscriptionKey === "[redacted]", "nested key redacted");

  const empty = { events: [], metrics: [] };
  assert(sourceResultAvailability(empty, true).availability === "empty", "valid empty accepted");
  try {
    sourceResultAvailability(empty);
    throw new Error("expected zero_core_rows");
  } catch (error) {
    assert(
      error instanceof Error && error.message === "zero_core_rows",
      "empty rejected by default",
    );
  }

  const oversized = boundedSourceMetadata({ value: "x".repeat(20_000) });
  assert(oversized?.truncated !== true, "per-value limit keeps metadata bounded");
  assert(JSON.stringify(oversized).length < 8_192, "metadata byte bound");
});

Deno.test("fuel mix success fixture normalizes generation and seasonal capacity", async () => {
  const result = await parseFuelMix(await jsonFixture("fuel_mix.success.json"));
  assert(
    result.metrics.some((entry) => entry.metric_name.endsWith("generation_mw")),
    "generation",
  );
  assert(
    result.metrics.some((entry) => entry.metric_name.endsWith("seasonal_capacity_mw")),
    "capacity",
  );
  assert(result.sourceTimestamp === 1784628660, "source timestamp");
});

Deno.test("fuel mix accepts the current official schema without the retired types field", async () => {
  const payload = await jsonFixture("fuel_mix.current_schema.json");
  const result = await parseFuelMix(payload);
  assert(result.metrics.length === 8, "current fuel mix metric count");
  assert(result.dataTimestamp === 1_786_689_000, "current fuel mix observation timestamp");
});

Deno.test("METAR current schema preserves observations and optional wind fields", async () => {
  const metrics = parseMetar(await jsonFixture("metar.current.json"));
  const direction = metrics.filter(
    (entry) => entry.metric_name === "metar.winds.direction_degrees",
  );
  const gust = metrics.filter((entry) => entry.metric_name === "metar.winds.gust_mph");

  assert(direction.length === 4, "numeric directions only");
  assert(gust.length === 1, "optional gust only");
  assert(
    direction.every((entry) => typeof entry.points[0]?.timestamp === "number"),
    "observation timestamps",
  );
  assert(
    Math.abs((gust[0]?.points[0]?.value ?? 0) - 29.92028) < 0.001,
    "gust converts knots to mph",
  );
  const variable = parseMetar([
    {
      icaoId: "KVRB",
      obsTime: 1_786_690_000,
      wdir: "VRB",
      wspd: 7,
    },
  ]);
  assert(
    !variable.some((entry) => entry.metric_name === "metar.winds.direction_degrees"),
    "variable direction is not fabricated",
  );
});

Deno.test("storage success and repeated DST hour retain distinct epochs", async () => {
  const result = await parseStorage(await jsonFixture("storage.success.json"));
  assert(result.metrics.length === 3, "three storage metrics");
  assert(storageAdapter.overlapSeconds === 50 * 3_600, "full two-day correction overlap");
  assert(result.dataTimestamp === 1_784_610_300, "freshness follows newest storage observation");
  const dst = await parseStorage(await jsonFixture("storage.dst.json"));
  const timestamps = dst.metrics[2].points.map((point) => point.timestamp);
  assert(timestamps.length === 2, "two DST points");
  assert(timestamps[1]! - timestamps[0]! === 3600, "repeated hour is distinct");
});

Deno.test("storage fails closed on partial, duplicate, or inconsistent source rows", async () => {
  const base = (await jsonFixture("storage.success.json")) as {
    currentDay: { data: Array<Record<string, unknown>> };
    lastUpdated: string;
    previousDay: { data: Array<Record<string, unknown>> };
  };
  const partial = structuredClone(base);
  delete partial.currentDay.data[0]!["netOutput"];
  const duplicate = structuredClone(base);
  duplicate.currentDay.data.push(structuredClone(duplicate.currentDay.data[0]!));
  const mismatched = structuredClone(base);
  mismatched.currentDay.data[0]!["epoch"] = Number(mismatched.currentDay.data[0]!["epoch"]) + 1_000;
  const missingTimestamp = structuredClone(base);
  delete missingTimestamp.currentDay.data[0]!["timestamp"];
  const wrongSign = structuredClone(base);
  wrongSign.currentDay.data[0]!["totalCharging"] = 1;
  for (const payload of [partial, duplicate, mismatched, missingTimestamp, wrongSign]) {
    let rejected = false;
    try {
      await parseStorage(payload);
    } catch {
      rejected = true;
    }
    assert(rejected, "invalid storage row rejected");
  }
});

Deno.test("supply and demand fixture includes actual and forecast series", async () => {
  const result = await parseSupplyDemand(await jsonFixture("supply_demand.success.json"));
  const names = new Set(result.metrics.map((entry) => entry.metric_name));
  assert(names.has("ercot.supply_demand.demand_mw"), "actual demand");
  assert(names.has("ercot.supply_demand.forecast_demand_mw"), "forecast demand");
  assert(names.has("ercot.supply_demand.committed_capacity_mw"), "committed capacity");
  assert(result.dataTimestamp === 1784610000, "actual data timestamp");
});

Deno.test("supply and demand actual series exclude future forecast rows", async () => {
  const result = await parseSupplyDemand({
    lastUpdated: "2026-07-28 22:55:00-0500",
    data: [
      {
        capacity: 94_000,
        available: 93_000,
        demand: 73_000,
        epoch: 1_785_297_000_000,
        forecast: 0,
      },
      {
        capacity: 97_000,
        available: 96_000,
        demand: 71_000,
        epoch: 1_785_301_200_000,
        forecast: 1,
      },
    ],
    forecast: [
      {
        availCapGen: 100_000,
        forecastedDemand: 72_000,
        epoch: 1_785_304_800_000,
      },
    ],
  });
  const actual = result.metrics.find(
    (entry) => entry.metric_name === "ercot.supply_demand.demand_mw",
  );

  assert(actual?.points.length === 1, "one observed demand point");
  assert(actual.points[0]!.timestamp === 1_785_297_000, "observed timestamp");
  assert(result.dataTimestamp === 1_785_297_000, "freshness follows actual data");
});

Deno.test("generation outage fixture preserves bounded category tags", async () => {
  const result = await parseGenerationOutages(await jsonFixture("generation_outages.success.json"));
  assert(result.metrics.length === 10, "nine category series and total compatibility series");
  assert(
    result.metrics.every((entry) => (entry.tags ?? []).every((tag) => !tag.includes("178461"))),
    "no ephemeral tags",
  );
});

Deno.test("wind and solar live schema remains useful", async () => {
  const result = await parseWindSolar(await jsonFixture("wind_solar.success.json"));
  assert(
    result.metrics.some((entry) => entry.metric_name.endsWith("actual_mw")),
    "actual",
  );
  assert(
    result.metrics.some((entry) => entry.metric_name.endsWith("forecast_mw")),
    "forecast",
  );
  assert(
    result.metrics.some((entry) => entry.metric_name.endsWith("hsl_mw")),
    "hsl",
  );
  const latestActual = Math.max(
    ...result.metrics
      .filter((entry) => entry.metric_name === "ercot.renewables.actual_mw")
      .flatMap((entry) => entry.points.map((point) => point.timestamp ?? 0)),
  );
  assert(result.dataTimestamp === latestActual, "freshness follows renewable actuals");
  assert(windSolarAdapter.publicationIntervalSeconds === 3600, "hourly publication");
});

Deno.test("blank operations status is explicit and accepted by both event contracts", async () => {
  const html = `<table><tr><td class="datetime">Sep 12, 2026 6:00:00 PM</td><td class="summary">Operating notice</td><td class="type">Operational Information</td><td class="priority"> </td></tr></table>`;
  const result = await parseOperationsMessages(html);
  assert(result.events[0].status === "Unknown", "legacy status is explicit");
  assert(result.gridEvents?.[0].status === "Unknown", "grid event status is nonempty");
});

Deno.test("operations message HTML becomes stable structured events", async () => {
  const html = await Deno.readTextFile(fixture("operations_messages.success.html"));
  const first = await parseOperationsMessages(html);
  const second = await parseOperationsMessages(html);
  assert(first.events.length === 2, "two events");
  assert(first.gridEvents?.length === 2, "two strict grid events");
  assert(first.events[0].dedupe_key === second.events[0].dedupe_key, "stable dedupe key");
  assert(first.events[1].status === "Cancelled", "status");
  const dstHtml = await Deno.readTextFile(fixture("operations_messages.dst.html"));
  const dst = await parseOperationsMessages(dstHtml);
  assert(dst.events.length === 1, "ambiguous fall row excluded from legacy exact-time events");
  assert(dst.gridEvents?.length === 2, "ambiguous fall row retained in strict grid events");
  assert(dst.gridEvents[0]?.starts_at === null, "fall transition stays ambiguous");
  assert(dst.gridEvents[0]?.starts_at_candidates.length === 2, "both fall candidates retained");
  assert(
    parseOperationsTimestamp("Mar 8, 2026 1:30:00 AM") ===
      Date.parse("Mar 8, 2026 1:30:00 AM GMT-0600") / 1000,
    "spring standard-time side",
  );
  assert(
    parseOperationsTimestamp("Mar 8, 2026 3:30:00 AM") ===
      Date.parse("Mar 8, 2026 3:30:00 AM GMT-0500") / 1000,
    "spring daylight-time side",
  );
});

Deno.test("invalid, zero-core, and unchanged payload behavior is deterministic", async () => {
  await assertRejects(
    async () => JSON.parse(await Deno.readTextFile(fixture("invalid.json"))),
    "JSON",
  );
  const zero = await jsonFixture("zero.json");
  await assertRejects(() => parseFuelMix(zero), "fuel_mix");
  await assertRejects(
    () =>
      parseStorage({
        currentDay: { data: [], dayDate: "2026-01-02 03:00:00-0600" },
        lastUpdated: "2026-01-02 03:00:00-0600",
        previousDay: { data: [], dayDate: "2026-01-01 03:00:00-0600" },
      }),
    "zero_core",
  );
  await assertRejects(() => parseSupplyDemand(zero), "zero_core");
  await assertRejects(() => parseGenerationOutages(zero), "zero_core");
  await assertRejects(() => parseWindSolar(zero), "zero_core");
  await assertRejects(() => parseOperationsMessages("<html></html>"), "zero_core");
  assert(
    (await payloadHash({ b: 2, a: 1 })) === (await payloadHash({ a: 1, b: 2 })),
    "stable unchanged payload hash",
  );
});

Deno.test("large historical payloads are split below the receiver body bound", () => {
  const points = Array.from({ length: 20_000 }, (_, index) => ({
    timestamp: 1_700_000_000 + index * 300,
    value: index,
    dedupe_key: `fixture:${index}`,
  }));
  const batches = metricBatches(
    [{ metric_name: "ercot.fixture", points, metric_type: "gauge" }],
    100_000,
  );
  assert(batches.length > 1, "split batches");
  assert(
    batches.every((batch) => new TextEncoder().encode(JSON.stringify(batch)).byteLength <= 100_000),
    "bounded batch bytes",
  );
});

Deno.test("rolling ingestion resumes from a persisted checkpoint and submits only changes", () => {
  const initial = [
    {
      metric_name: "ercot.actual",
      points: [
        { timestamp: 100, value: 10, dedupe_key: "actual:100" },
        { timestamp: 200, value: 20, dedupe_key: "actual:200" },
      ],
    },
    {
      metric_name: "ercot.forecast",
      points: [
        { timestamp: 10_000, value: 30, dedupe_key: "forecast:10000" },
        { timestamp: 20_000, value: 40, dedupe_key: "forecast:20000" },
      ],
    },
  ];
  const first = incrementalMetrics(initial, null, ["ercot.forecast"], 120);
  assert(first.metrics.flatMap((entry) => entry.points).length === 4, "initial full submit");
  assert(first.checkpoint.version === 2, "series-aware checkpoint");
  assert(
    Object.keys(first.checkpoint.high_water_ts_by_series).length === 2,
    "one watermark per series",
  );

  const restartedCheckpoint = JSON.parse(JSON.stringify(first.checkpoint));
  const revised = structuredClone(initial);
  revised[0]!.points.push({
    timestamp: 300,
    value: 25,
    dedupe_key: "actual:300",
  });
  revised[1]!.points[0]!.value = 31;
  const second = incrementalMetrics(revised, restartedCheckpoint, ["ercot.forecast"], 120);
  const submitted = second.metrics.flatMap((entry) => entry.points);

  assert(submitted.length === 2, "only new actual and revised forecast");
  assert(
    submitted.some((point) => point.dedupe_key === "actual:300"),
    "new actual",
  );
  assert(
    submitted.some((point) => point.dedupe_key === "forecast:10000"),
    "forecast revision",
  );

  const unchanged = incrementalMetrics(revised, second.checkpoint, ["ercot.forecast"], 120);
  assert(unchanged.metrics.length === 0, "steady-state identical replay is empty");
});

Deno.test("legacy global checkpoint replays suppressed actuals during v2 migration", () => {
  const legacy = {
    version: 1 as const,
    high_water_ts: 20_000,
    values: { "forecast:20000": 40 },
  };
  const recovered = incrementalMetrics(
    [
      {
        metric_name: "ercot.actual",
        points: [
          { timestamp: 100, value: 10, dedupe_key: "actual:100" },
          { timestamp: 200, value: 20, dedupe_key: "actual:200" },
          { timestamp: 300, value: 25, dedupe_key: "actual:300" },
        ],
      },
      {
        metric_name: "ercot.forecast",
        points: [
          {
            timestamp: 20_000,
            value: 40,
            dedupe_key: "forecast:20000",
          },
        ],
      },
    ],
    legacy,
    ["ercot.forecast"],
    120,
  );
  const submitted = recovered.metrics.flatMap((entry) => entry.points);

  assert(recovered.checkpoint.version === 2, "checkpoint upgraded");
  assert(submitted.length === 3, "actual history replayed through receiver dedupe");
  assert(
    submitted.some((point) => point.dedupe_key === "actual:300"),
    "latest actual recovered",
  );
  assert(
    !submitted.some((point) => point.dedupe_key === "forecast:20000"),
    "unchanged forecast omitted",
  );
});

Deno.test("series watermarks distinguish tags on the same metric", () => {
  const initial = incrementalMetrics(
    [
      {
        metric_name: "ercot.renewables.actual_mw",
        tags: ["source:wind_solar", "resource:wind"],
        points: [{ timestamp: 100, value: 10, dedupe_key: "wind:100" }],
      },
      {
        metric_name: "ercot.renewables.actual_mw",
        tags: ["resource:solar", "source:wind_solar"],
        points: [{ timestamp: 200, value: 20, dedupe_key: "solar:200" }],
      },
    ],
    null,
  );
  assert(initial.checkpoint.version === 2, "series-aware checkpoint");
  assert(
    Object.keys(initial.checkpoint.high_water_ts_by_series).length === 2,
    "tagged series have independent watermarks",
  );

  const updated = incrementalMetrics(
    [
      {
        metric_name: "ercot.renewables.actual_mw",
        tags: ["resource:wind", "source:wind_solar"],
        points: [
          { timestamp: 100, value: 10, dedupe_key: "wind:100" },
          { timestamp: 150, value: 15, dedupe_key: "wind:150" },
        ],
      },
      {
        metric_name: "ercot.renewables.actual_mw",
        tags: ["source:wind_solar", "resource:solar"],
        points: [
          { timestamp: 200, value: 20, dedupe_key: "solar:200" },
          { timestamp: 250, value: 25, dedupe_key: "solar:250" },
        ],
      },
    ],
    initial.checkpoint,
  );
  const submitted = updated.metrics.flatMap((entry) => entry.points);
  assert(submitted.length === 2, "one new point from each tagged series");
  assert(
    submitted.some((point) => point.dedupe_key === "wind:150"),
    "new wind point",
  );
  assert(
    submitted.some((point) => point.dedupe_key === "solar:250"),
    "new solar point",
  );
});

Deno.test("midnight wind/solar forecasts preserve missing actuals until the first report", async () => {
  const first = Date.parse("2026-12-23T01:00:00-06:00");
  const data = Object.fromEntries(
    Array.from({ length: 24 }, (_, i) => {
      const epoch = first + i * 3600000;
      return [
        String(epoch),
        { epoch, hourEnding: i + 1, actualSolar: null, actualWind: null, stwpf: 123, stppf: 0 },
      ];
    }),
  );
  const payload = { lastUpdated: "2026-12-23 00:55:12-0600", currentDay: { data } };
  const now = first / 1000 + 900;
  const result = await parseWindSolar(payload, now);
  assert(
    result.dataTimestamp === null && result.diagnostics?.awaiting_actuals === true,
    "no actual time",
  );
  assert(
    result.metrics.length === 2 &&
      result.metrics.every((m) => m.metric_name.endsWith("forecast_mw")),
    "forecast only",
  );
  await assertRejects(() => parseWindSolar(payload, now + 3600), "zero_core");
  await assertRejects(
    () => parseWindSolar({ ...payload, lastUpdated: "2026-12-23 01:05:12-0600" }, now),
    "zero_core",
  );
  const short = structuredClone(payload);
  Reflect.deleteProperty(short.currentDay.data, String(first + 23 * 3600000));
  await assertRejects(() => parseWindSolar(short, now), "zero_core");
  const row = data[String(first)];
  for (const key of ["actualWind", "actualSolar", "stwpf", "stppf"]) {
    const missing = structuredClone(payload);
    Reflect.deleteProperty(missing.currentDay.data[String(first)], key);
    await assertRejects(() => parseWindSolar(missing, now), "zero_core");
  }
  Object.assign(row, { actualWind: 120, actualSolar: 0 });
  const recovered = await parseWindSolar(payload, now);
  assert(recovered.dataTimestamp === first / 1000, "actual time restored");
});
