import { expect, it } from "vitest";
import { validateReuseAllowlist } from "./vice-reuse-allowlist.mjs";
import { selectViceFiles, updateFileState } from "./vice-gate-selection.mjs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { journeyDependencies } from "./vice-fingerprint-dependencies.js";
import { fingerprint } from "./vice-fingerprint-store.mjs";
import { filesForTier } from "../test-tiers.js";

const file = "test/shared-matcher.impl.test.ts";
const run = {
  version: 2,
  file,
  run: "pass",
  date: "2026-12-18T00:00:00.000Z",
  mode: "execute",
  fileOutcome: "pass",
  complete: true,
  closure: "d".repeat(64),
  fileKey: "e".repeat(64),
  compiler: { version: 1, complete: true, calls: [], digest: "f".repeat(64), reasons: [] },
  tests: [{ id: "one", outcome: "pass" }],
  journeys: [
    {
      id: "one",
      testId: "one",
      prelaunch: "a".repeat(64),
      runtime: "b".repeat(64),
      eligibility: "eligible",
      reason: "",
      execution: "completed",
    },
  ],
};

it("should always select an unlisted custom-matcher file even when saved keys are identical", () => {
  // The matcher can export emulator bytes to a later journey. No syntactic
  // acceptance result can substitute for an explicit independence review.
  const prepared = {
    ...run,
    mode: "prepare",
    fileOutcome: "prepared",
    tests: [{ id: "one", outcome: "prepared" }],
    journeys: [{ ...run.journeys[0]!, execution: "not-run" }],
  };
  expect(
    selectViceFiles(
      [file],
      [prepared],
      new Map([[file, updateFileState(null, run)]]),
    ).selected[0]?.reasons.join(" "),
  ).toContain("allowlist");
});

it("should validate bounded unique reviewed entries and reject malformed allowlists", () => {
  const entry = {
    file,
    reason: "One independent journey; no shared state or custom predicates.",
    reviewedClosure: "d".repeat(64),
  };
  expect(validateReuseAllowlist({ version: 1, files: [entry] })).toBe(true);
  for (const bad of [
    null,
    {},
    { version: 2, files: [] },
    { version: 1, files: [entry, entry] },
    { version: 1, files: [{ ...entry, file: "../escape" }] },
    { version: 1, files: [{ ...entry, reason: "" }] },
    { version: 1, files: [{ ...entry, reviewedClosure: "unknown" }] },
    { version: 1, files: [{ ...entry, normalization: "ignore-all-paths" }] },
  ])
    expect(validateReuseAllowlist(bad)).toBe(false);
});

it("should pin each reviewed seed to an existing VICE file and its exact helper closure", async () => {
  const root = process.cwd();
  const list = JSON.parse(await readFile(join(root, "test/m1/vice-reuse-allowlist.json"), "utf8"));
  expect(validateReuseAllowlist(list)).toBe(true);
  expect(list.files.length).toBeGreaterThan(0);
  const inventory = filesForTier("vice");
  for (const entry of list.files) {
    expect(inventory).toContain(entry.file);
    const graph = journeyDependencies(root, join(root, entry.file), true);
    expect(graph.reasons).toEqual([]);
    expect(fingerprint(graph.inputs)).toBe(entry.reviewedClosure);
  }
});
