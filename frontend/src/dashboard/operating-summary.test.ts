import { describe, expect, it } from "vitest";

import { buildOperatingSummary } from "./operating-summary";
import type { EventRecord, SourceHealth } from "./types";

const now = 1_800_000_000;

function source(sourceId: string, state: SourceHealth["state"]): SourceHealth {
  return {
    age_seconds: 60,
    collection_age_seconds: 60,
    collection_state: state === "failed" ? "failed" : "healthy",
    consecutive_failures: state === "failed" ? 3 : 0,
    data_age_seconds: 60,
    display_name: `ERCOT ${sourceId}`,
    expected_interval_seconds: 300,
    freshness_state: state === "stale" ? "stale" : "fresh",
    last_attempt_ts: now,
    last_error: null,
    last_row_count: 1,
    last_success_ts: now,
    publication_interval_seconds: 300,
    publication_mode: "polling",
    source_id: sourceId,
    source_timestamp_ts: now,
    state,
  };
}

function latest(eea = 0) {
  return new Map([
    ["demand", { ts: now - 30, value: 70_000 }],
    ["capacity", { ts: now - 30, value: 90_000 }],
    ["frequency", { ts: now - 30, value: 60 }],
    ["health-eea", { ts: now - 30, value: eea }],
  ]);
}

function event(severity: string): EventRecord {
  return {
    body: "Review current grid conditions.",
    dedupe_key: severity,
    event_type: "Operational Information",
    severity,
    starts_at: now - 60,
    status: "Active",
    title: `${severity} notice`,
  };
}

describe("operating summary", () => {
  const healthy = ["ercot_eea", "ercot_realtime", "operations_messages", "supply_demand"].map(
    (id) => source(id, "healthy"),
  );
  it("expires a frozen batch independently of the newest timestamp", () => {
    expect(
      buildOperatingSummary({
        events: [],
        latest: latest(),
        now: now + 7200,
        requestFailed: false,
        sources: healthy,
      }),
    ).toMatchObject({ operatingState: "unavailable", coreDataState: "limited" });
  });
  it("does not claim current coverage when monitoring fails or disappears", () => {
    for (const sources of [[], healthy])
      expect(
        buildOperatingSummary({
          events: [],
          latest: latest(),
          now,
          requestFailed: sources.length > 0,
          sources,
        }).coreDataState,
      ).toBe("limited");
  });
  it("ignores ended notices", () => {
    expect(
      buildOperatingSummary({
        events: [{ ...event("warning"), ends_at: now - 1 }],
        latest: latest(),
        now,
        requestFailed: false,
        sources: healthy,
      }).operatingState,
    ).toBe("clear");
  });
  it.each([
    [0, "clear", "No active ERCOT emergency"],
    [1, "emergency", "ERCOT Energy Emergency Alert level 1"],
    [2, "emergency", "ERCOT Energy Emergency Alert level 2"],
    [3, "emergency", "ERCOT Energy Emergency Alert level 3"],
  ] as const)("maps EEA level %i to %s", (eea, operatingState, operatingLabel) => {
    expect(
      buildOperatingSummary({
        events: [],
        latest: latest(eea),
        now,
        requestFailed: false,
        sources: [],
      }),
    ).toMatchObject({ operatingLabel, operatingState });
  });

  it.each(["emergency", "critical"])("prioritizes active %s notices", (severity) => {
    expect(
      buildOperatingSummary({
        events: [event("watch"), event(severity)],
        latest: latest(0),
        now,
        requestFailed: false,
        sources: [],
      }),
    ).toMatchObject({ operatingState: "emergency", operatingDetail: `${severity} notice` });
  });

  it("keeps optional source failures separate from operating state", () => {
    expect(
      buildOperatingSummary({
        events: [],
        latest: latest(0),
        now,
        requestFailed: false,
        sources: [...healthy, source("energy_storage", "failed"), source("fuel_mix", "stale")],
      }),
    ).toMatchObject({
      coreDataState: "current",
      operatingState: "clear",
      optionalProblemCount: 2,
    });
  });

  it("limits core data without inventing an emergency", () => {
    expect(
      buildOperatingSummary({
        events: [],
        latest: latest(0),
        now,
        requestFailed: false,
        sources: [source("supply_demand", "failed")],
      }),
    ).toMatchObject({ coreDataState: "limited", operatingState: "clear" });
  });

  it("reports stale emergency and missing core readings independently", () => {
    const stale = latest(0);
    stale.set("health-eea", { ts: now - 3600, value: 0 });
    stale.delete("frequency");
    expect(
      buildOperatingSummary({ events: [], latest: stale, now, requestFailed: true, sources: [] }),
    ).toMatchObject({ coreDataState: "unavailable", operatingState: "unavailable" });
  });
});
