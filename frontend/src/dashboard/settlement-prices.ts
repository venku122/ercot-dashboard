import type { PriceRanking, RankingRow } from "./api";
import { coherentPriceSnapshots } from "./homepage-model";
import { MARKET_DISPLAY_POINTS } from "./market-geography";

const points = new Set<string>(MARKET_DISPLAY_POINTS.map(([id]) => id));

export function selectedPoint(url: URL) {
  const point =
    url.searchParams.get("overviewPoint") ?? url.searchParams.get("marketPoint")?.split("--")[0];
  return point && points.has(point) ? point : "HB_HOUSTON";
}

export function priceSnapshot(data: PriceRanking | undefined, now: number) {
  const available = (data?.rows ?? []).filter(
    (r) => r.tag.startsWith("ercot_region:") && points.has(r.tag.slice("ercot_region:".length)),
  );
  const end = data?.interval_end;
  const verified =
    data?.product === "real_time_spp" &&
    data.basis === "interval_end" &&
    typeof end === "number" &&
    end > 0 &&
    end % 900 === 0 &&
    end <= now &&
    data.interval_start === end - 900;
  // Old receivers return unqualified collection timestamps. Retain their
  // snapshot without treating it as a settlement interval or computing spreads.
  const legacy = !data?.basis && !data?.product;
  const eligible = verified ? available.filter((r) => r.ts === end) : legacy ? available : [];
  const rows = coherentPriceSnapshots(eligible, now).sort(
    (a, b) => b.value - a.value || a.tag.localeCompare(b.tag),
  );
  const high = rows[0],
    low = rows.at(-1);
  return {
    rows,
    verified,
    ts: high?.ts,
    spread: verified && rows.length > 1 && high && low ? high.value - low.value : null,
    negatives: rows.filter((row) => row.value < 0).length,
    expected: verified ? MARKET_DISPLAY_POINTS.length : available.length,
  };
}

export function settlementCsv(rows: RankingRow[], selected: string) {
  const baseline = rows.find((r) => r.tag === "ercot_region:" + selected)?.value;
  return [
    "product,interval_start_utc,interval_end_utc,point,usd_per_mwh,reference,delta_usd_per_mwh,published_utc,retrieved_utc,revision,payload_hash",
    ...rows.map((row) => {
      const iso = (ts: number | null | undefined) => (ts ? new Date(ts * 1000).toISOString() : "");
      return [
        "real_time_spp",
        iso(row.ts - 900),
        iso(row.ts),
        row.tag.split(":")[1],
        row.value,
        selected,
        baseline === undefined ? "" : (row.value - baseline).toFixed(2),
        iso(row.published_at),
        iso(row.retrieved_at),
        row.revision,
        row.payload_hash,
      ].join(",");
    }),
  ].join("\r\n");
}
