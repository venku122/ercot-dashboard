import type { Point } from "./types";

export type CursorStep = "ArrowLeft" | "ArrowRight" | "Home" | "End";

// Seek directly into each ordered series rather than merging every observation
// on each keypress. Empty intervals and hidden series are never keyboard stops.
export function stepObservation(
  series: Point[][],
  start: number,
  end: number,
  at: number | null,
  key: CursorStep,
) {
  const forward = key === "ArrowRight" || key === "Home";
  const fromEdge = at === null || key === "Home" || key === "End";
  let next: number | null = null;
  for (const points of series) {
    let lo = 0,
      hi = points.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const ts = points[mid]![0];
      const before = fromEdge ? (forward ? ts < start : ts <= end) : forward ? ts <= at : ts < at;
      if (before) lo = mid + 1;
      else hi = mid;
    }
    const inc = forward ? 1 : -1;
    for (let i = forward ? lo : lo - 1; i >= 0 && i < points.length; i += inc) {
      const [ts, value] = points[i]!;
      if (ts < start || ts > end || !Number.isFinite(value)) continue;
      if (next === null || (forward ? ts < next : ts > next)) next = ts;
      break;
    }
  }
  return next;
}

export function plotTimestamp(
  event: { clientX: number; clientY: number },
  bounds: { left: number; top: number },
  chart: {
    chartArea: { left: number; top: number; right: number; bottom: number };
    scales: Record<string, { getValueForPixel(pixel: number): number | undefined }>;
  },
) {
  const x = event.clientX - bounds.left;
  const y = event.clientY - bounds.top;
  const area = chart.chartArea;
  if (x < area.left || x > area.right || y < area.top || y > area.bottom) return null;
  const millis = chart.scales["x"].getValueForPixel(x);
  return typeof millis === "number" && Number.isFinite(millis) ? millis / 1000 : null;
}
