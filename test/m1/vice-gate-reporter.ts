import { relative } from "node:path";
import type { Reporter } from "vitest/reporters";
import type { File, Task } from "@vitest/runner";
import { getTests } from "@vitest/runner/utils";
import { fingerprint, fingerprintDirectory, readRecords } from "./vice-fingerprint-store.mjs";
import { gateStateName, readFileState, writeGateJson } from "./vice-gate-store.mjs";
import { qualifyFileRun, updateFileState } from "./vice-gate-selection.mjs";
import { readReuseAllowlist } from "./vice-reuse-allowlist.mjs";
import { COMPILER_NORMALIZATION_POLICY } from "./vice-compiler-normalization.mjs";

/** Qualify file/test outcomes from Vitest itself, never from a returned inspection callback alone. */
export default class ViceGateReporter implements Reporter {
  /** Invalidate an interrupted live attempt before any test body can execute. */
  async onCollected(files: File[] = []): Promise<void> {
    if (process.env.VICE_PREPARE_ONLY === "1") return;
    try {
      const run = process.env.VICE_FINGERPRINT_RUN_ID;
      if (!run || !/^[a-zA-Z0-9-]{1,100}$/u.test(run)) return;
      const directory = await fingerprintDirectory(process.cwd());
      for (const file of files) {
        const path = relative(process.cwd(), file.filepath).replaceAll("\\", "/");
        const pending = {
          version: 2,
          closure: null,
          fileKey: null,
          compiler: {
            version: 1,
            complete: false,
            calls: [],
            digest: null,
            reasons: ["compiler capture has not finished"],
          },
          file: path,
          run,
          date: new Date().toISOString(),
          mode: "execute",
          fileOutcome: "unknown",
          complete: false,
          tests: getTests(file).map((test) => ({ id: test.id, outcome: "unknown" })),
          journeys: [],
        };
        await writeGateJson(
          directory,
          gateStateName(path),
          updateFileState(await readFileState(directory, path), pending),
        );
      }
    } catch {
      console.error("Gate attempt could not be recorded; final evidence remains required.");
    }
  }

  /** Emit only explicit preparation status, or final fully qualified live status. */
  async onFinished(files: File[] = [], errors: unknown[] = []): Promise<void> {
    try {
      const run = process.env.VICE_FINGERPRINT_RUN_ID;
      if (!run || !/^[a-zA-Z0-9-]{1,100}$/u.test(run)) throw new Error("Missing gate run");
      const mode = process.env.VICE_PREPARE_ONLY === "1" ? "prepare" : "execute";
      const directory = await fingerprintDirectory(process.cwd());
      const records = (await readRecords(directory)).filter(
        (record) => record.run === run && record.phase === mode,
      );
      const unknownFile = records.some((record) => !record.file);
      const results = [];
      const reviews = await readReuseAllowlist(process.cwd());
      for (const file of files) {
        const path = relative(process.cwd(), file.filepath).replaceAll("\\", "/");
        const tests = getTests(file);
        const own = records.filter((record) => record.file === path);
        const outcome = (test: Task) =>
          mode === "prepare" && test.meta.vicePrepared === true && test.result?.state === "skip"
            ? "prepared"
            : test.result?.state === "pass"
              ? "pass"
              : test.result?.state === "fail"
                ? "fail"
                : "unknown";
        const complete =
          !errors.length &&
          !unknownFile &&
          tests.every(
            (test) =>
              Number(test.meta.viceJourneys ?? 0) ===
              own.filter((record) => record.testId === test.id).length,
          ) &&
          own.every((record) => tests.some((test) => test.id === record.testId));
        const result = {
          version: 2,
          file: path,
          run,
          date: new Date().toISOString(),
          mode,
          fileOutcome:
            file.result?.state === "fail" || errors.length
              ? "fail"
              : mode === "prepare"
                ? "prepared"
                : file.result?.state === "pass"
                  ? "pass"
                  : "unknown",
          complete,
          compiler: file.meta.viceCompiler ?? {
            version: 1,
            complete: false,
            calls: [],
            digest: null,
            reasons: ["runtime compiler capture unavailable"],
          },
          closure:
            own.length &&
            own.every(
              (record) => record.components.dependencies === own[0]?.components.dependencies,
            )
              ? (own[0]?.components.dependencies ?? null)
              : null,
          fileKey: null,
          tests: tests.map((test) => ({ id: test.id, outcome: outcome(test) })),
          journeys: own.map((record) => ({
            id: record.journey,
            testId: record.testId,
            prelaunch: record.prelaunch,
            runtime: record.phase === "execute" ? (record.components.monitorInputs ?? null) : null,
            eligibility: record.eligibility,
            reason: record.reason,
            execution: record.execution,
          })),
        };
        const review = reviews.get(path);
        const normalizationPolicy =
          review?.reviewedClosure === result.closure &&
          review.normalization === COMPILER_NORMALIZATION_POLICY
            ? COMPILER_NORMALIZATION_POLICY
            : null;
        const compilerKey = normalizationPolicy
          ? result.compiler.normalizedDigest
          : result.compiler.digest;
        const key =
          result.compiler.complete &&
          compilerKey &&
          result.closure &&
          result.journeys.every((journey) => journey.prelaunch !== null)
            ? fingerprint({
                compiler: compilerKey,
                normalizationPolicy,
                closure: result.closure,
                journeys: result.journeys
                  .map(({ id, prelaunch }) => ({ id, prelaunch }))
                  .sort((a, b) => a.id.localeCompare(b.id)),
              })
            : null;
        const evidence = { ...result, fileKey: key, normalizationPolicy };
        results.push(evidence);
        if (mode === "execute") {
          const state = updateFileState(await readFileState(directory, path), evidence);
          await writeGateJson(directory, gateStateName(path), state);
        }
        console.log(
          `${
            mode === "prepare"
              ? "PREPARED — NOT VERIFIED"
              : qualifyFileRun(evidence)
                ? "FULL PASS RECORDED"
                : "LIVE — NOT REUSABLE"
          }: ${path}`,
        );
      }
      await writeGateJson(directory, `gate-run-${run}.json`, {
        version: 1,
        run,
        mode,
        complete: !errors.length && files.length > 0,
        files: results,
      });
    } catch {
      console.error("Gate evidence unavailable; no previous pass may be relied on.");
      // The gate script requires the complete run manifest. Missing evidence is
      // a failed gate, not authority to change the outcome of an individual test.
    }
  }
}
