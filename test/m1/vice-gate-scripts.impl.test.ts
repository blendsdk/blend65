import { expect, it, vi } from "vitest";
import {
  completeLiveManifest,
  requireCleanHost,
  runViceFiles,
} from "../../scripts/vice-changed-gate.mjs";

it("should fail fast on the first failed host prerequisite", () => {
  const run = vi.fn(() => 1);
  expect(requireCleanHost(run)).toBe(false);
  expect(run).toHaveBeenCalledOnce();
});

it("should build current package output before running any host tests", () => {
  const run = vi.fn(() => 0);
  expect(requireCleanHost(run)).toBe(true);
  expect(run.mock.calls[0]).toEqual(["yarn", ["build"]]);
});

it("should stop before every test and discovery step when the cached build fails", () => {
  const run = vi.fn(() => 1);
  expect(requireCleanHost(run)).toBe(false);
  expect(run.mock.calls).toEqual([["yarn", ["build"]]]);
});

it("should reject missing, extra, wrong-run and failed live-file evidence", () => {
  const file = {
    version: 2,
    closure: "d".repeat(64),
    fileKey: "e".repeat(64),
    compiler: { version: 1, complete: true, calls: [], digest: "f".repeat(64), reasons: [] },
    file: "test/one.impl.test.ts",
    run: "live",
    date: "2026-12-18T00:00:00.000Z",
    mode: "execute",
    fileOutcome: "pass",
    complete: true,
    tests: [{ id: "one", outcome: "pass" }],
    journeys: [],
  };
  const manifest = { version: 1, run: "live", mode: "execute", complete: true, files: [file] };
  expect(completeLiveManifest(manifest, [file.file], "live")).toBe(true);
  expect(completeLiveManifest({ ...manifest, files: [] }, [file.file], "live")).toBe(false);
  expect(completeLiveManifest({ ...manifest, files: [file, file] }, [file.file], "live")).toBe(
    false,
  );
  expect(completeLiveManifest(manifest, [file.file], "other")).toBe(false);
  expect(
    completeLiveManifest(
      { ...manifest, files: [{ ...file, fileOutcome: "fail" }] },
      [file.file],
      "live",
    ),
  ).toBe(false);
});

it("should require every package suite and the host tier before emulators", () => {
  const run = vi.fn(() => 0);
  expect(requireCleanHost(run)).toBe(true);
  expect(run).toHaveBeenCalledTimes(6);
  expect(run.mock.calls.at(-1)).toEqual([
    process.execPath,
    ["scripts/run-root-tests.mjs", "--host"],
  ]);
});

it("should never turn an empty selected set into a full Vitest invocation", () => {
  const run = vi.fn(() => 0);
  expect(runViceFiles([], "empty", run)).toBe(0);
  expect(run).not.toHaveBeenCalled();
});
