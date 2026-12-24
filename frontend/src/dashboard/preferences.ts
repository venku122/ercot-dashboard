import type { PublicAlert } from "./alert-policy";
import type { SourceHealth } from "./types";

export const preferencesKey = "ercot:preferences:v1";
export type Layout = { name: string; charts: string[] };
export type Rules = {
  grid: boolean;
  price: number | null;
  negative: boolean;
  headroom: number | null;
  notify: boolean;
};
export type Preferences = { layouts: Layout[]; active: string; rules: Rules };
export const defaults: Preferences = {
  active: "",
  layouts: [],
  rules: { grid: false, price: null, negative: false, headroom: null, notify: false },
};

export function parsePreferences(raw: string, known: Set<string>): Preferences {
  try {
    const parsed = JSON.parse(raw) as Preferences;
    const layouts: Layout[] = [];
    for (const item of parsed.layouts.slice(0, 12)) {
      if (
        typeof item.name !== "string" ||
        !item.name.trim() ||
        item.name.length > 40 ||
        layouts.some((l) => l.name === item.name)
      )
        continue;
      const charts = [...new Set(item.charts.filter((id) => known.has(id)))];
      if (charts.length) layouts.push({ name: item.name, charts });
    }
    const { price, negative, headroom, grid, notify } = parsed.rules;
    return {
      layouts,
      active: layouts.some((l) => l.name === parsed.active) ? parsed.active : "",
      rules: {
        price: typeof price === "number" && Number.isFinite(price) ? price : null,
        headroom:
          typeof headroom === "number" && Number.isFinite(headroom) && headroom >= 0
            ? headroom
            : null,
        grid: grid === true,
        negative: negative === true,
        notify: notify === true,
      },
    };
  } catch {
    return defaults;
  }
}
export function enabled(r: Rules) {
  return r.grid || r.price !== null || r.negative || r.headroom !== null;
}
type Reading = { ts: number; value: number };
export type WatchResult = { id: string; message: string | null; known: boolean };
export function evaluateRules(
  r: Rules,
  latest: ReadonlyMap<string, Reading | null>,
  sources: readonly SourceHealth[],
  notices: PublicAlert[],
  now: number,
): WatchResult[] {
  const result: WatchResult[] = [];
  const fresh = (key: string, age: number) => {
    const p = latest.get(key);
    return p && Number.isFinite(p.value) && p.ts <= now && now - p.ts <= age ? p : null;
  };
  const live = (id: string) =>
    sources.some(
      (s) =>
        s.source_id === id &&
        s.state === "healthy" &&
        s.collection_state === "healthy" &&
        s.consecutive_failures === 0 &&
        (s.freshness_state === "fresh" || s.freshness_state === "event_driven"),
    );
  const price = live("ercot_pricing") ? fresh("price", 1200) : null;
  const amount = price ? "Houston Hub $" + price.value.toFixed(2) + "/MWh" : "";
  if (r.price !== null)
    result.push({
      id: "price",
      known: !!price,
      message: price && price.value >= r.price ? amount : null,
    });
  if (r.negative)
    result.push({
      id: "negative",
      known: !!price,
      message: price && price.value < 0 ? amount : null,
    });
  if (r.headroom !== null) {
    const demand = fresh("demand", 600),
      capacity = fresh("capacity", 600);
    const value =
      demand && capacity && capacity.ts === demand.ts && live("supply_demand")
        ? (capacity.value - demand.value) / 1000
        : null;
    result.push({
      id: "headroom",
      known: value !== null,
      message:
        value !== null && value <= r.headroom
          ? "Capacity headroom " + value.toFixed(2) + " GW"
          : null,
    });
  }
  if (r.grid) {
    const event = notices.find((n) => n.action === "review-operations");
    const valid = live("operations_messages");
    result.push({
      id: event?.id ?? "grid",
      known: valid,
      message: valid && event ? event.cause : null,
    });
  }
  return result;
}
