import { incrementalMetrics } from "./_lib.ts";
import { parsePrices } from "./prices.ts";
import { parseGrid } from "./grid.ts";
import { parseAncillary } from "./ancillary.ts";
import { parseSupplyDemand } from "./supply_demand.ts";
import { archivePayload } from "./recover_prices.ts";
import { centralCandidates } from "./accuracy.ts";
function assert(value: unknown): asserts value {
  if (!value) throw new Error("assertion_failed");
}
async function rejects(action: () => Promise<unknown>) {
  try {
    await action();
  } catch {
    return;
  }
  throw new Error("expected_rejection");
}
const prices = `Last Updated: Nov 1, 2026 02:32
<table><tr><th>Oper Day</th><th>Interval Ending</th><th>HB_HOUSTON</th><th>HB_WEST</th></tr>
<tr><td>11/01/2026</td><td>0115</td><td>-12.34</td><td>2</td></tr>
<tr><td>11/01/2026</td><td>0115*</td><td>-1</td><td>3</td></tr></table>`;
const now = Date.parse("2026-11-01T10:00:00Z") / 1000;
Deno.test("settlement folds, negative prices, repeated reports and exact corrections", async () => {
  const a = await parsePrices(prices, now);
  const b = await parsePrices(prices, now + 30);
  const [first, second] = a.metrics[0].points;
  assert(
    first.timestamp === Date.parse("2026-11-01T06:15:00Z") / 1000 &&
      second.timestamp! - first.timestamp! === 3600,
  );
  assert(first.value === -12.34 && a.payloadHash === b.payloadHash);
  const state = incrementalMetrics(a.metrics, null);
  assert(!incrementalMetrics(b.metrics, state.checkpoint).metrics.length);
  const revised = await parsePrices(prices.replace("-12.34", "0"), now);
  const diff = incrementalMetrics(revised.metrics, state.checkpoint);
  assert(diff.metrics.length === 1 && diff.metrics[0].points[0].dedupe_key === first.dedupe_key);
  assert(centralCandidates(2026, 3, 8, 2, 15).length === 0);
  assert(centralCandidates(2026, 12, 6, 24, 0)[0] === centralCandidates(2026, 12, 7, 0, 0)[0]);
  await rejects(() => parsePrices(prices.replace("Oper Day", "Price"), now));
  await rejects(() => parsePrices(prices.replace("<td>-1</td>", ""), now));
  await rejects(() => archivePayload("20261102", prices, now));
  await rejects(() => archivePayload("20261101", prices, now));
  const partial = await parsePrices(prices.replace(">-1<", ">-1oops<"), now);
  assert(
    partial.metrics[0].points.length === 1 &&
      (partial.diagnostics!.missing_fields as string[]).includes("HB_HOUSTON"),
  );
});
Deno.test("grid publication time, missing frequency, and malformed PRC preserve good siblings", async () => {
  const html =
    'Last Updated: Nov 1, 2026 02:12:00<tr><td class="headerValueClass">Real-Time Data</td></tr><tr><td class="tdLeft">Actual System Demand</td><td class="labelClassCenter">42,000</td></tr>';
  const grid = await parseGrid(html, now);
  assert(grid.metrics[0].points[0].timestamp === Date.parse("2026-11-01T08:12:00Z") / 1000);
  assert(
    (grid.diagnostics!.missing_fields as string[]).includes("ercot.Frequency.Current_Frequency"),
  );
  const ancillary = await parseAncillary({
    lastUpdated: "2026-11-01 01:20:00-0600",
    data: {
      ercotWidePhysicalResponsiveCapabilityGroup: [
        ["key", "value"],
        ["prc", ""],
        ["valid", 0],
      ],
    },
  });
  assert(
    ancillary.metrics.length === 1 &&
      ancillary.dataTimestamp === Date.parse("2026-11-01T07:20:00Z") / 1000,
  );
  assert((ancillary.diagnostics!.missing_fields as string[]).includes("prc"));
});
Deno.test("missing latest capacity degrades and a late backfill survives a newer watermark", async () => {
  const payload = {
    lastUpdated: "2026-11-01 01:20:00-0600",
    data: [
      { epoch: now - 7200, demand: 40, capacity: 50 },
      { epoch: now, demand: 41, capacity: null },
    ],
  };
  const a = await parseSupplyDemand(payload);
  assert((a.diagnostics!.missing_fields as string[]).includes("capacity"));
  const state = incrementalMetrics(a.metrics, null, [], 90000);
  payload.data.splice(1, 0, { epoch: now - 5400, demand: 42, capacity: 52 });
  const late = incrementalMetrics(
    (await parseSupplyDemand(payload)).metrics,
    state.checkpoint,
    [],
    90000,
  );
  assert(late.metrics[0].points.length === 1 && late.metrics[0].points[0].value === 42);
});
