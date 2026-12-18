import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  comparisonFingerprint,
  fingerprint,
  loadEnvironmentSalt,
  readRecords,
  summarize,
  validRecord,
  writeRecord,
} from "./vice-fingerprint-store.mjs";
import { captureEnvironment as rawCapture } from "./vice-fingerprint-environment.mjs";
import {
  environmentDifferences,
  environmentIdentity,
} from "./vice-fingerprint-environment-policy.mjs";
import { newJourneyRecord } from "./vice-fingerprint-session.js";
import { explainNonReusable } from "./vice-fingerprint-comparison.mjs";
import { fingerprintFixture } from "./vice-fingerprint-test-fixture.js";

/** Require complete synthetic diagnostics without ever printing their input values. */
function captureEnvironment(environment: NodeJS.ProcessEnv, salt: Uint8Array) {
  const result = rawCapture(environment, salt);
  if (!result.diagnostics) throw new Error("Expected complete diagnostics");
  return { ...result, diagnostics: result.diagnostics };
}

it("should keep one private salt per store, including concurrent first publication", async () => {
  const first = await fingerprintFixture();
  const second = await fingerprintFixture();
  const [a, b] = await Promise.all([loadEnvironmentSalt(first), loadEnvironmentSalt(first)]);
  const c = await loadEnvironmentSalt(second);
  expect(fingerprint(a) === fingerprint(b)).toBe(true);
  expect(fingerprint(a) === fingerprint(c)).toBe(false);
  expect((await lstat(join(first, "environment-salt"))).mode & 0o077).toBe(0);
});

it("should persist only variable names and store-salted digests, never values", async () => {
  const value = "synthetic-private-environment-input";
  const salt = Buffer.alloc(32, 7);
  const capture = captureEnvironment({ PRIVATE_INPUT: value, EMPTY_INPUT: "" }, salt);
  const otherStore = captureEnvironment({ PRIVATE_INPUT: value }, Buffer.alloc(32, 8));
  const record = { ...newJourneyRecord("privacy"), environment: capture.diagnostics };
  const directory = await fingerprintFixture();
  await writeRecord(directory, record);
  const restored = await readRecords(directory);
  expect(restored.length).toBe(1);
  const serialized = JSON.stringify(restored[0]);
  expect(serialized.includes(value)).toBe(false);
  expect(serialized.includes(salt.toString("hex"))).toBe(false);
  expect(Object.keys(capture.diagnostics.variables).sort()).toEqual([
    "EMPTY_INPUT",
    "PRIVATE_INPUT",
  ]);
  expect(
    capture.diagnostics.variables.PRIVATE_INPUT === otherStore.diagnostics.variables.PRIVATE_INPUT,
  ).toBe(false);
  expect(
    validRecord({
      ...record,
      environment: {
        saltId: capture.diagnostics.saltId,
        normalized: {},
        variables: { PRIVATE_INPUT: value },
      },
    }),
  ).toBe(false);
});

it("should explain added, removed and changed variables using names and kinds only", () => {
  const salt = Buffer.alloc(32, 1);
  const a = captureEnvironment({ CHANGED: "one", REMOVED: "old" }, salt).diagnostics;
  const b = captureEnvironment({ CHANGED: "two", ADDED: "new" }, salt).diagnostics;
  expect(environmentDifferences(a, b)).toEqual([
    { name: "ADDED", kind: "added" },
    { name: "CHANGED", kind: "changed" },
    { name: "REMOVED", kind: "removed" },
  ]);
});

it("should apply documented exact-name exclusions to saved diagnostics without rewriting records", () => {
  const salt = Buffer.alloc(32, 2);
  const prepare = (run: string, start: number) => {
    const diagnostics = captureEnvironment({ VICE_FINGERPRINT_RUN_ID: run }, salt).diagnostics;
    const components = {
      other: fingerprint("same input"),
      environment: fingerprint({ saltId: diagnostics.saltId, variables: diagnostics.variables }),
    };
    return {
      ...newJourneyRecord("same journey"),
      run,
      startedAt: start,
      environment: diagnostics,
      eligibility: "eligible",
      reason: "",
      outcome: "pass",
      components,
      fingerprint: fingerprint(components),
    };
  };
  const a = prepare("first", 1);
  const b = prepare("second", 2);
  const original = b.fingerprint;
  expect(a.fingerprint === b.fingerprint).toBe(false);
  expect(comparisonFingerprint(a) === comparisonFingerprint(b)).toBe(true);
  expect(summarize([a, b]).identical).toBe(1);
  expect(b.fingerprint === original).toBe(true);
});

it("should never exclude unknown variables or names merely resembling bookkeeping", () => {
  const salt = Buffer.alloc(32, 3);
  for (const name of ["PATH", "LD_LIBRARY_PATH", "VITEST_WORKER_ID_EXTRA"]) {
    const a = captureEnvironment({ [name]: "one" }, salt).diagnostics;
    const b = captureEnvironment({ [name]: "two" }, salt).diagnostics;
    expect(fingerprint(environmentIdentity(a)) === fingerprint(environmentIdentity(b))).toBe(false);
  }
});

it("should retain PATH changes and explain why saved journeys do not match", () => {
  const salt = Buffer.alloc(32, 4);
  const prepare = (run: string, start: number) => {
    const diagnostics = captureEnvironment({ PATH: run }, salt).diagnostics;
    const components = {
      other: fingerprint("unchanged"),
      environment: fingerprint(environmentIdentity(diagnostics)),
    };
    return {
      ...newJourneyRecord("same journey"),
      run,
      startedAt: start,
      environment: diagnostics,
      eligibility: "eligible",
      reason: "",
      outcome: "pass",
      components,
      fingerprint: fingerprint(components),
    };
  };
  const a = prepare("first", 1);
  const b = prepare("second", 2);
  expect(summarize([a, b]).identical).toBe(0);
  expect(explainNonReusable([a, b])).toEqual([
    {
      journey: "same journey",
      reason: "different inherited environment (PATH: changed)",
    },
  ]);
});
