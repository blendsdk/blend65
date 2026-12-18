import { expect, it } from "vitest";
import {
  selectViceFiles as selectFiles,
  qualifyFileRun,
  updateFileState,
} from "./vice-gate-selection.mjs";
import { COMPILER_NORMALIZATION_POLICY } from "./vice-compiler-normalization.mjs";

/** Existing rule tests use an explicit reviewed control, not permissive default membership. */
function selectViceFiles(files: string[], prepared: object[], states: Map<string, unknown>) {
  return selectFiles(
    files,
    prepared,
    states,
    new Map([["test/example.spec.test.ts", { reviewedClosure: "d".repeat(64) }]]),
  );
}

/** Complete synthetic evidence, independent of any emulator or stored user state. */
function run(mode = "execute") {
  return {
    version: 2,
    closure: "d".repeat(64),
    fileKey: "e".repeat(64),
    compiler: { version: 1, complete: true, calls: [], digest: "f".repeat(64), reasons: [] },
    file: "test/example.spec.test.ts",
    run: "first",
    date: "2026-12-18T00:00:00.000Z",
    mode,
    fileOutcome: mode === "execute" ? "pass" : "prepared",
    complete: true,
    tests: [{ id: "test1", outcome: mode === "execute" ? "pass" : "prepared" }],
    journeys: [
      {
        id: "journey1",
        testId: "test1",
        prelaunch: "a".repeat(64),
        runtime: "b".repeat(64),
        eligibility: "eligible",
        reason: "",
        execution: mode === "execute" ? "completed" : "not-run",
      },
    ],
  };
}

it("should skip only a complete identical preparation with full-pass provenance", () => {
  const baseline = run();
  const result = selectViceFiles(
    [baseline.file],
    [run("prepare")],
    new Map([[baseline.file, updateFileState(null, baseline)]]),
  );
  expect(result.selected).toEqual([]);
  expect(result.skipped).toEqual([
    { file: baseline.file, run: "first", date: "2026-12-18T00:00:00.000Z" },
  ]);
});

it.each(["approved", "missing policy", "missing digest", "stale review"] as const)(
  "should use normalization only with complete approved evidence: %s",
  (condition) => {
    const baseline = {
      ...run(),
      normalizationPolicy: COMPILER_NORMALIZATION_POLICY,
      compiler: { ...run().compiler, normalizedDigest: "a".repeat(64) },
    };
    const prepared = {
      ...baseline,
      ...run("prepare"),
      compiler: {
        ...baseline.compiler,
        normalizedDigest: condition === "missing digest" ? null : "a".repeat(64),
      },
      normalizationPolicy: condition === "missing policy" ? null : COMPILER_NORMALIZATION_POLICY,
    };
    const result = selectFiles(
      [baseline.file],
      [prepared],
      new Map([[baseline.file, updateFileState(null, baseline)]]),
      new Map([
        [
          baseline.file,
          {
            reviewedClosure: condition === "stale review" ? "b".repeat(64) : baseline.closure,
            normalization: COMPILER_NORMALIZATION_POLICY,
          },
        ],
      ]),
    );
    expect(result.skipped).toHaveLength(condition === "approved" ? 1 : 0);
    expect(result.selected).toHaveLength(condition === "approved" ? 0 : 1);
  },
);

it.each([
  "no baseline",
  "changed key",
  "missing",
  "new",
  "ineligible",
  "unfingerprinted",
  "unknown",
  "incomplete",
  "failed previous",
  "changed helper",
  "changed compiler results",
  "capture missing",
  "review changed",
] as const)("should select when evidence is %s", (condition) => {
  const baseline = run();
  const prepared = run("prepare");
  let state = updateFileState(null, baseline);
  if (condition === "changed key" || condition === "changed helper")
    prepared.journeys[0]!.prelaunch = "c".repeat(64);
  if (condition === "missing") prepared.journeys = [];
  if (condition === "new") prepared.journeys.push({ ...prepared.journeys[0]!, id: "new" });
  if (condition === "ineligible") prepared.journeys[0]!.eligibility = "ineligible";
  if (condition === "unfingerprinted") prepared.journeys[0]!.eligibility = "not-fingerprinted";
  if (condition === "unknown") prepared.journeys[0]!.prelaunch = "";
  if (condition === "incomplete") prepared.complete = false;
  if (condition === "changed compiler results") prepared.fileKey = "a".repeat(64);
  if (condition === "capture missing") prepared.compiler.complete = false;
  if (condition === "review changed") prepared.closure = "b".repeat(64);
  if (condition === "failed previous")
    state = updateFileState(state, { ...baseline, run: "failed", fileOutcome: "fail" });
  const result = selectViceFiles(
    [baseline.file],
    [prepared],
    condition === "no baseline" ? new Map() : new Map([[baseline.file, state]]),
  );
  expect(result.selected.map((entry) => entry.file)).toEqual([baseline.file]);
  expect(result.skipped).toEqual([]);
  expect(result.selected[0]?.reasons.length).toBeGreaterThan(0);
});

it("should never qualify preparation, failed tests, failed files or incomplete runtime evidence", () => {
  expect(qualifyFileRun(run())).toBe(true);
  expect(qualifyFileRun(run("prepare"))).toBe(false);
  expect(qualifyFileRun({ ...run(), fileOutcome: "fail" })).toBe(false);
  expect(qualifyFileRun({ ...run(), tests: [{ id: "test1", outcome: "fail" }] })).toBe(false);
  expect(
    qualifyFileRun({ ...run(), journeys: [{ ...run().journeys[0], execution: "not-run" }] }),
  ).toBe(false);
});

it("should refuse reuse after observed runtime variance at identical pre-launch inputs", () => {
  const first = run();
  const second = {
    ...run(),
    run: "second",
    journeys: [{ ...first.journeys[0], runtime: "c".repeat(64) }],
  };
  const state = updateFileState(updateFileState(null, first), second);
  expect(
    selectViceFiles(
      [first.file],
      [run("prepare")],
      new Map([[first.file, state]]),
    ).selected[0]?.reasons.join(" "),
  ).toContain("runtime");
});

it("should remember runtime variance across an intervening different input", () => {
  const first = run();
  const different = {
    ...run(),
    run: "different",
    journeys: [{ ...first.journeys[0]!, prelaunch: "d".repeat(64) }],
  };
  const later = {
    ...run(),
    run: "later",
    journeys: [{ ...first.journeys[0]!, runtime: "c".repeat(64) }],
  };
  const state = updateFileState(updateFileState(updateFileState(null, first), different), later);
  expect(
    selectViceFiles(
      [first.file],
      [run("prepare")],
      new Map([[first.file, state]]),
    ).selected[0]?.reasons.join(" "),
  ).toContain("runtime");
});

it.each(["failed test", "failed file", "failed journey"] as const)(
  "should retain unexplained runtime variance from a %s between identical passes",
  (failure) => {
    const first = run();
    const failed = {
      ...run(),
      run: "failed",
      fileOutcome: "fail",
      tests: [{ id: "test1", outcome: failure === "failed test" ? "fail" : "pass" }],
      journeys: [
        {
          ...first.journeys[0]!,
          runtime: "c".repeat(64),
          execution: failure === "failed journey" ? "failed" : "completed",
        },
      ],
    };
    const later = { ...run(), run: "later" };
    const state = updateFileState(updateFileState(updateFileState(null, first), failed), later);
    const result = selectViceFiles([first.file], [run("prepare")], new Map([[first.file, state]]));
    expect(result.skipped).toEqual([]);
    expect(result.selected[0]?.reasons.join(" ")).toContain("runtime variance");
  },
);

it.each([null, {}, { tests: [null] }, { journeys: [null] }])(
  "should select rather than throw on malformed evidence %j",
  (broken) => {
    const baseline = run();
    expect(() =>
      selectViceFiles(
        [baseline.file],
        [{ ...run("prepare"), ...broken }],
        new Map([[baseline.file, updateFileState(null, baseline)]]),
      ),
    ).not.toThrow();
  },
);
