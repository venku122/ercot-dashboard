import type { HistoricalContextSummary } from "./historical-context";

// The cohort contains one maximum per qualifying prior local date, including
// the repeated fall hour once. The selected value never enters its own baseline.
export function recentDemand(summary: HistoricalContextSummary) {
  const rows = summary.prior_60_day_hour_peaks;
  const selected = summary.selected_hour;
  if (!rows || rows.length < 30 || selected.coverage.state !== "qualified" || !selected.value)
    return null;
  const value = selected.value.value;
  const sorted = [...rows].sort((a, b) => a.value - b.value);
  function type7(p: number) {
    const index = p * (sorted.length - 1);
    const lo = Math.floor(index);
    const weight = index - lo;
    return sorted[lo]!.value + weight * (sorted[Math.ceil(index)]!.value - sorted[lo]!.value);
  }
  const low = sorted[0]!;
  const high = sorted.at(-1)!;
  const p10 = type7(0.1);
  const median = type7(0.5);
  const p90 = type7(0.9);
  const below = rows.filter((row) => row.value < value).length;
  const tied = rows.filter((row) => row.value === value).length;
  const percentile = (100 * (below + tied / 2)) / rows.length;
  const anomaly = value > p90 ? "high" : value < p10 ? "low" : null;
  const record =
    value > high.value
      ? "New observed high"
      : value < low.value
        ? "New observed low"
        : high.value === low.value
          ? null
          : value === high.value
            ? "Tied observed high"
            : value === low.value
              ? "Tied observed low"
              : null;
  return { low, high, p10, median, p90, percentile, anomaly, record, value };
}
