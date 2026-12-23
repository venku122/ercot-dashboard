import { expect, it } from "vitest";
import { chartGaps, evidenceTime } from "./homepage-model";
it("distinguishes the two Central fall-back hours and reports only gaps above tolerance", () => {
  const first = Date.parse("2026-11-01T06:15:00Z") / 1000;
  expect(evidenceTime(first)).not.toBe(evidenceTime(first + 3600));
  expect(
    chartGaps(
      [
        [100, 0],
        [160, -1],
        [340, 1],
      ],
      60,
    ),
  ).toEqual([{ start: 160, end: 340 }]);
});
