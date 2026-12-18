import { expect, it } from "vitest";
import { reuseCoverage } from "../../scripts/vice-reuse-coverage.mjs";

it("should use only each file's latest live run and expose incomplete timing coverage", () => {
  const records = [
    { file: "a", run: "old", startedAt: 1, milliseconds: 100, phase: "execute" },
    { file: "a", run: "new", startedAt: 2, milliseconds: 7, phase: "execute" },
    { file: "a", run: "new", startedAt: 3, milliseconds: 3, phase: "execute" },
    { file: "a", run: "prep", startedAt: 4, milliseconds: 1000, phase: "prepare" },
    { file: "b", run: "pass", startedAt: 2, milliseconds: 30, phase: "execute" },
  ];
  const summary = reuseCoverage(records, new Map([["a", {}]]), ["a", "b", "c"]);
  expect(summary.listedMilliseconds).toBe(10);
  expect(summary.lastRecordedMilliseconds).toBe(40);
  expect(summary.shareOfRecordedTime).toBe(0.25);
  expect(summary.timingCoverageComplete).toBe(false);
  expect(summary.fullTierTimeShare).toBeNull();
});
