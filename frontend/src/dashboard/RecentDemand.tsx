import type { HistoricalContextSummary } from "./historical-context";
import { recentDemand } from "./recent-demand";
import { formatSignedValue, formatValue } from "./units";
import "./recent-demand.css";

type Context = NonNullable<ReturnType<typeof recentDemand>>;

function DemandBand({ context }: { context: Context }) {
  const { low, high, value, p10, p90, median } = context;
  const min = Math.min(low.value, value);
  const span = Math.max(high.value, value) - min;
  const position = (v: number) => String(span === 0 ? 50 : ((v - min) * 100) / span) + "%";
  return (
    <div className="recent-demand-band" aria-hidden="true">
      <div style={{ left: position(p10), right: "calc(100% - " + position(p90) + ")" }} />
      <i style={{ left: position(median) }} />
      <b style={{ left: position(value) }} />
    </div>
  );
}

function shortDate(timestamp: number) {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "America/Chicago",
  }).format(timestamp * 1000);
}

export function RecentDemand({ summary }: { summary: HistoricalContextSummary }) {
  const peers = summary.prior_60_day_hour_peaks;
  if (!peers) return null;
  const context = recentDemand(summary);
  const label = String(summary.selected_hour.local_hour).padStart(2, "0") + ":00 CT";
  const differences =
    summary.selected_hour.coverage.state !== "qualified"
      ? []
      : (["previous_day", "previous_week", "previous_year"] as const).flatMap((key) => {
          const item = summary.comparisons[key];
          if (!item.value || !summary.selected_hour.value || item.state !== "available") return [];
          return [
            <span key={key}>
              {key === "previous_day" ? "Day" : key === "previous_week" ? "Week" : "Year"}{" "}
              <strong>
                {formatSignedValue(summary.selected_hour.value.value - item.value.value, "MW")}
              </strong>
            </span>,
          ];
        });
  return (
    <section
      className="recent-demand"
      aria-label="Recent same-hour demand"
      data-anomaly={context?.anomaly ?? "none"}
    >
      <div className="recent-demand-heading">
        <h3>Demand at {label}</h3>
        <span>{peers.length} of 60 prior days qualified</span>
      </div>
      {context ? (
        <>
          <div className="recent-demand-heading">
            <strong>
              {context.record ??
                (context.anomaly === "high"
                  ? "Above the 90th percentile"
                  : context.anomaly === "low"
                    ? "Below the 10th percentile"
                    : "Within the middle 80%")}
            </strong>
            <span>
              Percentile rank {Number(context.percentile.toFixed(1))} ·{" "}
              {formatSignedValue(context.value - context.median, "MW")} vs median
            </span>
          </div>
          <DemandBand context={context} />
          <div className="recent-demand-range">
            <div>
              Prior low <strong>{formatValue(context.low.value, "MW")}</strong>
              {shortDate(context.low.timestamp)}
            </div>
            <div>
              Median <strong>{formatValue(context.median, "MW")}</strong>Middle 80% ·{" "}
              {formatValue(context.p10, "MW")} – {formatValue(context.p90, "MW")}
            </div>
            <div>
              Prior high <strong>{formatValue(context.high.value, "MW")}</strong>
              {shortDate(context.high.timestamp)}
            </div>
          </div>
        </>
      ) : (
        <p>
          {summary.selected_hour.value
            ? "At least 30 qualifying prior hours are required to flag unusual demand."
            : "The selected hour lacks enough observations for a comparison."}
        </p>
      )}
      {differences.length > 0 && (
        <div className="recent-demand-changes">Change at the same hour {differences}</div>
      )}
      <details>
        <summary>How this comparison works</summary>
        <p>
          The peak is the highest five-minute demand in the hour beginning at {label}.
          {context &&
            " The dot marks the selected peak and the vertical line marks the median. The shaded range spans the 10th to 90th percentiles (Type 7)."}
        </p>
        <p>
          We compare the previous 60 local dates across seasons. Only hours with at least 80%
          coverage count. Missing hours are excluded and both occurrences of 1 AM in the fall count
          as a single hour. Percentile rank counts lower peaks and half of ties. Highs and lows
          refer only to qualifying observations in this comparison.
        </p>
      </details>
    </section>
  );
}
