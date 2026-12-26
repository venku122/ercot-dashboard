import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadBundle, readPlot, savePlot } from "./chart-storage";
import { loadSeries } from "./api";
import { chartDefinitions } from "./chart-config";

const body = "[1]";
const path = "/api/v2/history/test/1d.0.native~1d.86400.native";
const signal = new AbortController().signal;
const rows = new Map<string, { bytes: ArrayBuffer; version: string }>();
const a = "a".repeat(32),
  b = "b".repeat(32);
const fresh = async () => {
  const hash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)),
  );
  const etag = '"' + Array.from(hash, (x) => x.toString(16).padStart(2, "0")).join("") + '"';
  return new Response(body, { headers: { etag, "cache-control": "public, immutable" } });
};

// Minimal asynchronous IDB request double. Keep storage alive across calls
// while discarding all of the caller's prior in-memory chart state.
function request(result: unknown) {
  const req = { result, onsuccess: () => {} };
  queueMicrotask(() => req.onsuccess());
  return req;
}
const store = {
  get: (key: string) => request(rows.get(key)),
  put: (value: { bytes: ArrayBuffer; version: string }, key: string) => rows.set(key, value),
  count: () => request(rows.size),
  index: () => ({ getAllKeys: (_: unknown, n: number) => request([...rows.keys()].slice(0, n)) }),
  delete: (key: string) => rows.delete(key),
};
beforeEach(() => {
  rows.clear();
  vi.stubGlobal("indexedDB", {
    open: () => request({ transaction: () => ({ objectStore: () => store }) }),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("requires explicit revalidation and re-parses stored bytes against today's tile contract", async () => {
  const response = await fresh();
  const etag = response.headers.get("etag")!;
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(response)
    .mockResolvedValueOnce(new Response(null, { status: 304, headers: { etag: "W/" + etag } }))
    .mockResolvedValueOnce(new Response("[2]"))
    .mockRejectedValueOnce(new Error("offline"));
  vi.stubGlobal("fetch", fetcher);
  const parse = vi.fn((x) => x);
  expect(await loadBundle(path, signal, parse)).toEqual([1]);
  expect(await loadBundle(path, signal, parse)).toEqual([1]);
  expect(fetcher.mock.calls[1]![1].headers).toEqual({ "If-None-Match": etag });
  expect(parse).toHaveBeenCalledTimes(2);
  expect(await loadBundle(path, signal, parse)).toEqual([2]);
  await expect(loadBundle(path, signal, parse)).rejects.toThrow("offline");
});

it("discards corrupt bytes and retries unsolicited 304 responses without a validator", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(await fresh())
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
    .mockResolvedValueOnce(new Response("[3]"));
  vi.stubGlobal("fetch", fetcher);
  await loadBundle(path, signal, (x) => x);
  rows.get(path)!.bytes = new TextEncoder().encode("[9]").buffer;
  expect(await loadBundle(path, signal, (x) => x)).toEqual([3]);
  expect(fetcher.mock.calls[1]![1].headers).toBeUndefined();
  expect(fetcher.mock.calls[2]![1].headers).toBeUndefined();
});

it("keeps history bounded and skips storage writes on quota failures or oversized responses", async () => {
  const template = await fresh();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => template.clone()),
  );
  for (let i = 0; i < 65; i++) await loadBundle(path + i, signal, (x) => x);
  await vi.waitFor(() => expect(rows.size).toBe(64));
  expect(rows.has(path + 0)).toBe(false);
  vi.spyOn(store, "put").mockImplementationOnce(() => {
    throw new Error("quota");
  });
  expect(await loadBundle(path, signal, (x) => x)).toEqual([1]);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(" ".repeat(512 * 1024) + body, { headers: template.headers })),
  );
  expect(await loadBundle(path, signal, (x) => x)).toEqual([1]);
  expect(rows.has(path)).toBe(false);
});

it("only reuses live blocks present in the new server manifest after a reload", async () => {
  const source = chartDefinitions[0]!;
  const chart = { ...source, series: [source.series[0]!] };
  const id = chart.id + ":" + chart.series[0]!.id;
  const key = id + ":current";
  const time = { mode: "live" as const, start: 0, end: 3600, paused: false, rangeSeconds: 3600 };
  savePlot(
    key,
    3600,
    new Map([
      [a, [[30, 2]]],
      [b, [[60, 7]]],
    ]),
    undefined,
  );
  await vi.waitFor(() => expect(rows.size).toBe(1));
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    expect(JSON.parse(String(init.body)).queries[0].known).toEqual([a, b]);
    return new Response(
      JSON.stringify({
        series: [
          {
            id: key,
            blocks: [{ id: a }, { id: "c".repeat(32), points: [[80, 9]] }],
            meta: { stats: { count: 2 } },
          },
        ],
      }),
    );
  });
  vi.stubGlobal("fetch", fetcher);
  const result = await loadSeries([chart], time, "none", 86400, signal);
  expect(result.get(id)?.points).toEqual([
    [30, 2],
    [80, 9],
  ]);
  expect(result.get(id)?.meta.stats?.count).toBe(2);
  expect(await readPlot(key, 7200)).toBeUndefined();
});

it("falls back to the network on a stalled or disabled store and honors cancellation", async () => {
  vi.spyOn(store, "get").mockReturnValueOnce({ result: null, onsuccess: () => {} });
  const fetcher = vi.fn(async () => new Response(body));
  vi.stubGlobal("fetch", fetcher);
  expect(await loadBundle(path, signal, (x) => x)).toEqual([1]);
  vi.stubGlobal("indexedDB", undefined);
  expect(await loadBundle(path, signal, (x) => x)).toEqual([1]);
  await expect(loadBundle(path, AbortSignal.abort(), (x) => x)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("revalidates pre-ETag immutable addresses only under the requested resolver", async () => {
  const origin = "https://example.test";
  vi.stubGlobal("location", { origin });
  const old = await fresh();
  const version = old.headers.get("etag")!;
  old.headers.delete("etag");
  Object.defineProperty(old, "url", {
    value: origin + path + "/" + version.slice(1, -1) + ".json.gz",
  });
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(old)
    .mockResolvedValueOnce(new Response(null, { status: 304, headers: { etag: version } }));
  vi.stubGlobal("fetch", fetcher);
  await loadBundle(path, signal, (x) => x);
  expect(await loadBundle(path, signal, (x) => x)).toEqual([1]);
  expect(fetcher.mock.calls[1]![1].headers).toEqual({ "If-None-Match": version });
});
