import { useEffect, useState } from "react";
import useSWR from "swr";
import { loadPriceRanking } from "./api";
import { marketNames, marketTime } from "./homepage-model";
import { MARKET_DISPLAY_POINTS } from "./market-geography";
import { priceSnapshot, selectedPoint, settlementCsv } from "./settlement-prices";
import "./settlement-prices.css";

export function useSettlementPoint() {
  const read = () => selectedPoint(new URL(window.location.href));
  const [selected, setSelected] = useState(read);
  useEffect(() => {
    const restore = () => setSelected(read());
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  function selectPoint(point: string) {
    if (point === selected) return;
    const url = new URL(window.location.href);
    url.searchParams.set("overviewPoint", point);
    window.history.pushState(null, "", url);
    setSelected(point);
  }
  return { selected, selectPoint };
}

export function SettlementPrices({ point }: { point?: ReturnType<typeof useSettlementPoint> }) {
  if (point) return <Comparison {...point} overview />;
  return <MarketComparison />;
}
function MarketComparison() {
  const point = useSettlementPoint();
  return <Comparison {...point} overview={false} />;
}

function Comparison({
  selected,
  selectPoint,
  overview,
}: ReturnType<typeof useSettlementPoint> & { overview: boolean }) {
  const { data, error, isLoading } = useSWR(
    "ranking:real-time-spp:interval-end:v1",
    () => loadPriceRanking(),
    { refreshInterval: 300000, revalidateOnFocus: true },
  );
  const now = Date.now() / 1000;
  const { rows, verified, ts, spread, negatives, expected } = priceSnapshot(data, now);
  const baseline = rows.find((row) => row.tag === `ercot_region:${selected}`)?.value;
  const label = marketNames[selected] ?? selected;
  const stale = ts !== undefined && (now - ts > 1800 || !!error);
  return (
    <section
      className={`homepage-ranking settlement-prices ${overview ? "homepage-narrow" : "market-comparison"}`}
      aria-label="Settlement price ranking"
    >
      <h3>{verified ? "Real-time settlement prices" : "Settlement price snapshots"}</h3>
      {verified && ts ? (
        <p>
          Latest 15 min ending {marketTime(ts)} · {rows.length}/{expected} points
          {stale ? " · stale" : ""}. Independent of chart range.
        </p>
      ) : (
        <p>
          {rows.length
            ? "Collection times only. Settlement intervals are unverified."
            : "Prices in $/MWh. Hubs, averages and load zones."}
        </p>
      )}
      <label className="homepage-price-select">
        {overview ? "History point" : "Compare with"}
        <select value={selected} onChange={(e) => selectPoint(e.target.value)}>
          {MARKET_DISPLAY_POINTS.map(([id]) => (
            <option key={id} value={id}>
              {marketNames[id] ?? id}
              {overview && !marketNames[id] ? " · history unavailable" : ""}
            </option>
          ))}
        </select>
      </label>
      {rows.length && baseline === undefined ? (
        <small>Selected point absent. No other interval was substituted.</small>
      ) : null}
      {rows.length && ts ? (
        <>
          {verified ? (
            <div className="price-summary">
              <small>
                {spread !== null ? `$${spread.toFixed(2)}/MWh range · ` : ""}
                {negatives} negative
              </small>
              <a
                download={`ercot-spp-${ts}.csv`}
                href={
                  "data:text/csv;charset=utf-8," + encodeURIComponent(settlementCsv(rows, selected))
                }
              >
                Export CSV
              </a>
            </div>
          ) : (
            <small>
              {marketTime(ts)}
              {stale ? " · stale" : ""}. {rows.length} of {expected} returned points share this
              timestamp.
            </small>
          )}
          <div
            className="price-scroll"
            tabIndex={0}
            role="region"
            aria-label="Regional price comparisons"
          >
            <table>
              <thead>
                <tr>
                  <th scope="col">Price point</th>
                  <th scope="col">$/MWh</th>
                  {verified ? (
                    <th scope="col" title={`Price minus ${label}, in $/MWh`}>
                      Δ vs {label}
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const id = row.tag.slice("ercot_region:".length);
                  const delta = baseline === undefined ? null : row.value - baseline;
                  return (
                    <tr key={id} aria-selected={selected === id}>
                      <td>
                        <button
                          type="button"
                          aria-pressed={selected === id}
                          onClick={() => selectPoint(id)}
                        >
                          {marketNames[id] ?? id}
                        </button>
                      </td>
                      <td
                        className={
                          row.value < 0
                            ? "price-negative"
                            : row.value >= 1000
                              ? "price-spike"
                              : undefined
                        }
                      >
                        {row.value.toFixed(2)}
                      </td>
                      {verified ? (
                        <td>{delta === null ? "—" : (delta > 0 ? "+" : "") + delta.toFixed(2)}</td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <p role="status">
          {isLoading
            ? "Loading price points…"
            : error
              ? "Price ranking unavailable. Historical series remain independent."
              : "No recent verified settlement interval."}
        </p>
      )}
    </section>
  );
}
