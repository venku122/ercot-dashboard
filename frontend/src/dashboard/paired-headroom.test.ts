import { afterEach, expect, it, vi } from "vitest";
import { loadPairedHeadroom } from "./api";
import { homepageSeries } from "./homepage-model";
afterEach(() => vi.unstubAllGlobals());
it("requests whole seconds inside the exact live window and aligns prior breaks", async () => {
  const windows: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    windows.push(url);
    const params = new URL(url, "https://example.test").searchParams;
    const since = Number(params.get("since")),
      until = Number(params.get("until"));
    return Response.json({
      basis: "native_timestamp_pairs",
      meta: { since, until, bucket_seconds: 300 },
      points: [
        [since, 8],
        [until, -2],
      ],
      breaks: [until],
    });
  });
  const series = await loadPairedHeadroom(
    { start: 5000.125, end: 8600.125, rangeSeconds: 3600, mode: "live", paused: false },
    "previous_period",
    0,
    new AbortController().signal,
  );
  expect(windows).toEqual([
    "/api/v1/headroom?since=5001&until=8600",
    "/api/v1/headroom?since=1401&until=5000",
  ]);
  expect(series.compare).toEqual(series.points);
  expect(series.comparisonBreaks).toEqual(new Set([8600]));
  expect(series.tileLayout?.breaks).toEqual(new Set([8600]));
  const key = "overview-headroom:headroom";
  expect(homepageSeries(new Map([[key, series]])).get(key)).toBe(series);
});
