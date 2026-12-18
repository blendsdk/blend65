import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { fingerprintDirectory } from "../test/m1/vice-fingerprint-store.mjs";
import { readFileState, readGateJson, writeGateJson } from "../test/m1/vice-gate-store.mjs";
import { selectViceFiles, validFileRun, validViceFile } from "../test/m1/vice-gate-selection.mjs";
import { readReuseAllowlist } from "../test/m1/vice-reuse-allowlist.mjs";

/** Select only from newly prepared evidence; absent/corrupt manifests never imply a skip. */
export async function selectPreparedRun(run) {
  if (!/^[a-zA-Z0-9-]{1,100}$/u.test(run)) throw new Error("Invalid preparation run");
  const directory = await fingerprintDirectory(process.cwd());
  const manifest = await readGateJson(directory, `gate-run-${run}.json`);
  if (
    !manifest ||
    manifest.version !== 1 ||
    manifest.run !== run ||
    manifest.mode !== "prepare" ||
    !manifest.complete ||
    !Array.isArray(manifest.files) ||
    !manifest.files.every(validFileRun)
  )
    throw new Error("Complete preparation evidence unavailable");
  const files = manifest.files.map((file) => file.file);
  if (!files.every(validViceFile) || new Set(files).size !== files.length)
    throw new Error("Invalid preparation inventory");
  const states = new Map();
  for (const file of files) states.set(file, await readFileState(directory, file));
  const result = selectViceFiles(
    files,
    manifest.files,
    states,
    await readReuseAllowlist(process.cwd()),
  );
  await writeGateJson(directory, `gate-selection-${run}.json`, { version: 1, run, ...result });
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3)
      throw new Error("Usage: vice-select-changed.mjs PREPARATION_RUN");
    console.log(JSON.stringify(await selectPreparedRun(process.argv[2]), null, 2));
  } catch {
    console.error("Selection unavailable; no files may be skipped.");
    process.exitCode = 1;
  }
}
