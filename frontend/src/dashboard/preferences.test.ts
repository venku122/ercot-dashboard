import { expect, test } from "vitest";
import { parsePreferences, evaluateRules, defaults, enabled } from "./preferences";
import type { SourceHealth } from "./types";
test("layouts discard obsolete charts, duplicates and invalid opt-ins", () => {
  expect(enabled(defaults.rules)).toBe(false);
  const known = new Set(["frequency"]);
  expect(parsePreferences("{", known)).toEqual(defaults);
  const p = parsePreferences(
    JSON.stringify({
      active: "test",
      layouts: [{ name: "test", charts: ["unknown", "frequency", "frequency"] }],
      rules: { notify: "true", headroom: -1 },
    }),
    known,
  );
  expect(p.layouts).toEqual([{ name: "test", charts: ["frequency"] }]);
  expect(p.rules).toEqual(defaults.rules);
});
test("alerts reject mismatched timestamps, expired readings and failing feeds", () => {
  const sources = ["ercot_pricing", "supply_demand"].map((source_id) => ({
    source_id,
    collection_state: "healthy",
    freshness_state: "fresh",
    state: "healthy",
    consecutive_failures: 0,
  })) as SourceHealth[];
  const points = new Map([
    ["price", { ts: 9999, value: -2 }],
    ["capacity", { ts: 9999, value: 54000 }],
    ["demand", { ts: 9999, value: 52000 }],
  ]);
  const check = (now = 10000) =>
    evaluateRules({ ...defaults.rules, negative: true, headroom: 2 }, points, sources, [], now);
  expect(check().map((r) => r.message)).toEqual([
    "Houston Hub $-2.00/MWh",
    "Capacity headroom 2.00 GW",
  ]);
  expect(check(13000).every((r) => !r.known && !r.message)).toBe(true);
  points.set("capacity", { ts: 9998, value: 54000 });
  sources[0]!.consecutive_failures = 1;
  expect(check().every((r) => !r.known && !r.message)).toBe(true);
});
