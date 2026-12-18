import { AsyncLocalStorage } from "node:async_hooks";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { relative } from "node:path";
import { afterAll, beforeAll, expect } from "vitest";
import { getCurrentTest } from "@vitest/runner";
import { viceGatePhase } from "./vice-gate-mode.js";
import {
  boundedReport,
  createDeferredReporter,
  guardReport,
} from "./vice-fingerprint-persistence.js";
import { captureEnvironment } from "./vice-fingerprint-environment.mjs";
import type { PathNormalization } from "./vice-fingerprint-path.js";
import {
  FINGERPRINT_VERSION,
  fingerprintDirectory,
  loadEnvironmentSalt,
  writeRecord,
} from "./vice-fingerprint-store.mjs";

/** Marks lifecycle-owned launches so lower-level launches are not counted twice. */
export const fingerprintJourney = new AsyncLocalStorage<boolean>();

/** Reported eligibility never controls execution or assertions. */
export type JourneyEligibility = "eligible" | "ineligible" | "not-fingerprinted";
/** A journey pass requires the enclosing test to have passed too. */
export type JourneyOutcome = "pass" | "fail" | "unknown";

/** Detached report state; it contains no input bytes, paths to secrets or environment values. */
export interface JourneyRecord {
  /** Storage schema and implementation version. */
  version: number;
  /** Unique journey identity for atomic independent writes. */
  id: string;
  /** Explicit run group, or the owning Vitest parent process identity. */
  run: string;
  /** Test identity and within-test journey ordinal. */
  journey: string;
  /** Wall-clock start used only for chronological report selection. */
  startedAt: number;
  /** Emulator lifecycle wall time, excluding fingerprint preparation and persistence. */
  milliseconds: number;
  /** Conservative completeness decision, never permission to skip. */
  eligibility: JourneyEligibility;
  /** Secret-free incompleteness reason, empty only for eligible journeys. */
  reason: string;
  /** Digest of captured inputs, absent if any input is unaccounted for. */
  fingerprint: string | null;
  /** Input-component hashes for secret-free mismatch diagnosis. */
  components: Record<string, string>;
  /** Salted per-variable diagnostics, never raw environment values. */
  environment: EnvironmentDiagnostics | null;
  /** Enclosing test result, with unknown for unavailable or unowned lifecycles. */
  outcome: JourneyOutcome;
  /** Repository-relative enclosing file, independently qualified by the gate reporter. */
  file: string;
  /** Native Vitest identity, not a guessed display-name match. */
  testId: string;
  /** Preparation never creates a passing execution baseline. */
  phase: "observe" | "prepare" | "execute";
  /** Only a completed live callback can contribute to a full-pass baseline. */
  execution: "completed" | "failed" | "not-run";
  /** Freshly captured pre-launch inputs; no monitor observations participate. */
  prelaunch: string | null;
}

const root = fileURLToPath(new URL("../../", import.meta.url));
const fallbackRun = `parent-${process.ppid}`;
let warned = false;
const directReports = new WeakMap<ChildProcess, () => void>();

/** Create a bounded record without enumerating the environment. */
export function newJourneyRecord(journey: string): JourneyRecord {
  const requested = process.env.VICE_FINGERPRINT_RUN_ID;
  const task = getCurrentTest();
  const phase = viceGatePhase();
  if (task && phase !== "observe") task.meta.viceJourneys = Number(task.meta.viceJourneys ?? 0) + 1;
  const path = task?.file.filepath ?? expect.getState().testPath;
  return {
    version: FINGERPRINT_VERSION,
    id: randomUUID(),
    run: requested && /^[a-zA-Z0-9-]{1,100}$/u.test(requested) ? requested : fallbackRun,
    journey: journey.slice(0, 2048),
    startedAt: Date.now(),
    milliseconds: 0,
    eligibility: "not-fingerprinted",
    reason: "launch outside withLibraryVice",
    fingerprint: null,
    components: {},
    environment: null,
    outcome: "unknown",
    file: path ? relative(root, path).replaceAll("\\", "/") : "",
    testId: task?.id ?? "",
    phase,
    execution: "not-run",
    prelaunch: null,
  };
}

/** Warn once without exposing storage errors, input values or environment contents. */
function unavailable(): void {
  if (!warned) {
    warned = true;
    console.warn("VICE fingerprint evidence unavailable; test execution is unchanged.");
  }
}

const reports = createDeferredReporter(
  async (record) => writeRecord(await fingerprintDirectory(root), record),
  unavailable,
);
let environmentSalt: Uint8Array | undefined;
guardReport(() =>
  beforeAll(async () => {
    environmentSalt = await boundedReport(async () =>
      loadEnvironmentSalt(await fingerprintDirectory(root)),
    );
  }),
);

// Imported during test collection, this flush has its own short deadline. Dynamic
// imports outside collection still get fire-and-forget writes, never a new gate.
guardReport(() =>
  afterAll(async () => {
    try {
      await reports.flush(100);
    } catch {
      guardReport(unavailable);
    }
  }),
);

/** Queue evidence in memory; no storage promise can enter a test or finish hook. */
export function publishJourney(record: JourneyRecord): void {
  reports.publish(record);
}

/** Classify unowned launches, retaining the explicit interrupt-sensitive exclusion. */
export function directJourneyRecord(stack: string): JourneyRecord {
  const caller = stack.match(/[/\\](test[/\\][^()\n]+\.spec\.test\.ts):\d+:\d+/u)?.[1];
  const record = newJourneyRecord(caller?.replaceAll("\\", "/") ?? "direct startVice launch");
  if (record.journey === "test/rd04/word-bitmap-stride.spec.test.ts") {
    record.eligibility = "ineligible";
    record.reason = "timing/interrupt-sensitive journey";
  }
  return record;
}

/** Count a direct launch as uncovered; process exit alone cannot establish a test pass. */
export function observeDirectVice(child: ChildProcess): void {
  guardReport(() => {
    if (fingerprintJourney.getStore()) return;
    const record = directJourneyRecord(new Error().stack ?? "");
    const started = performance.now();
    let published = false;
    const finish = () => {
      if (published) return;
      record.milliseconds = performance.now() - started;
      published = true;
      publishJourney(record);
    };
    directReports.set(child, finish);
    child.once("exit", () => {
      guardReport(finish);
    });
  });
}

/** Queue the direct-launch outcome without delaying emulator teardown for storage. */
export function finishDirectVice(child: ChildProcess): void {
  guardReport(() => {
    directReports.get(child)?.();
    directReports.delete(child);
  });
}

/** Private-store diagnostics contain names and salted digests only. */
export interface EnvironmentDiagnostics {
  /** Public identifier of the private salt, not the salt itself. */
  readonly saltId: string;
  /** Variable names mapped to private-store-salted digests. */
  readonly variables: Readonly<Record<string, string>>;
  /** Proved PATH normalization only; raw salted diagnostics remain intact. */
  readonly normalized: Readonly<{ PATH?: string }>;
}

/** Captured inherited process environment, with no raw values retained. */
export interface RuntimeEnvironment {
  /** Digest of every inherited value except explicitly irrelevant bookkeeping. */
  readonly fingerprint: string | null;
  /** Empty for a complete capture; otherwise the journey must be ineligible. */
  readonly reason: string;
  /** Complete variable-level evidence for safe diagnosis and exact-name comparison. */
  readonly diagnostics: EnvironmentDiagnostics | null;
}

/**
 * Hash the whole inherited environment, including loader settings and unknown
 * variables. Only report destinations/run labels and Vitest worker labels are
 * excluded: the pinned native emulator does not consume that bookkeeping.
 * The child environment is never changed. No environment values are persisted.
 */
export function journeyEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
  salt: Uint8Array | undefined = environmentSalt,
  pathNormalization?: PathNormalization,
): RuntimeEnvironment {
  return captureEnvironment(environment, salt, pathNormalization);
}
