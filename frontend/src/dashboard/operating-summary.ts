import { freshLatestPoint, type LatestPoint } from "./derived-metrics";
import { isPublicOperationsEvent, noticeSeverity } from "./operations-timeline";
import type { EventRecord, SourceHealth } from "./types";

export type OperatingState = "clear" | "emergency" | "unavailable" | "watch";
export type CoreDataState = "current" | "limited" | "unavailable";

export type OperatingSummary = {
  coreDataDetail: string;
  coreDataLabel: string;
  coreDataState: CoreDataState;
  coreObservedAt: number | null;
  operatingDetail: string;
  operatingLabel: string;
  eeaLevel: number | null;
  operatingState: OperatingState;
  optionalProblemCount: number;
};

const materialSourceIds = new Set([
  "ercot_eea",
  "ercot_realtime",
  "operations_messages",
  "supply_demand",
]);

function isProblem(source: SourceHealth) {
  return source.state === "failed" || source.state === "stale" || !!source.missing_fields?.length;
}

function activeOperationalEvent(events: readonly EventRecord[], now: number) {
  return events
    .filter(isPublicOperationsEvent)
    .filter((event) => {
      const status = event.status?.trim().toLowerCase() ?? "";
      const severity = noticeSeverity(event);
      return (
        event.starts_at <= now &&
        (event.ends_at == null || event.ends_at > now) &&
        status === "active" &&
        ["emergency", "warning", "watch"].includes(severity)
      );
    })
    .sort((left, right) => {
      const priority = (event: EventRecord) => (noticeSeverity(event) === "emergency" ? 0 : 1);
      return priority(left) - priority(right);
    })[0];
}

export function buildOperatingSummary({
  events,
  latest,
  now,
  requestFailed,
  sources,
}: {
  events: readonly EventRecord[];
  latest: Map<string, LatestPoint>;
  now: number;
  requestFailed: boolean;
  sources: readonly SourceHealth[];
}): OperatingSummary {
  const demand = freshLatestPoint(latest.get("demand"), now);
  const capacity = freshLatestPoint(latest.get("capacity"), now);
  const frequency = freshLatestPoint(latest.get("frequency"), now);
  const eea = freshLatestPoint(latest.get("health-eea"), now);
  const activeEvent = activeOperationalEvent(events, now);
  const activeSeverity = activeEvent ? noticeSeverity(activeEvent) : "";
  const eeaLevel = eea && [0, 1, 2, 3].includes(eea.value) ? eea.value : null;

  let operatingState: OperatingState;
  let operatingLabel: string;
  let operatingDetail: string;
  if (activeSeverity === "emergency" || (eeaLevel !== null && eeaLevel >= 1)) {
    operatingState = "emergency";
    operatingLabel = eeaLevel
      ? `ERCOT Energy Emergency Alert level ${eeaLevel}`
      : "ERCOT emergency conditions active";
    operatingDetail = activeSeverity === "emergency" ? activeEvent!.title : operatingLabel;
  } else if (activeEvent) {
    operatingState = "watch";
    operatingLabel = "ERCOT grid watch active";
    operatingDetail = activeEvent.title;
  } else if (eeaLevel === 0) {
    operatingState = "clear";
    operatingLabel = "No active ERCOT emergency";
    operatingDetail = "ERCOT is reporting Emergency Energy Alert level 0.";
  } else {
    operatingState = "unavailable";
    operatingLabel = "ERCOT emergency status unavailable";
    operatingDetail = "A current ERCOT emergency-state reading is not available.";
  }

  const corePoints = [demand, capacity, frequency];
  const coreObservedAt = corePoints.every(Boolean)
    ? Math.min(...corePoints.map((point) => point?.ts ?? now))
    : null;
  const materialProblems = sources.filter(
    (source) => materialSourceIds.has(source.source_id) && isProblem(source),
  );
  const missingSource = [...materialSourceIds].some(
    (id) => !sources.some((source) => source.source_id === id),
  );
  const optionalProblemCount = sources.filter(
    (source) => !materialSourceIds.has(source.source_id) && isProblem(source),
  ).length;

  let coreDataState: CoreDataState;
  let coreDataLabel: string;
  let coreDataDetail: string;
  if (requestFailed && coreObservedAt === null) {
    coreDataState = "unavailable";
    coreDataLabel = "Core readings unavailable";
    coreDataDetail = "The latest dashboard update did not complete.";
  } else if (
    coreObservedAt === null ||
    materialProblems.length > 0 ||
    missingSource ||
    requestFailed ||
    eeaLevel === null
  ) {
    coreDataState = "limited";
    coreDataLabel = "Core readings limited";
    coreDataDetail =
      requestFailed || missingSource
        ? "Monitoring is incomplete."
        : eeaLevel === null
          ? operatingDetail
          : materialProblems.length
            ? `${String(materialProblems.length)} critical source${materialProblems.length === 1 ? " is" : "s are"} degraded.`
            : "Fresh demand, capacity, and frequency readings are required.";
  } else {
    coreDataState = "current";
    coreDataLabel = "Core readings are current";
    coreDataDetail = "Demand, available capacity, and frequency are current.";
  }

  return {
    coreDataDetail,
    coreDataLabel,
    coreDataState,
    coreObservedAt,
    eeaLevel,
    operatingDetail,
    operatingLabel,
    operatingState,
    optionalProblemCount,
  };
}
