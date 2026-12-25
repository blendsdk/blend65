import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateCostsEvidence, validateDebugEvidence } from "../src/artifacts/evidence.js";
import { isEvidenceRecord } from "../src/artifacts/evidence-validation.js";
import { buildProject } from "../src/index.js";
import type { BuildOptions } from "../src/services/types.js";

/**
 * Require structured sidecar records without coercing malformed JSON.
 * @param value Validated sidecar field whose array shape the caller requires.
 * @returns Plain records suitable for property-by-property checks.
 * @example const candidates = sidRecords(decision.candidates);
 */
export function sidRecords(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || !value.every(isEvidenceRecord))
    throw new TypeError("Expected sidecar records");
  return value;
}

/**
 * Build a real public project and return its evidence before removing the disposable output.
 * Ordinary package tests use the system temporary directory when no task scratch is assigned.
 * @param name Stable, allowlisted fixture name.
 * @param source Complete ordinary source module.
 * @param target Exact selected profile.
 * @param optimization Public optimization mode.
 * @returns Validated costs/debug data and the actual PRG and assembly.
 * @example await buildSidProgram("straight-line", source, target, "size");
 */
export async function buildSidProgram(
  name: string,
  source: string,
  target: string,
  optimization: NonNullable<BuildOptions["optimization"]>,
) {
  if (!/^[a-z][a-z-]*$/u.test(name)) throw new Error("Invalid fixture name");
  const scratch = process.env.CODEOPS_TMPDIR ?? tmpdir();
  const owned = join(scratch, "sid-window");
  await mkdir(owned, { recursive: true });
  const root = await mkdtemp(join(owned, "sound-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), source);
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "sid-public",
        sourceRoot: "src",
        entry: "Game",
        target,
        assetPaths: [],
        outDir: "out",
        boundsCheck: false,
      }),
    );
    const built = await buildProject({ project, optimization });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const generation = built.generation.directory;
    const costs = validateCostsEvidence(await readFile(join(generation, ".costs.json")));
    const debug = validateDebugEvidence(await readFile(join(generation, ".debug.json")));
    if (costs.kind !== "complete" || debug.kind !== "complete")
      throw new Error("Invalid published cost/debug evidence");
    const prg = await readFile(join(generation, built.generation.primaryArtifact));
    const asm = await readFile(join(generation, ".asm"), "utf8");
    return { costs: costs.value, debug: debug.value, prg, asm };
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}
