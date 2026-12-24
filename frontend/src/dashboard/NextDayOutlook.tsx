import { useEffect, useRef, useState } from "react";
import type { OutlookResponse } from "./outlook";
import { useOutlookData } from "./data-hooks";
import "./next-day.css";

const market = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "short",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});
const when = (ts?: number) => (ts === undefined ? "—" : market.format(ts * 1000));
const power = (mw?: number | null) => (mw == null ? "—" : (mw / 1000).toFixed(2) + " GW");

export function projection(data: OutlookResponse, now: number, hours: number) {
  const demand = new Map(data.forecast.rows.map((row) => [row.target_ts, row]));
  const capacity = new Map(data.adequacy.rows.map((row) => [row.target_ts, row]));
  const { wind, solar } = data.renewables ?? {};
  const rows = Array.from({ length: hours }, (_, index) => {
    const ts = (Math.floor(now / 3600) + 1 + index) * 3600;
    const forecast = demand.get(ts),
      supply = capacity.get(ts);
    const available = supply?.available_generation_mw,
      headroom = supply?.projected_headroom_mw;
    // Use the implied load from the same adequacy report, never the independent model.
    const margin =
      available != null && headroom != null && available > headroom
        ? (100 * headroom) / (available - headroom)
        : null;
    return {
      ts,
      demand: forecast?.demand_mw,
      revision: forecast?.revision_mw,
      available,
      headroom,
      margin,
      wind: wind?.rows.find((row) => row.target_ts === ts)?.forecast_mw,
      solar: solar?.rows.find((row) => row.target_ts === ts)?.forecast_mw,
    };
  });
  const peaks = rows.filter((row) => row.demand != null).sort((a, b) => b.demand! - a.demand!);
  const lows = rows.filter((row) => row.headroom != null).sort((a, b) => a.headroom! - b.headroom!);
  return {
    rows,
    peak: peaks[0],
    low: lows[0],
    demandCount: peaks.length,
    reserveCount: lows.length,
  };
}

export function NextDayOutlook({
  data,
  now,
  compact = false,
}: {
  data: OutlookResponse;
  now: number;
  compact?: boolean;
}) {
  const [hours, setHours] = useState(24);
  const { rows, peak, low, demandCount, reserveCount } = projection(data, now, hours);
  if (!peak && !low) return <p role="status">Next-day projections unavailable for this window.</p>;
  const { wind, solar } = data.renewables ?? {};
  const sources = [
    ["Demand", data.forecast.publication, data.forecast.source_health],
    ["Adequacy", data.adequacy.publication, data.adequacy.source_health],
    ["Wind", wind, wind?.source_health],
    ["Solar", solar, solar?.source_health],
  ] as const;
  const status = sources.map(([name, publication, health]) => {
    const issued = publication?.issued_at;
    const valid =
      issued !== undefined &&
      issued <= now &&
      now - issued <= 3 * 3600 &&
      health?.state === "healthy" &&
      health.freshness_state === "fresh" &&
      health.availability_status !== "empty" &&
      health.consecutive_failures === 0;
    return {
      name,
      valid,
      retained: !valid && issued != null,
      label: !issued ? "unavailable" : when(issued) + (valid ? "" : " (check freshness)"),
    };
  });
  const partial =
    status.some((s) => !s.valid) ||
    rows.some(
      (r) =>
        r.demand == null ||
        r.headroom == null ||
        r.available == null ||
        r.wind == null ||
        r.solar == null,
    );
  if (compact && !status.slice(0, 2).every((s) => s.valid))
    return (
      <p>Next-day projections · Stale or unavailable inputs · Check source freshness in Outlook</p>
    );
  return (
    <section className="next-day" aria-label="Projected grid conditions">
      <div className="next-day-title">
        <strong>
          Next {hours} hours · Forecast{partial ? " · Partial coverage" : ""}
        </strong>
        {!compact && (
          <div>
            {[24, 48].map((n) => (
              <button key={n} aria-pressed={hours === n} onClick={() => setHours(n)}>
                {n}h
              </button>
            ))}
          </div>
        )}
      </div>
      {!compact && (status.some((s) => s.retained) || status.slice(0, 2).some((s) => !s.valid)) && (
        <p role="status">
          Stale or unavailable inputs ·{" "}
          {status
            .filter((s) => !s.valid)
            .map((s) => s.name)
            .join(", ")}
          . Any values shown use the last available publication.
        </p>
      )}
      <div className="next-day-grid">
        <div>
          Peak demand · {demandCount}/{hours}h<b>{power(peak?.demand)}</b>
          {when(peak?.ts)}
        </div>
        <div>
          Lowest projected headroom · {reserveCount}/{hours}h<b>{power(low?.headroom)}</b>
          {when(low?.ts)}
        </div>
        {!compact && (
          <>
            <div>
              Capacity at lowest headroom<b>{power(low?.available)}</b>Projected margin{" "}
              {low?.margin == null ? "—" : low.margin.toFixed(1) + "%"}
            </div>
            <div>
              Wind / solar at demand peak
              <b>
                {power(peak?.wind)} / {power(peak?.solar)}
              </b>
              Demand revision{" "}
              {peak?.revision == null
                ? "—"
                : (peak.revision > 0 ? "+" : "") + Math.round(peak.revision) + " MW"}
            </div>
          </>
        )}
      </div>
      {!compact && (
        <>
          <p>Issued · {status.map((s) => s.name + " " + s.label).join(" · ")}</p>
          <details>
            <summary>Hourly projections · GW</summary>
            <p>
              Hour ending in Central time. Margin uses projected headroom divided by the demand
              implied by the same adequacy report. It is separate from reported PRC. Revisions
              compare the same hour with the latest forecast issued at least 24 hours earlier. A
              dash indicates missing data.
            </p>
            <div
              className="next-day-scroll"
              role="region"
              aria-label="Projected hourly values"
              tabIndex={0}
            >
              <table aria-label="Projected generation and demand">
                <thead>
                  <tr>
                    {[
                      "Hour ending",
                      "Demand",
                      "Capacity",
                      "Headroom",
                      "Margin",
                      "Wind",
                      "Solar",
                    ].map((label) => (
                      <th key={label}>{label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.ts}>
                      <th scope="row">{when(r.ts)}</th>
                      <td>{power(r.demand)}</td>
                      <td>{power(r.available)}</td>
                      <td>{power(r.headroom)}</td>
                      <td>{r.margin == null ? "—" : r.margin.toFixed(1) + "%"}</td>
                      <td>{power(r.wind)}</td>
                      <td>{power(r.solar)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </section>
  );
}

export function OutlookPreview({ now }: { now: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  const { data, error } = useOutlookData(visible);
  return (
    <div ref={ref}>
      {error ? (
        <p role="status">Next-day projections unavailable · Check Outlook for details.</p>
      ) : data ? (
        <NextDayOutlook data={data} now={now} compact />
      ) : null}
    </div>
  );
}
