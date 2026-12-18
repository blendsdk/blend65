import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, onTestFinished } from "vitest";
import type { ViceMonitor } from "./vice-monitor.js";
import { viceRuntimeIdentity } from "./vice-runtime.js";
import type { StartedVice, ViceLaunchOptions } from "./vice-runtime.js";
import type { LibraryArtifacts } from "../rd05/source-library-fixture.js";
import { profileGenerationCapture } from "../rd05/profile-fixture.js";
import type { ProfileGenerationCapture } from "../rd05/profile-fixture.js";
import { fingerprintInput, journeyDependencies } from "./vice-fingerprint-dependencies.js";
import {
  fingerprintJourney,
  journeyEnvironment,
  newJourneyRecord,
  publishJourney,
} from "./vice-fingerprint-session.js";
import { fingerprint, readFingerprintInput } from "./vice-fingerprint-store.mjs";
import { monitorFingerprint, observeMonitor } from "./vice-fingerprint-monitor.js";
import {
  applyGenerationObservation,
  journeyArtifactInputs,
  journeyComponents,
  journeyRuntimeInputs,
} from "./vice-fingerprint-inputs.js";
import { boundedReport, guardReport } from "./vice-fingerprint-persistence.js";
import { normalizeCapturedPath } from "./vice-fingerprint-path.js";
import { isVicePreparation, runJourneyInspection } from "./vice-gate-mode.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const ordinals = new Map<string, number>();

/**
 * Collect inputs before and during a lifecycle-owned journey. Incomplete inputs
 * make only the report ineligible; failures in reporting cannot affect the test.
 * @example await reportLibraryJourney(prgPath, artifacts, profile, joysticks, run)
 */
export async function reportLibraryJourney(
  primaryPath: string,
  artifacts: LibraryArtifacts,
  profile: ViceLaunchOptions["profileId"],
  joysticks: readonly [boolean, boolean],
  run: (observe: (runtime: StartedVice) => ViceMonitor) => Promise<void>,
): Promise<void> {
  const state = expect.getState();
  const file = state.testPath;
  const name = state.currentTestName ?? "unknown test";
  const key = `${file}:${name}`;
  const ordinal = (ordinals.get(key) ?? 0) + 1;
  ordinals.set(key, ordinal);
  const record = newJourneyRecord(
    `${file ? relative(root, file) : "unknown file"}:${name}:${ordinal}`,
  );
  const reasons = new Set<string>();
  const transcript = monitorFingerprint();
  let inputs: Record<string, unknown> | undefined;
  let runtimeInputs: unknown;
  let environmentFingerprint: string | null = null;
  let completed = false;
  let generationCapture: ProfileGenerationCapture | undefined;
  try {
    generationCapture = profileGenerationCapture(artifacts.build);
    if (!file) reasons.add("unknown test file");
    const dependencies = file
      ? journeyDependencies(root, file, record.phase !== "observe")
      : { inputs: [], reasons: [] };
    for (const reason of dependencies.reasons) reasons.add(reason);
    if (
      file &&
      relative(root, file).replaceAll("\\", "/") === "test/rd04/word-bitmap-stride.spec.test.ts"
    )
      reasons.add("timing/interrupt-sensitive journey");
    // The loader consumes the on-disk PRG, which may have changed since evidence
    // was detached. Read it independently rather than assuming it still matches.
    const bytes = await boundedReport(() => readFingerprintInput(primaryPath, 16 * 1024 * 1024));
    if (!bytes) throw new Error("Artifact capture unavailable");
    const loadedProgram = fingerprintInput("autoload:primary", bytes);
    inputs = {
      journey: record.journey,
      loadedProgram,
      dependencies: dependencies.inputs,
      ...journeyArtifactInputs(artifacts),
      profile,
      joysticks,
      maximumCycles: 100_000_000,
      stopTimeout: 20_000,
      node: process.version,
    };
  } catch {
    reasons.add("input capture unavailable");
  }
  // Test-finish reporting catches soft assertions and assertions after the callback.
  // A journey returning normally is not by itself proof that its test passed.
  try {
    onTestFinished((result) =>
      guardReport(() => {
        applyGenerationObservation(record, generationCapture);
        record.outcome = isVicePreparation()
          ? "unknown"
          : result.state === "fail"
            ? "fail"
            : result.state === "pass" && completed
              ? "pass"
              : "unknown";
        publishJourney(record);
      }),
    );
  } catch {
    reasons.add("enclosing test outcome unavailable");
  }
  const started = performance.now();
  try {
    if (isVicePreparation()) {
      // Discovery has no emulator startup to hide the executable/ROM hashing
      // latency behind. Give this bounded preparation step its own I/O budget.
      const identity = await boundedReport(() => viceRuntimeIdentity(), 1000);
      const path = await boundedReport(() => normalizeCapturedPath(process.env.PATH));
      const environment = journeyEnvironment(process.env, undefined, path);
      if (!identity) reasons.add("runtime identity unavailable");
      if (!environment.fingerprint || environment.reason)
        reasons.add("runtime environment not closed");
      if (identity && environment.fingerprint && !environment.reason) {
        runtimeInputs = journeyRuntimeInputs(identity, profile, joysticks);
        record.environment = environment.diagnostics;
        environmentFingerprint = environment.fingerprint;
      }
      return;
    }
    await fingerprintJourney.run(true, () =>
      runJourneyInspection(() =>
        run((runtime) => {
          try {
            if (!runtime.environment?.fingerprint || runtime.environment.reason)
              reasons.add("runtime environment not closed");
            runtimeInputs = {
              ...journeyRuntimeInputs(runtime.identity, profile, joysticks),
            };
            record.environment = runtime.environment?.diagnostics ?? null;
            environmentFingerprint = runtime.environment?.fingerprint ?? null;
          } catch {
            reasons.add("runtime identity capture unavailable");
          }
          return observeMonitor(runtime.monitor, (method, args) => {
            try {
              transcript.record(method, args);
            } catch {
              reasons.add("uncaptured monitor input");
            }
          });
        }),
      ),
    );
    completed = true;
  } finally {
    record.execution =
      completed && runtimeInputs ? "completed" : isVicePreparation() ? "not-run" : "failed";
    record.milliseconds = performance.now() - started;
    try {
      if (!runtimeInputs) reasons.add("runtime unavailable");
      if (generationCapture?.observed()) reasons.add("publication generation identity is observed");
      record.eligibility = reasons.size ? "ineligible" : "eligible";
      record.reason = [...reasons].sort().join("; ").slice(0, 2048);
      const monitor = transcript.finish();
      const prelaunch = inputs && runtimeInputs ? journeyComponents(inputs, runtimeInputs, "") : {};
      delete prelaunch.monitorInputs;
      if (environmentFingerprint) prelaunch.environment = environmentFingerprint;
      record.prelaunch = reasons.size ? null : fingerprint(prelaunch);
      record.components = {
        ...prelaunch,
        monitorInputs: fingerprint(monitor.all),
        ...monitor.methods,
      };
      record.fingerprint = reasons.size ? null : fingerprint(record.components);
      applyGenerationObservation(record, generationCapture);
    } catch {
      record.eligibility = "ineligible";
      record.reason = "fingerprint unavailable";
      record.fingerprint = null;
    }
    // Unknown evidence survives interruption before the test-finish hook.
    guardReport(() => publishJourney(record));
  }
}
