import { useEffect, useState } from "react";
import { chartCoordinator } from "./chart-coordinator";
import { seriesKey } from "./chart-config";
import { precedingObservation, seriesGapSeconds, seriesCadence } from "./homepage-model";
import { formatValue } from "./units";
import type { ChartDefinition, CompareMode, LoadedSeries, TimeState } from "./types";
import "./chart-readout.css";

const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  timeZoneName: "short",
});
const labels = {
  previous_period: "Previous period",
  day: "Previous day",
  week: "Previous week",
  custom: "Custom offset",
};

function reading(sample: ReturnType<typeof precedingObservation>, unit: string) {
  return sample ? formatValue(sample.value, unit) + (sample.aggregate ? "*" : "") : "—";
}

export function ChartReadout({
  chart,
  compare,
  hiddenSeries,
  seriesData,
  time,
}: {
  chart: ChartDefinition;
  compare: CompareMode;
  hiddenSeries: Set<string>;
  seriesData: Map<string, LoadedSeries>;
  time: TimeState;
}) {
  const [cursor, setCursor] = useState(() =>
    chartCoordinator.detail().origin === chart.id ? chartCoordinator.detail() : null,
  );
  useEffect(() => {
    const unsubscribe = chartCoordinator.subscribe(() => {
      const next = chartCoordinator.detail();
      setCursor(next.origin === chart.id ? next : null);
    });
    return () => {
      unsubscribe();
    };
  }, [chart.id]);
  const at = cursor?.timestamp;
  if (!cursor || at == null || at < time.start || at > time.end) return null;
  const rows = chart.series.flatMap((series) => {
    const key = seriesKey(chart.id, series.id);
    if (series.inputOnly || hiddenSeries.has(key)) return [];
    const loaded = seriesData.get(key);
    const gap = seriesGapSeconds(chart.id, series, loaded);
    const cadence = seriesCadence(chart.id, series.id);
    const now = precedingObservation(loaded, at, gap, cadence);
    const prior = compare === "none" ? null : precedingObservation(loaded, at, gap, cadence, true);
    return [{ series, now, prior }];
  });
  return (
    <div
      className="chart-readout"
      data-side={at >= (time.start + time.end) / 2 ? "left" : "right"}
      role="status"
      aria-live={cursor.keyboard || cursor.pinned ? "polite" : "off"}
      aria-atomic="true"
    >
      <strong>{clock.format(at * 1000)}</strong>
      <table>
        <thead>
          <tr>
            <th scope="col">Series</th>
            <th scope="col">Selected</th>
            {compare !== "none" && (
              <th scope="col" aria-label={labels[compare]}>
                {labels[compare]}
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ series, now, prior }) => (
            <tr key={series.id}>
              <th scope="row">
                <i style={{ background: series.color }} />
                {series.label}
              </th>
              <td>{reading(now, chart.unit)}</td>
              {compare !== "none" && <td>{reading(prior, chart.unit)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.some((r) => r.now?.aggregate || r.prior?.aggregate) && (
        <small>* Aggregate bucket</small>
      )}
      {rows.some((r) => !r.now || (compare !== "none" && !r.prior)) && (
        <small>— No recent reading</small>
      )}
    </div>
  );
}
