import { expect, it } from "vitest";
import { projectedPoints, restoreBlocks } from "./api";

it("reuses confirmed live blocks, replaces corrected rows and drops missing ranges", () => {
  const initial = restoreBlocks({
    id: "a",
    blocks: [
      {
        id: "one",
        points: [
          [5, 3],
          [6, 4],
        ],
      },
      { id: "two", points: [[7, 5]] },
    ],
  });
  const next = {
    id: "a",
    blocks: [{ id: "one" }, { id: "correction", points: [[7, -1] as [number, number]] }],
    omitted: [0],
  };
  const restored = restoreBlocks(next, initial);
  expect(restored?.get("one")).toBe(initial?.get("one"));
  expect(projectedPoints(next, restored)).toEqual([
    [6, 4],
    [7, -1],
  ]);
  expect(projectedPoints(next, restoreBlocks({ id: "a", blocks: [] }, restored))).toEqual([]);
  expect(() => restoreBlocks({ id: "a", blocks: [{ id: "two" }] }, restored)).toThrow(
    "missing_chart_block",
  );
});
