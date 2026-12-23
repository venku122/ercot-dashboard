import type { TimeRangeValue } from "../time-range";

export type Point = [number, number];

export type TimeMode = "fixed" | "live";
export type CompareMode = "custom" | "day" | "none" | "previous_period" | "week";
export type LegendMode = "compact" | "expanded";
export type StatisticPolicy = "gauge" | "power";
export type InterpretationTone = "critical" | "informational" | "normal" | "strained" | "watch";

export type TimeState = {
  end: number;
  mode: TimeMode;
  paused: boolean;
  rangeSeconds: number;
  start: number;
};

export type DashboardState = {
  compare: CompareMode;
  customCompareSeconds: number;
  events: boolean;
  eventMarkers: "alerts" | "all" | "none";
  history: boolean;
  expandedChart: string | null;
  hiddenSeries: Set<string>;
  legendMode: LegendMode;
  time: TimeRangeValue;
};

export type SeriesDefinition = {
  color: string;
  derive?: {
    from: string[];
    operation: import("./derived").DerivedOperation;
  };
  id: string;
  inputOnly?: boolean;
  label: string;
  lineStyle?: "dashed";
  metric?: string;
  rollup?: "sum";
  tags?: string[];
};

export type InterpretationBand = {
  id: string;
  label: string;
  lower?: number;
  tone: InterpretationTone;
  upper?: number;
};

type InterpretationBase = {
  bands: InterpretationBand[];
  basis: string;
  subject: string;
  subjectSeriesId: string;
};

export type ChartInterpretation =
  | (InterpretationBase & {
      mode: "absolute";
    })
  | (InterpretationBase & {
      mode: "reference-ratio";
      referenceLabel: string;
      referenceSeriesKey: string;
    });

export type ChartDefinition = {
  description: string;
  group: string;
  id: string;
  interpretation?: ChartInterpretation;
  sourceId?: string;
  sourceUrl: string;
  spikeCritical?: boolean;
  statisticPolicy: StatisticPolicy;
  title: string;
  unit: string;
  series: SeriesDefinition[];
  zeroCentered?: boolean;
};

export type SeriesMeta = {
  bucket_seconds?: number | null;
  max_points?: number | null;
  partial_current_bucket?: boolean;
  since?: number;
  until?: number | null;
  stats?: {
    average: number | null;
    count: number;
    energy_mwh: number | null;
    latest: number | null;
    maximum: number | null;
    minimum: number | null;
  };
};

export type TileLayout = {
  bucketSeconds: number;
  nativeTimes: ReadonlySet<number>;
  breaks: ReadonlySet<number>;
};

export type LoadedSeries = {
  tileLayout?: TileLayout;
  comparisonBreaks?: ReadonlySet<number>;
  blocks?: Map<string, Point[]>;
  comparisonBlocks?: Map<string, Point[]>;
  compare: Point[];
  error: string | null;
  meta: SeriesMeta;
  points: Point[];
};

export type EventRecord = {
  body?: string | null;
  dedupe_key: string;
  ends_at?: number | null;
  event_type: string;
  severity?: string | null;
  starts_at: number;
  status?: string | null;
  title: string;
};

export type SourceHealth = {
  provenance?: { retrieved_at?: number; time_basis?: string } | null;
  updated_at?: number;
  field_last_observed?: Record<string, number>;
  missing_fields?: string[];

  age_seconds: number | null;
  consecutive_failures: number;
  display_name: string;
  expected_interval_seconds: number;
  last_attempt_ts: number | null;
  last_error: string | null;
  last_row_count: number | null;
  last_success_ts: number | null;
  source_id: string;
  source_timestamp_ts: number | null;
  data_timestamp_ts?: number | null;
  collection_age_seconds: number | null;
  source_age_seconds?: number | null;
  collection_state: "delayed" | "failed" | "healthy";
  data_age_seconds: number | null;
  freshness_state: "delayed" | "event_driven" | "fresh" | "stale" | "unknown";
  publication_interval_seconds: number | null;
  publication_mode: "event" | "polling";
  state: "delayed" | "failed" | "healthy" | "stale";
};
