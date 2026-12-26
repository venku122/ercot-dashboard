import { PersonalDashboard, Watch, choices, readPreferences } from "./dashboard/PersonalDashboard";
import { enabled as alertsEnabled } from "./dashboard/preferences";
import { SettlementPrices } from "./dashboard/SettlementPrices";
import { OutlookPreview } from "./dashboard/NextDayOutlook";
import { startRangeMeasurement } from "./dashboard/performance";
import { chartMarkers } from "./dashboard/operations-timeline";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type CSSProperties,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";

import { MobileDialog } from "./components/MobileDialog";
import { DataLifecycleMessage } from "./components/DataLifecycleMessage";
import { Button } from "./components/ui/button";
import { loadPairedHeadroom, loadSeries } from "./dashboard/api";
import { shouldCommitRequest } from "./dashboard/request-generation";
import { rationalizeAlerts, type PublicAlert } from "./dashboard/alert-policy";
import { chartDefinitions, chartGroups, seriesKey } from "./dashboard/chart-config";
import { chartCoordinator } from "./dashboard/chart-coordinator";
import { OverviewCharts } from "./dashboard/OverviewCharts";
import {
  evidenceTime,
  homepageSeries,
  overviewChartIds,
  engineeringChartIds,
} from "./dashboard/homepage-model";
import { sortDiagnostics, summarizeDiagnostics } from "./dashboard/diagnostics";
import {
  dataLifecycleCopy,
  resolveDataLifecycleState,
  type DataLifecycleState,
} from "./dashboard/data-lifecycle";
import { OperationsTimeline } from "./dashboard/OperationsTimeline";
import { buildDerivedMetrics } from "./dashboard/derived-metrics";
import { useOverviewData } from "./dashboard/data-hooks";
import {
  chartGroupDefinition,
  chartGroupDisplayLabel,
  criticalMetricDefinitions,
  dashboardViewDefinition,
  dashboardViewDefinitions,
  dashboardViewForGroup,
  initiallyCollapsedGroups,
  moreDashboardViewIds,
  primaryDashboardViewIds,
  reserveMarginPercent,
  type CriticalMetricId,
  type DashboardViewId,
} from "./dashboard/information-architecture";
import { buildHeroTrend, unavailableHeroTrend, type HeroTrend } from "./dashboard/hero-trends";
import { buildGridHealthScore } from "./dashboard/grid-health-score";
import { historicalContextAsOf } from "./dashboard/historical-context";
import { buildOperatingSummary } from "./dashboard/operating-summary";
import {
  ERCOT_CALENDAR_PRESETS,
  ERCOT_DURATION_PRESETS,
  EXTRA_DURATION_PRESETS,
  ERCOT_TIME_RANGE_CONFIG,
  toErcotTimeState,
} from "./dashboard/time-range-adapter";
import { formatWindCondition, weatherStations } from "./dashboard/weather";
import type {
  CompareMode,
  DashboardState,
  LegendMode,
  LoadedSeries,
  SourceHealth,
} from "./dashboard/types";
import {
  dashboardStateFromUrl,
  dashboardStateToUrl,
  dashboardViewFromUrl,
  dashboardViewToUrl,
} from "./dashboard/url-state";
import { mediaQueryMatches, MOBILE_MEDIA_QUERY, useMediaQuery } from "./dashboard/use-media-query";
import { formatAge, formatValue } from "./dashboard/units";
import {
  createRelativeRange,
  commitFixedTimeRange,
  pauseTimeRange,
  resetTimeRange,
  TimeRangePicker,
} from "./time-range";

const ChartCard = lazy(() =>
  import("./dashboard/ChartCard").then((module) => ({ default: module.ChartCard })),
);
const OutlookView = lazy(() =>
  import("./dashboard/OutlookView").then((module) => ({ default: module.OutlookView })),
);
const HistoricalContextPanel = lazy(() =>
  import("./dashboard/HistoricalContextPanel").then((module) => ({
    default: module.HistoricalContextPanel,
  })),
);
const NetLoadPanel = lazy(() =>
  import("./dashboard/NetLoadPanel").then((module) => ({ default: module.NetLoadPanel })),
);
const RegionalGeographyPanel = lazy(() =>
  import("./dashboard/RegionalGeographyPanel").then((module) => ({
    default: module.RegionalGeographyPanel,
  })),
);
const MarketMechanicsPanel = lazy(() =>
  import("./dashboard/MarketMechanicsPanel").then((module) => ({
    default: module.MarketMechanicsPanel,
  })),
);
const MarketGeographyPanel = lazy(() =>
  import("./dashboard/MarketGeographyPanel").then((module) => ({
    default: module.MarketGeographyPanel,
  })),
);
const GridEventTimeline = lazy(() =>
  import("./dashboard/GridEventTimeline").then((module) => ({
    default: module.GridEventTimeline,
  })),
);
const TexasGridView = lazy(() =>
  import("./dashboard/TexasGridView").then((module) => ({ default: module.TexasGridView })),
);
const ExternalContextView = lazy(() =>
  import("./dashboard/ExternalContextView").then((module) => ({
    default: module.ExternalContextView,
  })),
);

const nowSeconds = () => Math.floor(Date.now() / 1000);

function dashboardViewForUrl(url: URL): DashboardViewId {
  if (!url.searchParams.has("view")) {
    const inspected = chartDefinitions.find(
      (chart) => chart.id === url.searchParams.get("inspect"),
    );
    if (inspected) return dashboardViewForGroup(inspected.group);
  }
  return dashboardViewFromUrl(url);
}

const overviewQueries = [
  { id: "demand", metric: "ercot.supply_demand.demand_mw" },
  { id: "capacity", metric: "ercot.supply_demand.available_capacity_mw" },
  { id: "frequency", metric: "ercot.Frequency.Current_Frequency" },
  { id: "price", metric: "ercot.pricing", tags: ["ercot_region:HB_HOUSTON"] },
] as const;

function WeatherConditions({
  latest,
}: {
  latest: Map<string, { ts: number; value: number } | null>;
}) {
  return (
    <section aria-labelledby="weather-conditions-title" className="weather-conditions">
      <div className="weather-conditions-heading">
        <p className="eyebrow">Latest METAR</p>
        <h2 id="weather-conditions-title">Current wind conditions</h2>
        <p>Arrows show where the air is moving; the compass label shows where it comes from.</p>
      </div>
      <div className="weather-conditions-grid">
        {weatherStations.map((station) => {
          const condition = formatWindCondition(
            latest.get(`weather-${station.id}-speed`) ?? undefined,
            latest.get(`weather-${station.id}-direction`) ?? undefined,
            latest.get(`weather-${station.id}-gust`) ?? undefined,
          );
          return (
            <article aria-label={`${station.label}: ${condition.accessible}`} key={station.code}>
              <span>{station.label}</span>
              <strong>{condition.headline}</strong>
              <small>{condition.detail}</small>
            </article>
          );
        })}
      </div>
    </section>
  );
}

type MobileDialogName = "personal" | "controls" | "events" | "more" | "sources" | null;

type ControlProps = {
  onExplicitLegend: () => void;
  setState: Dispatch<SetStateAction<DashboardState>>;
  state: DashboardState;
};

function DashboardControls({ onExplicitLegend, setState, state }: ControlProps) {
  return (
    <>
      <label>
        <span>Compare</span>
        <select
          aria-label="Compare time"
          onChange={(event) =>
            setState((current) => ({
              ...current,
              compare: event.target.value as CompareMode,
            }))
          }
          value={state.compare}
        >
          <option value="none">Off</option>
          <option value="previous_period">Previous period</option>
          <option value="day">Previous day</option>
          <option value="week">Previous week</option>
          <option value="custom">Custom offset</option>
        </select>
      </label>
      {state.compare === "custom" ? (
        <label>
          <span>Compare offset hours</span>
          <input
            aria-label="Custom comparison offset hours"
            max={8760}
            min={1 / 12}
            onChange={(event) => {
              const seconds = Number(event.target.value) * 3600;
              if (!Number.isFinite(seconds) || seconds < 300) return;
              setState((current) => ({ ...current, customCompareSeconds: seconds }));
            }}
            step={1}
            type="number"
            value={state.customCompareSeconds / 3600}
          />
        </label>
      ) : null}
      <label>
        <span>Legend</span>
        <select
          aria-label="Legend detail"
          onChange={(event) => {
            onExplicitLegend();
            setState((current) => ({
              ...current,
              legendMode: event.target.value as LegendMode,
            }));
          }}
          value={state.legendMode}
        >
          <option value="expanded">Statistics</option>
          <option value="compact">Compact</option>
        </select>
      </label>
      <label className="checkbox-control">
        <input
          checked={state.events}
          onChange={(event) =>
            setState((current) => ({ ...current, events: event.target.checked }))
          }
          type="checkbox"
        />
        <span>Operations events</span>
      </label>
      <label>
        <span>Chart markers</span>
        <select
          aria-label="Chart markers"
          disabled={!state.events}
          value={state.eventMarkers}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (value === "alerts" || value === "all" || value === "none")
              setState((current) => ({ ...current, eventMarkers: value }));
          }}
        >
          <option value="alerts">Watches, warnings &amp; emergencies</option>
          <option value="all">All messages</option>
          <option value="none">Off</option>
        </select>
      </label>
    </>
  );
}

function HeroTrendDetail({
  id,
  label,
  loading,
  trend,
}: {
  id: CriticalMetricId;
  label: string;
  loading: boolean;
  trend: HeroTrend;
}) {
  const directionLabel =
    trend.direction === "up"
      ? "increasing"
      : trend.direction === "down"
        ? "decreasing"
        : trend.direction === "steady"
          ? "unchanged"
          : "unavailable";
  const accessibleLabel = loading
    ? `${label} trend is loading for the last hour.`
    : `${label} trend is ${directionLabel}: ${trend.deltaLabel}, ${trend.comparisonLabel}. ${trend.timestampLabel}.`;
  return (
    <div
      aria-label={accessibleLabel}
      className="hero-trend"
      data-direction={loading ? "unavailable" : trend.direction}
      data-hero-trend={id}
      role="group"
    >
      <span className="hero-trend-delta">
        <span aria-hidden="true">{loading ? "…" : trend.arrow}</span>{" "}
        {loading ? "Loading trend…" : trend.deltaLabel}
      </span>
      <span className="hero-trend-meta">
        <span>{trend.comparisonLabel}</span>
        {trend.observedAt === null ? (
          <span>{trend.timestampLabel}</span>
        ) : (
          <time dateTime={new Date(trend.observedAt * 1000).toISOString()}>
            {trend.timestampLabel}
          </time>
        )}
      </span>
    </div>
  );
}

function MetricOverviewCard({
  item,
  loading,
}: {
  item: {
    id: CriticalMetricId;
    label: string;
    trend: HeroTrend;
    unit: string | null;
    value: number | null;
  };
  loading: boolean;
}) {
  const trendUnavailable = !loading && item.trend.direction === "unavailable";
  const valueLabel = loading
    ? "Loading…"
    : item.unit === null
      ? "—"
      : formatValue(item.value, item.unit);
  return (
    <article
      aria-label={`${item.label}: ${loading ? "loading" : item.unit === null ? "unavailable" : valueLabel}.`}
      className="overview-card"
      data-metric-id={item.id}
    >
      <span className="overview-card-label">
        <MetricIcon id={item.id} />
        {item.label}
      </span>
      <strong>{valueLabel}</strong>
      {trendUnavailable ? (
        <div aria-hidden="true" className="hero-trend hero-trend-empty" />
      ) : (
        <HeroTrendDetail id={item.id} label={item.label} loading={loading} trend={item.trend} />
      )}
    </article>
  );
}

function MetricIcon({ id }: { id: CriticalMetricId }) {
  const paths: Record<CriticalMetricId, ReactNode> = {
    "available-capacity": <path d="M4 15h16M6 15V9m4 6V5m4 10V8m4 7V3" />,
    demand: <path d="m13 2-7 11h6l-1 9 7-12h-6l1-8Z" />,
    frequency: <path d="M3 12h3l2-6 4 12 3-9 2 3h4" />,
    "grid-status": <path d="M12 3 4 7v5c0 5 3.4 8 8 9 4.6-1 8-4 8-9V7l-8-4Zm-3 9 2 2 4-5" />,
    "real-time-price": <path d="M12 2v20m4-16H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H7" />,
    "reserve-margin": <path d="M4 18 9 12l4 3 7-9M15 6h5v5" />,
  };
  return (
    <svg aria-hidden="true" className="metric-icon" fill="none" viewBox="0 0 24 24">
      {paths[id]}
    </svg>
  );
}

function GridHealthSummary({
  gridHealth,
}: {
  gridHealth: ReturnType<typeof buildGridHealthScore>;
}) {
  const pressures = gridHealth.factors
    .filter((factor) => factor.penalty !== null && factor.penalty > 0)
    .sort((left, right) => (right.penalty ?? 0) - (left.penalty ?? 0))
    .slice(0, 2)
    .map((factor) => factor.label.toLowerCase());
  const accessibleFactors = gridHealth.factors
    .map((factor) => {
      if (factor.penalty === null) {
        return `${factor.label}: unavailable, ${String(factor.weight)} points possible`;
      }
      return `${factor.label}: ${String(Math.round(factor.weight - factor.penalty))} of ${String(factor.weight)} points retained`;
    })
    .join(". ");
  const availableFactors = gridHealth.factors.filter((factor) => factor.available).length;
  const scoreBand =
    gridHealth.score === null
      ? "Unavailable"
      : gridHealth.score >= 85
        ? "Normal · 85–100"
        : gridHealth.score >= 70
          ? "Watch · 70–84"
          : gridHealth.score >= 50
            ? "Strained · 50–69"
            : "Critical · below 50";
  return (
    <section
      aria-label={`Grid Health: ${gridHealth.label}. ${gridHealth.score === null ? "Not enough fresh inputs to calculate the score." : `${String(gridHealth.score)} of 100 with ${String(gridHealth.coveragePercent)} percent input coverage.`} ${accessibleFactors}`}
      className="grid-health-summary"
      data-health-status={gridHealth.status}
    >
      <div className="grid-health-summary-heading">
        <div>
          <span>Grid Health</span>
          <strong>{gridHealth.label}</strong>
        </div>
        <div className="grid-health-summary-score">
          {gridHealth.score === null ? (
            <strong>Not enough fresh inputs</strong>
          ) : (
            <strong>
              {String(gridHealth.score)} <span>/ 100</span>
            </strong>
          )}
          {gridHealth.coveragePercent < 100 ? (
            <small>{String(gridHealth.coveragePercent)}% input coverage</small>
          ) : null}
        </div>
      </div>
      <div aria-hidden="true" className="grid-health-contribution-bar">
        {gridHealth.factors.map((factor) => {
          const retained = factor.penalty === null ? 0 : factor.weight - factor.penalty;
          const style = {
            "--factor-retained": `${String((retained / factor.weight) * 100)}%`,
            "--factor-weight": String(factor.weight),
          } as CSSProperties;
          return (
            <span
              className="grid-health-contribution"
              data-available={factor.available}
              key={factor.id}
              style={style}
              title={`${factor.label}: ${factor.available ? `${String(Math.round(retained))} of ${String(factor.weight)} points` : "input unavailable"}`}
            />
          );
        })}
      </div>
      <dl className="grid-health-context">
        <div>
          <dt>Score band</dt>
          <dd>{scoreBand}</dd>
        </div>
        <div>
          <dt>Inputs reporting</dt>
          <dd>
            {String(availableFactors)} of {String(gridHealth.factors.length)}
          </dd>
        </div>
        <div>
          <dt>Main pressure</dt>
          <dd>{pressures.length ? pressures.join(", ") : "None in available inputs"}</dd>
        </div>
      </dl>
    </section>
  );
}

const navIcons: Partial<Record<DashboardViewId, string>> = {
  overview: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  outlook: "M3 5h18v16H3z M7 3v5m10-5v5M3 10h18m-13 5h4",
  generation: "M14 2L4 14h7l-1 8 10-12h-7z",
  reliability: "M12 2l9 4v6c0 5-6 9-9 10-3-1-9-5-9-10V6z M8 12l3 3 5-6",
  market: "M3 17l7-7 4 4 7-9m-6 0h6v6",
  weather: "M6 18a4 4 0 1 1 0-8 6 6 0 0 1 12 0 4 4 0 0 1 0 8Z",
  advanced: "M2 12h5l3-9 4 18 3-9h5",
  diagnostics: "M2 4h20v14H2z M8 22h8m-4-4v4M5 11h4l2-4 3 8 2-4h3",
};
function DashboardViewNavigation({
  activeView,
  mobile,
  onNavigate,
  onOpenMore,
  moreTriggerRef,
}: {
  activeView: DashboardViewId;
  mobile: boolean;
  onNavigate: (view: DashboardViewId) => void;
  onOpenMore: () => void;
  moreTriggerRef: RefObject<HTMLButtonElement | null>;
}) {
  const primaryViews = dashboardViewDefinitions.filter((view) =>
    primaryDashboardViewIds.includes(view.id),
  );
  const moreActive = moreDashboardViewIds.includes(activeView);
  return (
    <nav
      aria-label="Dashboard views"
      className={`dashboard-view-nav ${mobile ? "mobile-section-nav" : "desktop-view-nav"}`}
      data-navigation-surface={mobile ? "mobile" : "desktop"}
    >
      {primaryViews.map((view) => (
        <button
          aria-current={activeView === view.id ? "page" : undefined}
          aria-label={`${view.label} view`}
          key={view.id}
          onClick={() => onNavigate(view.id)}
          type="button"
        >
          {mobile ? (
            <svg aria-hidden="true" viewBox="0 0 24 24">
              <path d={navIcons[view.id]} />
            </svg>
          ) : null}
          {view.label}
        </button>
      ))}
      <button
        aria-current={moreActive ? "page" : undefined}
        aria-haspopup="dialog"
        aria-label={
          moreActive
            ? `More views, ${dashboardViewDefinition(activeView).label} selected`
            : "More views"
        }
        onClick={onOpenMore}
        ref={moreTriggerRef}
        type="button"
      >
        {mobile ? (
          <svg aria-hidden="true" viewBox="0 0 24 24">
            <path d="M4 12h1m6 0h1m6 0h1" strokeWidth="3" />
          </svg>
        ) : null}
        More
      </button>
    </nav>
  );
}

function DiagnosticList({
  lifecycleState,
  sources,
}: {
  lifecycleState: DataLifecycleState;
  sources: readonly SourceHealth[];
}) {
  if (lifecycleState !== "ready") {
    return (
      <DataLifecycleMessage
        detail={
          lifecycleState === "waiting"
            ? "No source-health sample has been reported yet."
            : undefined
        }
        state={lifecycleState}
      />
    );
  }
  return (
    <div className="diagnostic-list">
      {sources.map((source) => (
        <article className={`diagnostic-item status-${source.state}`} key={source.source_id}>
          <header>
            <strong>{source.display_name}</strong>
            <span>{source.state}</span>
          </header>
          <p>
            Collection {source.collection_state} · data {source.freshness_state} ·{" "}
            {formatAge(source.data_age_seconds)}
          </p>
          {source.missing_fields?.length ? (
            <p role="status">Missing at latest report · {source.missing_fields.join(", ")}</p>
          ) : null}
          {source.provenance?.retrieved_at ? (
            <details>
              <summary>Source times and field coverage</summary>
              <p>
                {source.provenance.time_basis === "interval_end"
                  ? "Interval ending"
                  : source.provenance.time_basis === "publication"
                    ? "Report time"
                    : source.source_id === "operations_messages"
                      ? "Most recent message"
                      : "Observation"}{" "}
                ·{" "}
                {source.data_timestamp_ts ? evidenceTime(source.data_timestamp_ts) : "Unavailable"}
              </p>
              {source.source_timestamp_ts &&
              !["metar", "operations_messages", "ercot_eea"].includes(source.source_id) &&
              source.provenance.time_basis !== "publication" ? (
                <p>Published · {evidenceTime(source.source_timestamp_ts)}</p>
              ) : null}
              <p>Retrieved · {evidenceTime(source.provenance.retrieved_at)}</p>
              {source.updated_at ? (
                <p>Health report received · {evidenceTime(source.updated_at)}</p>
              ) : null}
              {Object.entries(source.field_last_observed ?? {}).map(([field, ts]) => (
                <p key={field}>
                  {field} · last observed {evidenceTime(ts)}
                </p>
              ))}
            </details>
          ) : source.source_timestamp_ts ? (
            <time dateTime={new Date(source.source_timestamp_ts * 1000).toISOString()}>
              Source observation{" "}
              {new Date(source.source_timestamp_ts * 1000).toLocaleString("en-US", {
                timeZone: "America/Chicago",
                timeZoneName: "short",
              })}
            </time>
          ) : null}
          {source.last_error ? <p className="diagnostic-error">{source.last_error}</p> : null}
        </article>
      ))}
    </div>
  );
}

export function App() {
  const initialUrl = useMemo(() => new URL(window.location.href), []);
  const initialMobile = useRef(mediaQueryMatches(MOBILE_MEDIA_QUERY)).current;
  const initialView = useMemo(() => dashboardViewForUrl(initialUrl), [initialUrl]);
  const explicitLegendRef = useRef(initialUrl.searchParams.has("legend"));
  const [state, setState] = useState<DashboardState>(() => {
    const parsed = dashboardStateFromUrl(initialUrl, nowSeconds());
    return initialMobile && !explicitLegendRef.current
      ? { ...parsed, legendMode: "compact" }
      : parsed;
  });
  const [seriesData, setSeriesData] = useState<Map<string, LoadedSeries>>(new Map());
  const overviewSeriesData = useMemo(() => homepageSeries(seriesData), [seriesData]);
  const seriesDataRef = useRef(seriesData);
  const requestGenerationRef = useRef(0);
  const historyControllers = useRef(new Set<AbortController>());
  const [historyQueueRevision, setHistoryQueueRevision] = useState(0);
  useEffect(
    () => () => {
      for (const controller of historyControllers.current) controller.abort();
      historyControllers.current.clear();
      loadedChartIdsRef.current.clear();
      loadedChartContextRef.current = "";
      requestGenerationRef.current += 1;
    },
    [],
  );
  const [light, setLight] = useState(false);
  const [clockMs, setClockMs] = useState(() => Date.now());
  const [loading, setLoading] = useState(false);
  const [chartErrors, setChartErrors] = useState<Map<string, string>>(new Map());
  const requestError = chartErrors.values().next().value ?? null;
  const [requestRevision, setRequestRevision] = useState(0);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => {
    const collapsed = initiallyCollapsedGroups(initialMobile);
    for (const group of dashboardViewDefinition(initialView).groups) collapsed.delete(group);
    const inspected = chartDefinitions.find((chart) => chart.id === state.expandedChart);
    if (inspected) collapsed.delete(inspected.group);
    return collapsed;
  });
  const [activeChartIds, setActiveChartIds] = useState<Set<string>>(new Set());
  const loadedChartContextRef = useRef("");
  const loadedChartIdsRef = useRef<Set<string>>(new Set());
  const [mobileDialog, setMobileDialog] = useState<MobileDialogName>(null);
  const [selectedView, setSelectedView] = useState<DashboardViewId>(initialView);
  const [preferences, setPreferences] = useState(readPreferences);
  const watching = alertsEnabled(preferences.rules);
  const layout = preferences.layouts.find((l) => l.name === preferences.active);
  const customOverview =
    selectedView === "overview" &&
    !!layout &&
    (!state.expandedChart || layout.charts.includes(state.expandedChart));
  useEffect(() => {
    const view = dashboardViewDefinition(selectedView);
    const overview = selectedView === "overview";
    document.title = overview
      ? "ERCOT Grid Dashboard | Live Texas Power Grid"
      : view.label + " | ERCOT Grid Dashboard";
    const url = "https://ercot.tarazevits.io/" + (overview ? "" : "?view=" + selectedView);
    const description = overview
      ? "Track Texas electricity demand, available capacity, grid frequency, wholesale prices and the next-day ERCOT outlook."
      : view.description;
    document.querySelector('link[rel="canonical"]')?.setAttribute("href", url);
    document.querySelector('meta[property="og:url"]')?.setAttribute("content", url);
    document.querySelector('meta[name="description"]')?.setAttribute("content", description);
    for (const [key, value] of Object.entries({
      title: document.title,
      description,
      image: "https://ercot.tarazevits.io/share/cards/" + selectedView + ".png",
      "image:alt": document.title,
    })) {
      for (const tag of document.querySelectorAll(
        'meta[property="og:' + key + '"],meta[name="twitter:' + key + '"]',
      ))
        tag.setAttribute("content", value);
    }
  }, [selectedView]);
  const isMobile = useMediaQuery(MOBILE_MEDIA_QUERY);
  const controlsTriggerRef = useRef<HTMLButtonElement>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const sourcesTriggerRef = useRef<HTMLButtonElement>(null);
  const eventsTriggerRef = useRef<HTMLButtonElement>(null);
  const dashboardTitleRef = useRef<HTMLHeadingElement>(null);
  const viewHeadingRef = useRef<HTMLHeadingElement>(null);
  const resolvedTime = useMemo(() => toErcotTimeState(state.time, clockMs), [clockMs, state.time]);
  const [seriesTime, setSeriesTime] = useState(resolvedTime);
  useEffect(() => {
    const unsubscribe = chartCoordinator.subscribe((_timestamp, pinned) => {
      if (pinned)
        setState((current) =>
          current.time.playback.kind === "running"
            ? {
                ...current,
                time: pauseTimeRange(current.time, seriesTime.end * 1000, ERCOT_TIME_RANGE_CONFIG),
              }
            : current,
        );
    });
    return () => {
      unsubscribe();
    };
  }, [seriesTime.end]);
  const {
    derivedContext,
    error: overviewError,
    events,
    isLoading: overviewLoading,
    isValidating: overviewValidating,
    latest,
    retry: retryOverview,
    sourceHealth,
    statusEvents,
    trendBaselines,
  } = useOverviewData({
    weatherEnabled: selectedView === "weather",
    enabled: watching || !["outlook", "texas-grid", "external-context"].includes(selectedView),
    eventsEnabled: state.events,
    overviewQueries,
    time: resolvedTime,
  });
  const overviewAsOf = Math.floor(clockMs / 1000);
  const effectiveRequestError = overviewError ?? requestError;

  useEffect(() => {
    seriesDataRef.current = seriesData;
  }, [seriesData]);

  useEffect(() => {
    if (explicitLegendRef.current) return;
    setState((current) => ({
      ...current,
      legendMode: "compact",
    }));
  }, [isMobile]);

  useEffect(() => {
    const refreshClock = () => {
      if (!document.hidden) setClockMs(Date.now());
    };
    const interval = window.setInterval(refreshClock, 30_000);
    document.addEventListener("visibilitychange", refreshClock);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refreshClock);
    };
  }, []);

  useEffect(() => {
    const next = dashboardViewToUrl(
      selectedView,
      dashboardStateToUrl(state, new URL(window.location.href)),
    );
    window.history.replaceState(null, "", next);
  }, [selectedView, state]);

  useEffect(() => {
    const restore = () => {
      const url = new URL(window.location.href);
      explicitLegendRef.current = url.searchParams.has("legend");
      setSelectedView(dashboardViewForUrl(url));
      const restored = dashboardStateFromUrl(url, nowSeconds());
      setState(
        isMobile && !explicitLegendRef.current ? { ...restored, legendMode: "compact" } : restored,
      );
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [isMobile]);

  useEffect(() => {
    const controller = new AbortController();
    const loadKey = (chart: (typeof chartDefinitions)[number]) =>
      selectedView === "overview" && chart.id === "capacity-headroom"
        ? "capacity-headroom:prc-only"
        : chart.id;
    const loadContext = JSON.stringify([
      resolvedTime.start,
      resolvedTime.end,
      state.compare,
      state.customCompareSeconds,
      requestRevision,
    ]);
    const priorSeriesData = seriesDataRef.current;
    if (loadedChartContextRef.current !== loadContext) {
      for (const pending of historyControllers.current) pending.abort();
      historyControllers.current.clear();
      requestGenerationRef.current += 1;
      loadedChartContextRef.current = loadContext;
      loadedChartIdsRef.current.clear();
      setChartErrors(new Map());
    }
    const requestGeneration = requestGenerationRef.current;
    // Serialize visibility batches. New placements reuse completed data and wait
    // for the current batch instead of aborting and duplicating its requests.
    if (historyControllers.current.size) return;
    const requestedCharts = chartDefinitions
      .filter(
        (chart) =>
          (selectedView === "overview"
            ? (customOverview && layout.charts.includes(chart.id)) ||
              overviewChartIds.has(chart.id) ||
              engineeringChartIds.has(chart.id)
            : dashboardViewForGroup(chart.group) === selectedView) &&
          (activeChartIds.has(chart.id) ||
            (selectedView === "overview" &&
              ["supply-demand", "capacity-headroom", "pricing", "frequency"].includes(chart.id)) ||
            (selectedView === "overview" &&
              chart.id === "capacity-headroom" &&
              activeChartIds.has("overview-headroom"))) &&
          (selectedView === "overview" || !collapsedGroups.has(chart.group)) &&
          !loadedChartIdsRef.current.has(loadKey(chart)),
      )
      .map((chart) =>
        selectedView === "overview" && chart.id === "capacity-headroom"
          ? { ...chart, series: chart.series.filter((series) => series.id === "prc") }
          : chart,
      );
    if (!requestedCharts.length) {
      setLoading(false);
      return;
    }
    for (const chart of requestedCharts) loadedChartIdsRef.current.add(loadKey(chart));
    historyControllers.current.add(controller);
    setLoading(true);
    const realtime =
      selectedView !== "overview" &&
      requestedCharts.some((chart) => chart.id === "capacity-headroom");
    const paired =
      realtime ||
      (selectedView === "overview" && requestedCharts.some((chart) => chart.id === "supply-demand"))
        ? loadPairedHeadroom(
            resolvedTime,
            state.compare,
            state.customCompareSeconds,
            controller.signal,
            realtime,
          ).catch(() => ({
            points: [],
            compare: [],
            meta: { bucket_seconds: null },
            error: "Matched observations unavailable",
          }))
        : null;
    void Promise.all([
      paired,
      loadSeries(
        requestedCharts,
        resolvedTime,
        state.compare,
        state.customCompareSeconds,
        controller.signal,
        priorSeriesData,
      ),
    ])
      .then(([headroom, nextSeries]) => {
        if (headroom)
          nextSeries.set(
            realtime ? "capacity-headroom:headroom" : "overview-headroom:headroom",
            headroom,
          );
        if (
          !shouldCommitRequest(requestGeneration, requestGenerationRef.current, controller.signal)
        )
          return;
        setSeriesData((current) => new Map([...current, ...nextSeries]));
        setSeriesTime(resolvedTime);
      })
      .catch((error: unknown) => {
        if (
          !shouldCommitRequest(requestGeneration, requestGenerationRef.current, controller.signal)
        )
          return;
        // Keep failed keys attempted for this generation. Explicit retry or a
        // new window invalidates them; the visibility queue must not hot-loop.
        setChartErrors((current) => {
          const next = new Map(current);
          for (const chart of requestedCharts)
            next.set(chart.id, error instanceof Error ? error.message : String(error));
          return next;
        });
      })
      .finally(() => {
        historyControllers.current.delete(controller);
        if (
          shouldCommitRequest(requestGeneration, requestGenerationRef.current, controller.signal)
        ) {
          setLoading(false);
          setHistoryQueueRevision((value) => value + 1);
        }
      });
  }, [
    historyQueueRevision,
    customOverview,
    layout,
    activeChartIds,
    collapsedGroups,
    state.compare,
    state.customCompareSeconds,
    resolvedTime.end,
    resolvedTime.start,
    requestRevision,
    selectedView,
  ]);

  useEffect(() => {
    const groups = dashboardViewDefinition(selectedView).groups;
    setCollapsedGroups((current) => {
      const next = new Set(current);
      for (const group of groups) next.delete(group);
      return next;
    });
  }, [selectedView]);

  useEffect(() => {
    const closeInspect = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      chartCoordinator.clearPin();
      setState((current) => ({ ...current, expandedChart: null }));
    };
    window.addEventListener("keydown", closeInspect);
    return () => window.removeEventListener("keydown", closeInspect);
  }, []);

  useEffect(() => {
    if (!state.expandedChart) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [state.expandedChart]);

  const healthById = useMemo(
    () => new Map(sourceHealth.map((source) => [source.source_id, source])),
    [sourceHealth],
  );
  const sortedHealth = useMemo(() => sortDiagnostics(sourceHealth), [sourceHealth]);
  const diagnostics = useMemo(() => summarizeDiagnostics(sourceHealth), [sourceHealth]);
  const healthCounts = diagnostics.counts;
  const publicAlerts = useMemo(
    () => rationalizeAlerts(statusEvents, sourceHealth, Boolean(effectiveRequestError)),
    [effectiveRequestError, sourceHealth, statusEvents],
  );

  const onZoom = useCallback((start: number, end: number) => {
    setState((current) => ({
      ...current,
      time: commitFixedTimeRange(
        current.time,
        Math.round(start * 1000),
        Math.round(end * 1000),
        "zoom",
      ),
    }));
  }, []);

  const setChartVisible = useCallback((chartId: string, visible: boolean) => {
    setActiveChartIds((current) => {
      const next = new Set(current);
      if (visible) next.add(chartId);
      else next.delete(chartId);
      return next;
    });
  }, []);

  const soloSeries = useCallback((chartId: string, key: string) => {
    setState((current) => {
      const chart = chartDefinitions.find((definition) => definition.id === chartId);
      if (!chart) return current;
      const keys = chart.series.map((series) => seriesKey(chart.id, series.id));
      const alreadySolo = keys.every(
        (candidate) => candidate === key || current.hiddenSeries.has(candidate),
      );
      const hiddenSeries = new Set(current.hiddenSeries);
      for (const candidate of keys) {
        if (alreadySolo || candidate === key) hiddenSeries.delete(candidate);
        else hiddenSeries.add(candidate);
      }
      return { ...current, hiddenSeries };
    });
  }, []);

  const navigateToView = useCallback(
    (view: DashboardViewId) => {
      if (view === selectedView) {
        window.scrollTo({ behavior: "smooth", top: 0 });
        (view === "overview" ? dashboardTitleRef.current : viewHeadingRef.current)?.focus({
          preventScroll: true,
        });
        return;
      }
      window.history.pushState(
        null,
        "",
        dashboardViewToUrl(
          view,
          dashboardStateToUrl({ ...state, expandedChart: null }, new URL(window.location.href)),
        ),
      );
      const groups = dashboardViewDefinition(view).groups;
      chartCoordinator.clearPin();
      setState((current) => ({ ...current, expandedChart: null }));
      setSelectedView(view);
      setMobileDialog(null);
      setCollapsedGroups((current) => {
        const next = new Set(current);
        for (const group of groups) next.delete(group);
        return next;
      });
      window.requestAnimationFrame(() => {
        window.scrollTo({ behavior: "smooth", top: 0 });
        (view === "overview" ? dashboardTitleRef.current : viewHeadingRef.current)?.focus({
          preventScroll: true,
        });
      });
    },
    [selectedView, state],
  );

  const demandPoint = latest.get("demand") ?? null;
  const capacityPoint = latest.get("capacity") ?? null;
  const frequencyPoint = latest.get("frequency") ?? null;
  const pricePoint = latest.get("price") ?? null;
  const demand = demandPoint?.value ?? null;
  const availableCapacity = capacityPoint?.value ?? null;
  const reserveMargin = reserveMarginPercent(demand, availableCapacity);
  const criticalValues: Record<CriticalMetricId, number | null> = {
    "available-capacity": availableCapacity,
    demand,
    frequency: frequencyPoint?.value ?? null,
    "grid-status": null,
    "real-time-price": pricePoint?.value ?? null,
    "reserve-margin": reserveMargin,
  };
  const reserveBaseline = reserveMarginPercent(
    trendBaselines.get("demand")?.[1] ?? null,
    trendBaselines.get("capacity")?.[1] ?? null,
  );
  const reserveObservedAt =
    demandPoint && capacityPoint ? Math.min(demandPoint.ts, capacityPoint.ts) : null;
  const heroTrends: Record<CriticalMetricId, HeroTrend> = {
    "available-capacity": buildHeroTrend(
      availableCapacity,
      trendBaselines.get("capacity")?.[1] ?? null,
      "MW",
      capacityPoint?.ts ?? null,
    ),
    demand: buildHeroTrend(
      demand,
      trendBaselines.get("demand")?.[1] ?? null,
      "MW",
      demandPoint?.ts ?? null,
    ),
    frequency: buildHeroTrend(
      frequencyPoint?.value ?? null,
      trendBaselines.get("frequency")?.[1] ?? null,
      "Hz",
      frequencyPoint?.ts ?? null,
    ),
    "grid-status": unavailableHeroTrend(null),
    "real-time-price": buildHeroTrend(
      pricePoint?.value ?? null,
      trendBaselines.get("price")?.[1] ?? null,
      "$/MWh",
      pricePoint?.ts ?? null,
    ),
    "reserve-margin": buildHeroTrend(reserveMargin, reserveBaseline, "%", reserveObservedAt),
  };
  const derivedMetrics = useMemo(
    () =>
      buildDerivedMetrics({
        context: derivedContext,
        latest,
        now: overviewAsOf,
        trendBaselines,
      }),
    [derivedContext, latest, overviewAsOf, trendBaselines],
  );
  const gridHealth = useMemo(
    () => buildGridHealthScore({ context: derivedContext, latest, now: overviewAsOf }),
    [derivedContext, latest, overviewAsOf],
  );
  const overview = criticalMetricDefinitions
    .filter((definition) => definition.id !== "grid-status")
    .map((definition) => ({
      ...definition,
      trend: heroTrends[definition.id],
      value: criticalValues[definition.id],
    }));
  const operatingSummary = useMemo(
    () =>
      buildOperatingSummary({
        events: statusEvents,
        latest,
        now: overviewAsOf,
        requestFailed: Boolean(effectiveRequestError),
        sources: sourceHealth,
      }),
    [effectiveRequestError, latest, overviewAsOf, sourceHealth, statusEvents],
  );
  const eeaTimestamp = latest.get("health-eea")?.ts;
  const compactOperatingLabel =
    overviewLoading && !eeaTimestamp && operatingSummary.operatingState === "unavailable"
      ? "Checking…"
      : {
          clear: "No active EEA",
          emergency: operatingSummary.eeaLevel
            ? `EEA ${operatingSummary.eeaLevel} · Emergency`
            : "Emergency",
          unavailable: "Status unknown",
          watch: "Watch",
        }[operatingSummary.operatingState];
  const compactCoreDataLabel = overviewLoading
    ? "Checking…"
    : {
        current: "Data current",
        limited: operatingSummary.coreObservedAt
          ? "Data limited"
          : ["demand", "capacity", "frequency"].every((id) => latest.get(id))
            ? "Data stale"
            : "Data limited",
        unavailable: "Data unavailable",
      }[operatingSummary.coreDataState];
  const coreTimestamps = ["demand", "capacity", "frequency"].map((id) => latest.get(id)?.ts);
  const lastCoreTime = coreTimestamps.every(
    (ts): ts is number => ts !== undefined && Number.isFinite(ts) && ts <= overviewAsOf + 60,
  )
    ? Math.min(...coreTimestamps)
    : null;
  const updatedAge = lastCoreTime
    ? formatAge(Math.max(0, overviewAsOf - lastCoreTime)).replace(" old", " ago")
    : null;
  const freshnessLabel =
    resolvedTime.mode === "fixed"
      ? "Viewing a fixed analysis window"
      : resolvedTime.paused
        ? updatedAge
          ? `Paused · updated ${updatedAge}`
          : "Paused"
        : updatedAge
          ? `Updated ${updatedAge}`
          : "Awaiting data";
  const sourceDetail = diagnostics.worstSource
    ? diagnostics.worstSource.display_name.replace(/^ERCOT /, "") +
      " " +
      diagnostics.worstSource.state +
      " · data " +
      formatAge(diagnostics.worstSource.data_age_seconds)
    : diagnostics.state === "healthy"
      ? String(healthCounts.healthy) +
        " source" +
        (healthCounts.healthy === 1 ? " is" : "s are") +
        " reporting normally"
      : dataLifecycleCopy.waiting.detail;
  const sourceLifecycleState = resolveDataLifecycleState({
    hasData: sourceHealth.length > 0,
    loading: overviewLoading,
    unavailable: Boolean(effectiveRequestError),
  });
  const sourceHeadline =
    sourceLifecycleState === "ready"
      ? diagnostics.headline
      : dataLifecycleCopy[sourceLifecycleState].title;
  const lifecycleSourceDetail =
    sourceLifecycleState === "ready"
      ? sourceDetail
      : sourceLifecycleState === "waiting"
        ? "No source-health sample has been reported yet."
        : dataLifecycleCopy[sourceLifecycleState].detail;
  const markers = useMemo(
    () => chartMarkers(events, state.events ? state.eventMarkers : "none"),
    [events, state.events, state.eventMarkers],
  );
  const eventsLoading = Boolean(state.events && overviewLoading && !events.length);
  const eventsUnavailable = Boolean(
    state.events && !overviewLoading && effectiveRequestError && !events.length,
  );
  const activeView = dashboardViewDefinition(selectedView);
  const activeChartGroups = chartGroups.filter(
    (group) => selectedView !== "overview" && dashboardViewForGroup(group) === selectedView,
  );
  const featuredChart = chartDefinitions.find((chart) => chart.id === "supply-demand")!;

  const controls = {
    onExplicitLegend: () => {
      explicitLegendRef.current = true;
    },
    setState,
    state,
  };

  const actOnAlert = (alert: PublicAlert) => {
    if (alert.action === "review-operations") setMobileDialog("events");
    else if (alert.action === "review-diagnostics") setMobileDialog("sources");
    else {
      setChartErrors(new Map());
      setRequestRevision((current) => current + 1);
      void retryOverview();
    }
  };

  const quickRanges = (
    <div className="overview-ranges" role="group" aria-label="Quick time ranges">
      {[...EXTRA_DURATION_PRESETS, ...ERCOT_DURATION_PRESETS]
        .filter((p) => [6, 12, 24].includes(p.durationMs / 3600000))
        .map((p) => (
          <button
            key={p.id}
            type="button"
            aria-pressed={
              resolvedTime.mode === "live" && resolvedTime.rangeSeconds === p.durationMs / 1000
            }
            onClick={() => {
              startRangeMeasurement();
              setState((current) => ({
                ...current,
                time: createRelativeRange(p.durationMs, p.id, current.time.timezone),
              }));
            }}
          >
            {p.durationMs / 3600000}h
          </button>
        ))}
    </div>
  );
  const renderChart = (
    chart: (typeof chartDefinitions)[number],
    presentation: "featured" | "standard" | "overview" = "standard",
  ) => (
    <Suspense
      fallback={
        <article className="chart-card chart-card-lazy" data-placeholder={chart.id}>
          Loading chart workspace…
        </article>
      }
      key={chart.id}
    >
      <ChartCard
        chart={chart}
        light={light && selectedView === "overview"}
        compare={state.compare}
        markers={markers}
        hiddenSeries={state.hiddenSeries}
        inspect={state.expandedChart === chart.id}
        legendMode={state.legendMode}
        loading={loading}
        mobile={isMobile}
        onInspect={() =>
          setState((current) => ({
            ...current,
            expandedChart: current.expandedChart === chart.id ? null : chart.id,
          }))
        }
        onResetZoom={() =>
          setState((current) => ({
            ...current,
            time:
              current.time.selection.kind === "fixed" && current.time.selection.origin === "zoom"
                ? resetTimeRange(current.time, ERCOT_TIME_RANGE_CONFIG)
                : current.time,
          }))
        }
        onSetCompare={(compare) => setState((current) => ({ ...current, compare }))}
        onSoloSeries={soloSeries}
        onVisibilityChange={setChartVisible}
        onZoom={onZoom}
        presentation={presentation}
        requestError={chartErrors.get(chart.id) ?? null}
        seriesData={selectedView === "overview" ? overviewSeriesData : seriesData}
        sourceHealth={chart.sourceId ? (healthById.get(chart.sourceId) ?? null) : null}
        time={seriesTime}
      />
    </Suspense>
  );

  return (
    <div
      className="dashboard-shell"
      data-overview-theme={selectedView === "overview" && light ? "light" : "dark"}
    >
      <header className="dashboard-header">
        <div className="dashboard-brand">
          <span aria-hidden="true" className="dashboard-brand-mark">
            <svg fill="none" viewBox="0 0 32 32">
              <path d="M2 19h6l5-12 5 18 4-10 2 4h6" />
            </svg>
          </span>
          <div>
            <h1 ref={dashboardTitleRef} tabIndex={-1}>
              ERCOT Grid Dashboard
            </h1>
          </div>
          {selectedView === "overview" ? (
            <button
              type="button"
              className="overview-theme"
              aria-label="Light overview"
              title={light ? "Use dark overview" : "Use light overview"}
              aria-pressed={light}
              onClick={() => setLight(!light)}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24">
                <path
                  d={
                    light
                      ? "M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z"
                      : "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 0-10 0 5 5 0 1 0 10 0"
                  }
                />
              </svg>
            </button>
          ) : null}
        </div>
        {resolvedTime.mode === "fixed" ||
        selectedView === "outlook" ||
        selectedView === "texas-grid" ||
        selectedView === "external-context" ? null : (
          <p className="freshness-state" data-mode={resolvedTime.mode}>
            {freshnessLabel}
          </p>
        )}
        {selectedView === "outlook" ||
        selectedView === "texas-grid" ||
        selectedView === "external-context" ? null : (
          <section
            aria-label="Global dashboard controls"
            className="control-bar compact-control-bar"
          >
            {selectedView === "overview" ? quickRanges : null}
            <TimeRangePicker
              calendarPresets={ERCOT_CALENDAR_PRESETS}
              config={ERCOT_TIME_RANGE_CONFIG}
              nowMs={clockMs}
              onCommit={(time) => setState((current) => ({ ...current, time }))}
              portalClassName={light && selectedView === "overview" ? "picker-light" : ""}
              presentation={isMobile ? "mobile" : "desktop"}
              presets={ERCOT_DURATION_PRESETS}
              extraPresets={EXTRA_DURATION_PRESETS}
              timezoneOptions={["America/Chicago", "UTC", "America/New_York"]}
              value={state.time}
            />
            <Button
              aria-haspopup="dialog"
              onClick={() => setMobileDialog("controls")}
              ref={controlsTriggerRef}
            >
              <span className={isMobile ? "sr-only" : undefined}>Time &amp; compare</span>
              {isMobile ? (
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 20 20"
                  aria-hidden="true"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                >
                  <path d="M2 6h5m4 0h7M2 14h9m4 0h3" />
                  <circle cx="9" cy="6" r="2" />
                  <circle cx="13" cy="14" r="2" />
                </svg>
              ) : null}
            </Button>
          </section>
        )}
      </header>

      {!isMobile ? (
        <DashboardViewNavigation
          activeView={selectedView}
          mobile={false}
          moreTriggerRef={moreTriggerRef}
          onNavigate={navigateToView}
          onOpenMore={() => setMobileDialog("more")}
        />
      ) : null}

      <main
        aria-busy={overviewValidating && !overviewLoading}
        aria-label={`${activeView.label} dashboard view`}
        data-dashboard-view={selectedView}
        data-overview-refresh={overviewValidating && !overviewLoading ? "background" : "idle"}
      >
        {watching && (
          <Watch
            rules={preferences.rules}
            readings={latest}
            sources={sourceHealth}
            notices={publicAlerts}
            now={overviewAsOf}
            ready={!overviewLoading && !overviewError}
          />
        )}
        {selectedView !== "overview" ? (
          <section className="dashboard-view-heading">
            <h2 ref={viewHeadingRef} tabIndex={-1}>
              {activeView.label}
            </h2>
            <p>{activeView.description}</p>
          </section>
        ) : null}

        {selectedView === "overview" ? (
          <>
            <section
              aria-label="Current ERCOT status"
              className="status-strip"
              data-core-state={operatingSummary.coreDataState}
              data-operating-state={operatingSummary.operatingState}
            >
              <div className="status-strip-item">
                <svg aria-hidden="true" viewBox="0 0 24 24">
                  <path
                    d={
                      operatingSummary.operatingState === "clear" && !overviewLoading
                        ? "M12 2l9 4v6c0 5-6 9-9 10-3-1-9-5-9-10V6z M8 12l3 3 5-6"
                        : "M12 3L1 21h22z M12 10v4m0 3v.1"
                    }
                  />
                </svg>
                <strong aria-label={operatingSummary.operatingLabel}>
                  {compactOperatingLabel}
                </strong>
                {eeaTimestamp ? (
                  <time>
                    EEA ·{" "}
                    {new Date(eeaTimestamp * 1000).toLocaleString("en-US", {
                      timeZone: "America/Chicago",
                      month: "short",
                      day: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                      timeZoneName: "short",
                    })}
                  </time>
                ) : null}
              </div>
              <button
                type="button"
                className="status-strip-item overview-diagnostics"
                aria-label="View diagnostics"
                aria-haspopup="dialog"
                onClick={() => setMobileDialog("sources")}
                ref={sourcesTriggerRef}
              >
                <strong aria-live="polite" aria-label={operatingSummary.coreDataLabel}>
                  {compactCoreDataLabel}
                </strong>
                {!overviewLoading && operatingSummary.optionalProblemCount ? (
                  <small data-degraded="">
                    {operatingSummary.optionalProblemCount} optional source
                    {operatingSummary.optionalProblemCount === 1 ? " is" : "s are"} degraded
                  </small>
                ) : (
                  <small>{sourceHealth.length} feeds</small>
                )}
                <span aria-hidden="true">›</span>
              </button>
            </section>

            <OverviewCharts
              renderChart={renderChart}
              seriesData={overviewSeriesData}
              time={seriesTime}
            >
              {customOverview ? (
                <section aria-label="Favorite charts">
                  <div className="personal-actions">
                    <strong>{layout.name}</strong>
                    <button onClick={() => setMobileDialog("personal")}>
                      Layouts &amp; alerts
                    </button>
                  </div>
                  <div className="homepage-chart-grid">
                    {layout.charts.map((id) => (
                      <div
                        key={id}
                        className={layout.charts.length === 1 ? "homepage-full" : "homepage-half"}
                      >
                        {renderChart(choices.find((c) => c.id === id)!, "overview")}
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}
            </OverviewCharts>
            <OutlookPreview now={Math.floor(clockMs / 1000)} />
            <section className="homepage-events" aria-label="Operations context">
              <Button ref={eventsTriggerRef} onClick={() => setMobileDialog("events")}>
                Operations messages · {events.length} in window
              </Button>
              <Button onClick={() => navigateToView("outlook")}>
                Next-day demand &amp; capacity outlook
              </Button>
              <small>
                Messages retain source timestamps. Temporal overlap does not establish cause.
              </small>
            </section>

            {publicAlerts.length ? (
              <details aria-label="Active grid alerts" className="alert-stack compact-alerts">
                <summary role="alert">
                  <span>
                    {String(publicAlerts.length)} active notice
                    {publicAlerts.length === 1 ? "" : "s"}
                  </span>
                  <strong>{publicAlerts[0]?.label}</strong>
                  <span>Review details</span>
                </summary>
                <div>
                  {publicAlerts.map((alert) => (
                    <article
                      className="public-alert"
                      data-alert-severity={alert.severity}
                      key={alert.id}
                    >
                      <header>
                        <span>{alert.severity}</span>
                        <h2>{alert.label}</h2>
                      </header>
                      <dl>
                        <div>
                          <dt>Cause</dt>
                          <dd>{alert.cause}</dd>
                        </div>
                        <div>
                          <dt>Impact</dt>
                          <dd>{alert.impact}</dd>
                        </div>
                        <div>
                          <dt>Recommended action</dt>
                          <dd>{alert.recommendedAction}</dd>
                        </div>
                      </dl>
                      <Button onClick={() => actOnAlert(alert)}>
                        {alert.action === "retry-data"
                          ? "Retry data"
                          : alert.action === "review-diagnostics"
                            ? "Review System health"
                            : "Review operations"}
                      </Button>
                    </article>
                  ))}
                </div>
              </details>
            ) : null}

            <details className="grid-health-details">
              <summary>Grid Health inputs and scoring</summary>
              <div>
                <GridHealthSummary gridHealth={gridHealth} />
                <section
                  aria-label="Current source readings"
                  className="overview-grid overview-readings"
                >
                  {overview.map((item) => (
                    <MetricOverviewCard item={item} key={item.id} loading={overviewLoading} />
                  ))}
                </section>
                <h3>Analytical Grid Health Score</h3>
                <p>
                  Eight weighted factors contribute 100 possible points. Threshold penalties are
                  normalized across available factors; fresh demand, capacity, and frequency plus at
                  least 70% weighted coverage are required. Any missing factor prevents a NORMAL
                  label, and EEA levels 1, 2, and 3 override the label to WATCH, STRAINED, and
                  CRITICAL.
                </p>
                <p className="grid-health-current-result">
                  Current result:{" "}
                  {gridHealth.score === null
                    ? "not enough fresh inputs"
                    : `${String(gridHealth.score)} / 100`}{" "}
                  · {gridHealth.detail}
                </p>
                <ol aria-label="Grid Health Score factors">
                  {gridHealth.factors.map((factor) => (
                    <li data-factor-available={factor.available} key={factor.id}>
                      <div>
                        <strong>{factor.label}</strong>
                        <span>{formatValue(factor.weight, "points")} maximum</span>
                      </div>
                      <p>{factor.detail}</p>
                      <small>
                        {factor.penalty === null
                          ? "Unavailable"
                          : `${formatValue(factor.weight - factor.penalty, "points")} retained`}
                      </small>
                    </li>
                  ))}
                </ol>
                <p className="grid-health-thresholds">
                  Score bands: NORMAL 85–100 · WATCH 70–84 · STRAINED 50–69 · CRITICAL below 50.
                </p>
              </div>
            </details>
          </>
        ) : null}

        {selectedView === "overview" ? (
          <Suspense fallback={state.history ? <DataLifecycleMessage state="loading" /> : null}>
            <HistoricalContextPanel
              asOf={historicalContextAsOf(resolvedTime.end)}
              enabled={selectedView === "overview"}
              expanded={state.history}
              onExpandedChange={(history) => setState((current) => ({ ...current, history }))}
            />
          </Suspense>
        ) : null}

        {selectedView === "overview" ? (
          <details className="derived-insights-section" data-information-level="operational">
            <summary>Calculated grid insights and formulas</summary>
            <div>
              <p>Transparent calculations from current readings and bounded comparison windows.</p>
              <div aria-label="Derived grid metrics" className="derived-insights-grid">
                {derivedMetrics.map((metric) => {
                  const valueLabel = overviewLoading ? "…" : metric.valueLabel;
                  const detail = overviewLoading ? "Loading required source data…" : metric.detail;
                  return (
                    <article
                      aria-label={`${metric.label}: ${valueLabel}. ${detail} Formula: ${metric.formula}.`}
                      className="derived-insight-card"
                      data-derived-available={!overviewLoading && metric.available}
                      data-derived-metric={metric.id}
                      key={metric.id}
                    >
                      <span>{metric.label}</span>
                      <strong>{valueLabel}</strong>
                      <small>{detail}</small>
                      <p>
                        <span>Formula</span>
                        {metric.formula}
                      </p>
                    </article>
                  );
                })}
              </div>
            </div>
          </details>
        ) : null}

        {selectedView === "outlook" ? (
          <Suspense fallback={<DataLifecycleMessage state="loading" />}>
            <OutlookView enabled={selectedView === "outlook"} />
          </Suspense>
        ) : null}

        {selectedView === "texas-grid" ? (
          <Suspense fallback={<DataLifecycleMessage state="loading" />}>
            <TexasGridView enabled={selectedView === "texas-grid"} />
          </Suspense>
        ) : null}

        {selectedView === "external-context" ? (
          <Suspense fallback={<DataLifecycleMessage state="loading" />}>
            <ExternalContextView enabled={selectedView === "external-context"} />
          </Suspense>
        ) : null}

        {selectedView === "market" ? (
          <>
            <Suspense fallback={<DataLifecycleMessage state="loading" />}>
              <MarketGeographyPanel enabled={selectedView === "market"} />
            </Suspense>
            <Suspense fallback={<DataLifecycleMessage state="loading" />}>
              <MarketMechanicsPanel enabled={selectedView === "market"} />
            </Suspense>
            <SettlementPrices />
          </>
        ) : null}

        {selectedView === "weather" ? <WeatherConditions latest={latest} /> : null}

        {selectedView === "generation" ? (
          <Suspense fallback={<DataLifecycleMessage state="loading" />}>
            <NetLoadPanel enabled={selectedView === "generation"} />
            <RegionalGeographyPanel enabled={selectedView === "generation"} />
          </Suspense>
        ) : null}

        {activeChartGroups.map((group) => {
          const showGroupHeading = activeView.groups.length > 1;
          const collapsed = showGroupHeading && collapsedGroups.has(group);
          const groupInformation = chartGroupDefinition(group);
          return (
            <section
              className="chart-group"
              data-group={group}
              data-information-level={groupInformation.level}
              key={group}
            >
              {showGroupHeading ? (
                <button
                  aria-expanded={!collapsed}
                  aria-label={
                    chartGroupDisplayLabel(group) + " " + (collapsed ? "Expand" : "Collapse")
                  }
                  className="group-heading"
                  onClick={() =>
                    setCollapsedGroups((current) => {
                      const next = new Set(current);
                      if (next.has(group)) next.delete(group);
                      else next.add(group);
                      return next;
                    })
                  }
                >
                  <span>
                    {chartGroupDisplayLabel(group)}
                    <small>{groupInformation.description}</small>
                  </span>
                  <span>{collapsed ? "Expand" : "Collapse"}</span>
                </button>
              ) : null}
              {!collapsed ? (
                <div className="chart-grid">
                  {chartDefinitions
                    .filter(
                      (chart) =>
                        chart.group === group &&
                        !(selectedView === "overview" && chart.id === featuredChart.id),
                    )
                    .map((chart) => renderChart(chart))}
                </div>
              ) : null}
            </section>
          );
        })}

        {selectedView === "reliability" ? (
          state.events ? (
            <Suspense fallback={<DataLifecycleMessage state="loading" />}>
              <GridEventTimeline enabled time={resolvedTime} />
            </Suspense>
          ) : (
            <section aria-label="Unified grid event timeline" className="events-panel">
              <div className="view-empty-note">
                <p>Grid-event annotations are off for the shared dashboard window.</p>
                <Button aria-haspopup="dialog" onClick={() => setMobileDialog("controls")}>
                  Review controls
                </Button>
              </div>
            </section>
          )
        ) : null}

        {selectedView === "diagnostics" ? (
          <>
            <section
              aria-label="System health summary"
              className="source-health-panel diagnostics-summary"
              data-diagnostics-state={diagnostics.state}
              data-information-level="diagnostics"
            >
              <div>
                <p className="eyebrow">Collection status</p>
                <h2>System health</h2>
              </div>
              <div className="diagnostics-summary-content">
                <div aria-live="polite">
                  <strong>{sourceHeadline}</strong>
                  <p>{lifecycleSourceDetail}</p>
                </div>
              </div>
            </section>
            <section aria-label="System health details" className="diagnostics-view-details">
              <DiagnosticList lifecycleState={sourceLifecycleState} sources={sortedHealth} />
            </section>
          </>
        ) : null}
      </main>

      {state.expandedChart ? <div aria-hidden="true" className="inspect-backdrop" /> : null}

      {isMobile ? (
        <DashboardViewNavigation
          activeView={selectedView}
          mobile
          moreTriggerRef={moreTriggerRef}
          onNavigate={navigateToView}
          onOpenMore={() => setMobileDialog("more")}
        />
      ) : null}

      <MobileDialog
        description="Set the comparison, legend, and event settings used across charts."
        onClose={() => setMobileDialog(null)}
        open={mobileDialog === "controls"}
        returnFocusRef={controlsTriggerRef}
        title="Time & comparison"
      >
        <div className="sheet-controls">
          {selectedView === "overview" && isMobile ? quickRanges : null}
          <DashboardControls {...controls} />
        </div>
      </MobileDialog>

      <MobileDialog
        description="Choose a dashboard view."
        onClose={() => setMobileDialog(null)}
        open={mobileDialog === "more"}
        returnFocusRef={moreTriggerRef}
        title="More views"
      >
        <button className="personal-entry" onClick={() => setMobileDialog("personal")}>
          Layouts &amp; alerts
        </button>
        <nav aria-label="More dashboard views" className="more-view-list">
          {dashboardViewDefinitions
            .filter((view) => isMobile || moreDashboardViewIds.includes(view.id))
            .map((view) => (
              <button
                aria-current={selectedView === view.id ? "page" : undefined}
                key={view.id}
                onClick={() => navigateToView(view.id)}
                type="button"
              >
                <strong>{view.label}</strong>
                <span>{view.description}</span>
              </button>
            ))}
        </nav>
      </MobileDialog>

      <MobileDialog
        title="Layouts &amp; alerts"
        description="Manage your overview and live alerts on this device."
        onClose={() => setMobileDialog(null)}
        open={mobileDialog === "personal"}
        returnFocusRef={moreTriggerRef}
      >
        <PersonalDashboard
          saved={preferences}
          commit={(next) => {
            setPreferences(next);
            setMobileDialog(null);
            if (next.active !== preferences.active || next.layouts !== preferences.layouts)
              navigateToView("overview");
          }}
        />
      </MobileDialog>
      <MobileDialog
        description="Collection health and observation freshness are shown separately for every source."
        onClose={() => setMobileDialog(null)}
        open={mobileDialog === "sources"}
        returnFocusRef={sourcesTriggerRef}
        title="System health details"
      >
        <DiagnosticList lifecycleState={sourceLifecycleState} sources={sortedHealth} />
      </MobileDialog>

      <MobileDialog
        description="Active notices are prioritized; filterable selected-window history remains available here."
        onClose={() => setMobileDialog(null)}
        open={mobileDialog === "events"}
        returnFocusRef={eventsTriggerRef}
        title="Operations timeline"
      >
        <OperationsTimeline
          events={events}
          loading={eventsLoading}
          unavailable={eventsUnavailable}
        />
      </MobileDialog>

      <footer>
        <p>
          Source data is collected from public ERCOT dashboards. Modifier-wheel zoom uses Ctrl/⌘;
          Shift-drag pans; click pins the shared cursor; Escape clears it.
        </p>
        <a href="https://github.com/venku122/ercot-dashboard">Source code</a>
      </footer>
    </div>
  );
}
