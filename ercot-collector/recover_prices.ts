// Emit a reviewable, gap-only ingest payload. This tool has no write path.
import { fetch, headers, type NormalizedMetric } from "./_lib.ts";
import { parsePrices, priceURL } from "./prices.ts";

export async function archivePayload(
  day: string,
  html: string,
  retrieved: number,
): Promise<NormalizedMetric[]> {
  if (!/^20\d{6}$/.test(day)) throw new Error("expected_YYYYMMDD");
  const parsed = await parsePrices(html, retrieved, day);
  const first = parsed.metrics[0].points;
  if (
    ![92, 96, 100].includes(first.length) ||
    first.some((p, i) => i > 0 && p.timestamp! - first[i - 1].timestamp! !== 900) ||
    parsed.metrics.length < 15 ||
    parsed.metrics.some((m) => m.points.length !== first.length) ||
    (parsed.diagnostics!.missing_fields as string[]).length
  )
    throw new Error("incomplete_price_archive");
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  });
  if (
    clock.format(first[0].timestamp! * 1000) !== "00:15" ||
    clock.format(first.at(-1)!.timestamp! * 1000) !== "00:00"
  )
    throw new Error("incomplete_price_day");
  return parsed.metrics.map((m) => ({
    ...m,
    provenance: {
      source_id: "ercot_pricing",
      time_basis: "interval_end",
      published_at: parsed.sourceTimestamp,
      retrieved_at: retrieved,
      payload_hash: parsed.payloadHash,
      archive_day: day,
    },
  }));
}

if (import.meta.main) {
  const day = Deno.args[0];
  if (!/^20\d{6}$/.test(day)) throw new Error("expected_YYYYMMDD");
  const html = await (
    await fetch(priceURL.replace("real_time_spp", day + "_real_time_spp"), headers("text/html"))
  ).text();
  console.log(JSON.stringify(await archivePayload(day, html, Math.floor(Date.now() / 1000))));
}
