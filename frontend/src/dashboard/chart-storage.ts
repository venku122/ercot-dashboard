import type { Point } from "./types";

// Public chart data only. No saved responses for health, freshness, statistics
// or mutable manifests. IndexedDB is optional (private mode, insecure LAN).
async function digest(bytes: ArrayBuffer) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

type Snapshot = { version: string; bytes: ArrayBuffer };
let connection: Promise<IDBDatabase> | undefined;
function database() {
  if (!connection) {
    connection = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("ercot-public-charts", 1);
      request.onupgradeneeded = () => {
        for (const name of ["history", "plots"]) {
          request.result.createObjectStore(name).createIndex("written", "written");
        }
      };
      request.onblocked = () => reject(new Error("chart_storage_blocked"));
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          connection = undefined;
        };
        db.onclose = () => {
          connection = undefined;
        };
        resolve(db);
      };
    });
  }
  return connection;
}

class ChartStorage {
  constructor(
    private readonly name: string,
    private readonly capacity: number,
    private readonly limit: number,
  ) {}

  async read(path: string): Promise<Snapshot | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (!globalThis.indexedDB || !globalThis.crypto?.subtle) return null;
      // Disk pressure or a suspended storage process must not stall the dashboard.
      return await Promise.race([
        this.lookup(path),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 40);
        }),
      ]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async lookup(path: string) {
    const db = await database();
    const stored = await new Promise<Snapshot | undefined>((resolve, reject) => {
      const request = db.transaction(this.name).objectStore(this.name).get(path);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    if (
      !stored ||
      !(stored.bytes instanceof ArrayBuffer) ||
      stored.bytes.byteLength > this.limit ||
      (await digest(stored.bytes)) !== stored.version
    )
      return null;
    return stored;
  }

  async write(path: string, bytes: ArrayBuffer, version?: string) {
    try {
      if (!globalThis.indexedDB || !globalThis.crypto?.subtle || bytes.byteLength > this.limit)
        return;
      const db = await database();
      const hash = version ?? (await digest(bytes));
      // A readwrite transaction serializes eviction across tabs. Only fetch
      // primary keys for eviction, never materialize the other series' bodies.
      const store = db.transaction(this.name, "readwrite").objectStore(this.name);
      store.put({ bytes, version: hash, written: Date.now() }, path);
      const count = store.count();
      count.onsuccess = () => {
        const extra = count.result - this.capacity;
        if (extra <= 0) return;
        const keys = store.index("written").getAllKeys(undefined, extra);
        keys.onsuccess = () => {
          for (const key of keys.result) store.delete(key);
        };
      };
    } catch {
      // Persistence is best effort. Quota and privacy failures are cache misses.
    }
  }
}

const bundles = new ChartStorage("history", 64, 512 * 1024);
const plots = new ChartStorage("plots", 96, 64 * 1024);

function etag(response: Response) {
  return /^(?:W\/)?"([a-f0-9]{64})"$/.exec(response.headers.get("etag") ?? "")?.[1];
}

export async function loadBundle<T>(
  path: string,
  signal: AbortSignal,
  parse: (raw: unknown) => T,
): Promise<T> {
  const prior = await bundles.read(path);
  signal.throwIfAborted();
  let response = await fetch(path, {
    method: "GET",
    signal,
    ...(prior
      ? { cache: "no-store", headers: { "If-None-Match": '"' + prior.version + '"' } }
      : {}),
  });
  if (response.status === 304) {
    if (prior && etag(response) === prior.version) {
      try {
        return parse(JSON.parse(new TextDecoder().decode(prior.bytes)));
      } catch {
        // A changed catalog or schema can invalidate a previously valid body.
      }
    }
    response = await fetch(path, { method: "GET", signal, cache: "no-store" });
  }
  if (!response.ok) throw new Error("history_bundle_" + response.status);
  // Older immutable CDN responses may predate the ETag header. Only trust
  // the exact digest address below the same origin and requested resolver.
  const base = globalThis.location?.origin + path + "/";
  const version =
    etag(response) ??
    (response.url.startsWith(base)
      ? /^([a-f0-9]{64})\.json\.gz$/.exec(response.url.slice(base.length))?.[1]
      : undefined);
  if (!version || !response.headers.get("cache-control")?.includes("immutable"))
    return parse(await response.json());
  const bytes = await response.arrayBuffer();
  const result = parse(JSON.parse(new TextDecoder().decode(bytes)));
  void bundles.write(path, bytes, version);
  return result;
}

type Blocks = Map<string, Point[]>;
const blockId = /^[a-f0-9]{32}$/;
function plotPath(id: string, range: number) {
  // This key only chooses candidates. The receiver's new ordered manifest
  // determines which blocks still exist, including after corrections or a pan.
  return "/__ercot_plots__/" + encodeURIComponent(id) + "/" + range;
}
export async function readPlot(id: string, range: number): Promise<Blocks | undefined> {
  const prior = await plots.read(plotPath(id, range));
  if (!prior) return;
  try {
    const rows: unknown = JSON.parse(new TextDecoder().decode(prior.bytes));
    if (!Array.isArray(rows) || rows.length > 40) return;
    const blocks: Blocks = new Map();
    for (const [key, points] of rows) {
      if (
        typeof key !== "string" ||
        !blockId.test(key) ||
        !Array.isArray(points) ||
        !points.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))
      )
        return;
      blocks.set(key, points);
    }
    return blocks;
  } catch {
    return;
  }
}

export function savePlot(
  id: string,
  range: number,
  blocks: Blocks | undefined,
  previous: Blocks | undefined,
) {
  if (!blocks?.size || blocks.size > 40) return;
  const keys = [...blocks.keys()];
  if (keys.some((k) => !blockId.test(k)) || keys.every((k) => previous?.has(k))) return;
  const bytes = new TextEncoder().encode(JSON.stringify([...blocks])).buffer;
  void plots.write(plotPath(id, range), bytes);
}
