import type { NormalizedMetric } from "./_lib.ts";

const chicago = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Chicago",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

// Match the rendered wall clock. A spring gap has no candidate and a fall
// fold has two. ERCOT marks the second settlement interval with an asterisk.
export function centralCandidates(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second = 0,
) {
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  const d = new Date(wall);
  if (
    year < 2000 ||
    year > 2100 ||
    day < 1 ||
    month < 1 ||
    month > 12 ||
    hour > 24 ||
    minute > 59 ||
    second > 59 ||
    (hour === 24 && (minute !== 0 || second !== 0)) ||
    new Date(Date.UTC(year, month - 1, day)).getUTCDate() !== day
  )
    throw new Error("invalid_market_date");
  const target = [
    d.getUTCFullYear(),
    d.getUTCMonth() + 1,
    d.getUTCDate(),
    d.getUTCHours(),
    minute,
    second,
  ];
  return [5, 6]
    .map((offset) => wall / 1000 + offset * 3600)
    .filter((ts) => {
      const fields = Object.fromEntries(
        chicago.formatToParts(ts * 1000).map((p) => [p.type, Number(p.value)]),
      );
      return ["year", "month", "day", "hour", "minute", "second"].every(
        (key, i) => fields[key] === target[i],
      );
    });
}

export function publishedAt(html: string, retrieved: number) {
  const m =
    /Last Updated:\s*([A-Z][a-z]{2}) (\d{1,2}), (\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(html);
  if (!m) throw new Error("missing_publication_time");
  const month = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ").indexOf(m[1]) + 1;
  const candidates = centralCandidates(+m[3], month, +m[2], +m[4], +m[5], Number(m[6] ?? 0)).filter(
    (t) => t <= retrieved + 60,
  );
  if (!candidates.length) throw new Error("invalid_publication_time");
  return candidates.at(-1)!;
}

export function finiteReading(raw: unknown) {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string" || !/^[-+]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw.trim()))
    return null;
  const value = Number(raw.replaceAll(",", ""));
  return Number.isFinite(value) ? value : null;
}

// Keep the existing series and tag identities when migrating legacy inputs.
export function identify(source: string, metrics: NormalizedMetric[]) {
  return metrics.map((entry) => ({
    ...entry,
    points: entry.points.map((point) => {
      if (!point.timestamp) throw new Error("missing_observation_time");
      return {
        ...point,
        dedupe_key: [
          source,
          entry.metric_name,
          [...(entry.tags ?? [])].sort().join(","),
          point.timestamp,
        ].join(":"),
      };
    }),
  }));
}

export function coverage(fields: Record<string, number | null>, expected: number) {
  return {
    field_times: fields,
    missing_fields: Object.keys(fields).filter((key) => fields[key] !== expected),
  };
}
