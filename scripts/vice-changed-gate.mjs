import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { filesForTier } from "../test/test-tiers.ts";
import { fingerprintDirectory } from "../test/m1/vice-fingerprint-store.mjs";
import { readGateJson } from "../test/m1/vice-gate-store.mjs";
import { validFileRun, validViceFile } from "../test/m1/vice-gate-selection.mjs";
import { selectPreparedRun } from "./vice-select-changed.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const vitest = fileURLToPath(new URL("../node_modules/vitest/vitest.mjs", import.meta.url));

/** Refresh public package output before tests; a failed build stops every later gate step. */
export function requireCleanHost(run) {
  if (run("yarn", ["build"]) !== 0) return false;
  for (const name of ["compiler", "cli", "language-server", "vscode"])
    if (run("yarn", ["--cwd", `packages/${name}`, "-s", "test"]) !== 0) return false;
  return run(process.execPath, ["scripts/run-root-tests.mjs", "--host"]) === 0;
}

/** Run serial, explicit files only; an empty selection must never invoke Vitest's full-suite fallback. */
export function runViceFiles(files, run, invoke) {
  for (const file of files) {
    if (!validViceFile(file)) throw new Error("Invalid VICE file");
  }
  if (!files.length) return 0;
  const running = spawnSync("pgrep", ["-c", "x64sc"], { encoding: "utf8", shell: false });
  if (running.error || ![0, 1].includes(running.status) || running.stdout.trim() !== "0")
    throw new Error("VICE resource is not idle");
  return invoke(
    process.execPath,
    [vitest, "run", "--config", "vitest.vice-changed.config.ts", ...files],
    { ...process.env, VICE_FINGERPRINT_RUN_ID: run },
  );
}

/** A successful runner exit cannot compensate for missing per-file outcome evidence. */
export function completeLiveManifest(manifest, files, run) {
  return Boolean(
    manifest &&
    manifest.version === 1 &&
    manifest.run === run &&
    manifest.mode === "execute" &&
    manifest.complete === true &&
    Array.isArray(manifest.files) &&
    manifest.files.every(
      (file) =>
        validFileRun(file) &&
        file.mode === "execute" &&
        file.run === run &&
        file.fileOutcome === "pass",
    ) &&
    JSON.stringify(manifest.files.map((file) => file.file).sort()) ===
      JSON.stringify([...files].sort()),
  );
}

/**
 * Prepare, select and execute the VICE tier after the caller's host checkpoint.
 * The injected invocation keeps orchestration testable without simulating a pass.
 */
export async function runChangedViceTier(files, invoke) {
  const directory = await fingerprintDirectory(root);
  if (!files.length || !files.every(validViceFile) || new Set(files).size !== files.length)
    throw new Error("Invalid VICE scope");
  const id = randomUUID();
  const preparation = `prepare-${id}`;
  const execution = `execute-${id}`;
  // Preparation assertions may fail because discovery intentionally supplies no
  // emulator results. Its reporter must still complete; those files are selected.
  invoke(process.execPath, [vitest, "run", "--config", "vitest.vice-changed.config.ts", ...files], {
    ...process.env,
    VICE_FINGERPRINT_RUN_ID: preparation,
    VICE_PREPARE_ONLY: "1",
  });
  const selection = await selectPreparedRun(preparation);
  const covered = [...selection.selected, ...selection.skipped].map((item) => item.file).sort();
  if (JSON.stringify(covered) !== JSON.stringify([...files].sort()))
    throw new Error("Preparation inventory incomplete; gate failed closed");
  console.log(JSON.stringify(selection, null, 2));
  const liveEnvironment = { ...process.env };
  delete liveEnvironment.VICE_PREPARE_ONLY;
  const status = runViceFiles(
    selection.selected.map((item) => item.file),
    execution,
    (command, args, env) =>
      invoke(command, args, { ...env, ...liveEnvironment, VICE_FINGERPRINT_RUN_ID: execution }),
  );
  const result = selection.selected.length
    ? await readGateJson(directory, `gate-run-${execution}.json`)
    : { complete: true, files: [] };
  const liveFiles = selection.selected.map((item) => item.file);
  const liveComplete = !liveFiles.length || completeLiveManifest(result, liveFiles, execution);
  const failed = !liveComplete
    ? Math.max(1, selection.selected.length)
    : result.files.filter((file) => file.fileOutcome !== "pass").length;
  console.log(
    JSON.stringify(
      {
        freshlyExecuted: result?.files?.length ?? 0,
        reliedOnPreviousPass: selection.skipped,
        ineligible:
          result?.files
            ?.filter(
              (file) =>
                !file.complete ||
                !file.compiler?.complete ||
                !file.fileKey ||
                !file.journeys.length ||
                file.journeys.some((journey) => journey.eligibility !== "eligible"),
            )
            .map((file) => file.file) ?? [],
        failed,
      },
      null,
      2,
    ),
  );
  if (status !== 0 || failed) throw new Error("Development VICE gate failed");
  return { preparation, execution, selection, freshlyExecuted: result?.files?.length ?? 0, failed };
}

/** Development gate only. Release scripts never import or call this module. */
export async function main(requested = []) {
  const inventory = filesForTier("vice");
  const files = requested.length ? requested : inventory;
  if (!files.length || !files.every((file) => validViceFile(file) && inventory.includes(file)))
    throw new Error("Invalid VICE scope");
  const invoke = (command, args, env = process.env) =>
    spawnSync(command, args, { cwd: root, env, stdio: "inherit", shell: false }).status ?? 1;
  if (!requireCleanHost(invoke)) throw new Error("Host tier failed; emulator tier not started");
  await runChangedViceTier(files, invoke);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2)).catch(() => {
    console.error("Development gate failed closed. No skipped file is a release verification.");
    process.exitCode = 1;
  });
