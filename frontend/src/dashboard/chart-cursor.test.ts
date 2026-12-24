import { afterEach, describe, it, expect, vi } from "vitest";
import { ChartCoordinator } from "./chart-coordinator";
import { plotTimestamp, stepObservation } from "./chart-cursor";
import { precedingObservation } from "./homepage-model";
import type { Point, LoadedSeries } from "./types";

describe("chart cursor", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("moves between finite observations across mixed cadences without duplicating timestamps", () => {
    const readings: Point[][] = [
      [
        [1, 9],
        [5, 2],
        [6, NaN],
        [13, 4],
        [31, 5],
      ],
      [],
      [
        [5, 6],
        [7, 5],
        [21, 0],
      ],
    ];
    expect(stepObservation(readings, 4, 30, null, "Home")).toBe(5);
    expect(stepObservation(readings, 4, 30, 5, "ArrowRight")).toBe(7);
    expect(stepObservation(readings, 4, 30, 7, "ArrowLeft")).toBe(5);
    expect(stepObservation(readings, 4, 30, 7, "End")).toBe(21);
    expect(stepObservation(readings, 4, 30, 5, "ArrowLeft")).toBeNull();
    expect(stepObservation(readings, 4, 30, 21, "ArrowRight")).toBeNull();
    expect(stepObservation([], 4, 30, null, "ArrowLeft")).toBeNull();
  });
  it("respects separate current and comparison breaks without reading future samples", () => {
    const loaded: LoadedSeries = {
      points: [
        [100, 2],
        [150, 8],
      ],
      compare: [
        [110, 3],
        [160, 7],
      ],
      meta: {},
      error: null,
      tileLayout: { bucketSeconds: 1, breaks: new Set([150]), nativeTimes: new Set([100, 150]) },
      comparisonBreaks: new Set([160]),
    };
    expect(precedingObservation(loaded, 100, 60, 1)?.value).toBe(2);
    expect(precedingObservation(loaded, 105, 60, 1)).toBeNull();
    expect(precedingObservation(loaded, 105, 60, 1, true)).toBeNull();
    expect(precedingObservation(loaded, 110, 60, 1, true)?.value).toBe(3);
    expect(precedingObservation(loaded, 151, 60, 1)?.value).toBe(8);
    expect(precedingObservation(loaded, 151, 60, 1, true)).toBeNull();
    expect(precedingObservation(loaded, 221, 60, 1, true)).toBeNull();
  });
  it("ignores canvas gutters and invalid coordinates", () => {
    const getValueForPixel = vi.fn((x: number) => (x === 25 ? NaN : x * 1000));
    const locate = (x: number, y: number) =>
      plotTimestamp(
        { clientX: x + 50, clientY: y + 100 },
        { left: 50, top: 100 },
        {
          chartArea: { left: 20, right: 110, top: 15, bottom: 70 },
          scales: { x: { getValueForPixel } },
        },
      );
    expect(locate(0, 50)).toBeNull();
    expect(locate(30, 71)).toBeNull();
    expect(getValueForPixel).not.toHaveBeenCalled();
    expect(locate(25, 40)).toBeNull();
    expect(locate(20, 15)).toBe(20);
  });
  it("keyboard pinning supersedes queued hover and stays pinned while stepping", () => {
    vi.stubGlobal("requestAnimationFrame", () => 7);
    const cancel = vi.fn();
    vi.stubGlobal("cancelAnimationFrame", cancel);
    const c = new ChartCoordinator();
    c.publish(10, "demand");
    c.step(13, "frequency");
    expect(cancel).toHaveBeenCalledWith(7);
    c.togglePin(13, "frequency", true);
    c.step(15, "frequency");
    c.publish(20, "demand");
    expect(c.snapshot()).toEqual({ timestamp: 15, pinned: true });
    c.clearPin();
    expect(c.snapshot()).toEqual({ timestamp: null, pinned: false });
  });
});
