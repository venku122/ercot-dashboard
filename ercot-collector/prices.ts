import {
  fetch,
  headers,
  payloadHash,
  runSourceLoop,
  type NormalizedMetric,
  type SourceResult,
} from "./_lib.ts";
import { centralCandidates, coverage, finiteReading, identify, publishedAt } from "./accuracy.ts";

export const priceURL = "https://www.ercot.com/content/cdr/html/real_time_spp.html";
const regions =
  "HB_BUSAVG HB_HOUSTON HB_HUBAVG HB_NORTH HB_PAN HB_SOUTH HB_WEST LZ_AEN LZ_CPS LZ_HOUSTON LZ_LCRA LZ_NORTH LZ_RAYBN LZ_SOUTH LZ_WEST".split(
    " ",
  );
export async function parsePrices(
  html: string,
  retrieved = Math.floor(Date.now() / 1000),
  archiveDay?: string,
): Promise<SourceResult> {
  const publication = publishedAt(html, retrieved);
  const rows = [...html.split(/<\/table>/i)[0].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(
    (row) => [...row[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => c[1].trim()),
  );
  const columns = rows.shift() ?? [];
  if (
    columns[0] !== "Oper Day" ||
    columns[1] !== "Interval Ending" ||
    new Set(columns).size !== columns.length ||
    columns.slice(2).some((h) => !/^(HB|LZ)_[A-Z0-9_]+$/.test(h))
  )
    throw new Error("invalid_price_columns");
  const fields: Record<string, number | null> = Object.fromEntries(regions.map((h) => [h, null]));
  const series: NormalizedMetric[] = columns.slice(2).map((h) => ({
    metric_name: "ercot.pricing",
    tags: ["ercot_region:" + h],
    points: [],
    interval: 900,
    metric_type: "gauge",
  }));
  let latest = 0;
  for (const row of rows) {
    const date = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(row[0]);
    const clock = /^(\d{2})(00|15|30|45)(\*?)$/.exec(row[1]);
    if (
      !date ||
      !clock ||
      row.length !== columns.length ||
      (archiveDay && date[3] + date[1] + date[2] !== archiveDay)
    )
      throw new Error("invalid_price_row");
    const ts = centralCandidates(+date[3], +date[1], +date[2], +clock[1], +clock[2])[
      clock[3] ? 1 : 0
    ];
    if (!ts || ts <= latest || ts > publication + 60) throw new Error("invalid_price_interval");
    latest = ts;
    series.forEach((entry, i) => {
      const value = finiteReading(row[i + 2]);
      if (value === null) return;
      entry.points.push({ timestamp: ts, value });
      fields[columns[i + 2]] = ts;
    });
  }
  const metrics = identify(
    "ercot_pricing",
    series.filter((s) => s.points.length),
  );
  if (!metrics.length) throw new Error("prices_zero_core_rows");
  return {
    metrics,
    events: [],
    sourceTimestamp: publication,
    dataTimestamp: Math.max(...metrics.flatMap((m) => m.points.map((p) => p.timestamp!))),
    payloadHash: await payloadHash([columns, rows]),
    diagnostics: coverage(fields, latest),
    provenance: {
      time_basis: "interval_end",
      source_url: archiveDay
        ? priceURL.replace("real_time_spp", archiveDay + "_real_time_spp")
        : priceURL,
    },
  };
}
export async function start() {
  await runSourceLoop({
    sourceId: "ercot_pricing",
    displayName: "ERCOT settlement prices",
    expectedIntervalSeconds: 300,
    publicationIntervalSeconds: 900,
    overlapSeconds: 90000,
    gather: async () => parsePrices(await (await fetch(priceURL, headers("text/html"))).text()),
  });
}
if (import.meta.main) await start();
