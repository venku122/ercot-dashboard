import { describe, expect, it } from "vitest";
import { priceSnapshot, selectedPoint, settlementCsv } from "./settlement-prices";
import { marketTime } from "./homepage-model";

const end = Date.parse("2026-11-01T01:00:00-06:00") / 1000;
const snapshot = {
  product: "real_time_spp",
  basis: "interval_end",
  interval_end: end,
  interval_start: end - 900,
  rows: [
    { tag: "ercot_region:HB_WEST", ts: end, value: -40 },
    { tag: "ercot_region:HB_NORTH", ts: end, value: -40 },
    { tag: "ercot_region:LZ_NORTH", ts: end, value: 5500 },
    { tag: "ercot_region:HB_HOUSTON", ts: end - 3600, value: 4500 },
    { tag: "ercot_region:HB_PAN", ts: end + 900, value: 4501 },
  ],
};
describe("Real-time settlement prices", () => {
  it("keeps repeated Central hours distinct and ranks one completed quarter without filling gaps", () => {
    const result = priceSnapshot(snapshot, end + 300);
    expect(result.expected).toBe(15);
    expect(result.rows.map((r) => r.tag)).toEqual([
      "ercot_region:LZ_NORTH",
      "ercot_region:HB_NORTH",
      "ercot_region:HB_WEST",
    ]);
    expect(result.spread).toBe(5540);
    expect(result.negatives).toBe(2);
    expect(marketTime(end)).not.toBe(marketTime(end - 3600));
    expect(priceSnapshot(snapshot, end - 1).rows).toEqual([]);
    expect(priceSnapshot({ ...snapshot, interval_start: end - 3600 }, end).rows).toEqual([]);
    expect(priceSnapshot({ ...snapshot, product: "lmp" }, end).rows).toEqual([]);
  });
  it("keeps older collection snapshots distinct", () => {
    const legacy = priceSnapshot({ rows: snapshot.rows }, end);
    expect(legacy.verified).toBe(false);
    expect(legacy.spread).toBeNull();
  });
  it("uses a known selection and exports precise interval and value records", () => {
    expect(selectedPoint(new URL("https://example.org/?overviewPoint=LZ_NORTH"))).toBe("LZ_NORTH");
    expect(selectedPoint(new URL("https://example.org/?overviewPoint=constructor"))).toBe(
      "HB_HOUSTON",
    );
    const rows = priceSnapshot(snapshot, end).rows;
    expect(settlementCsv(rows, "HB_WEST")).toContain(
      "real_time_spp,2026-11-01T06:45:00.000Z,2026-11-01T07:00:00.000Z,LZ_NORTH,5500,HB_WEST,5540.00",
    );
    expect(settlementCsv(rows, "HB_HOUSTON")).toContain(",HB_WEST,-40,HB_HOUSTON,,");
  });
});
