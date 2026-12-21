import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  validateAssetsEvidence,
  validateBuildEvidence,
  validateCostsEvidence,
  validateDebugEvidence,
  validateMemoryEvidence,
} from "../artifacts/evidence.js";
import type { EvidenceValidationResult } from "../artifacts/evidence.js";
import { costsEvidenceValue } from "../artifacts/costs-evidence-validator.js";
import { isEvidenceRecord } from "../artifacts/evidence-validation.js";
import { sidecarReferencesAgree } from "../publication/sidecar-consistency.js";
import { buildProject } from "./services.js";

/** Load the real published sidecar through its own closed schema validator. */
async function sidecar<T>(
  directory: string,
  name: string,
  validate: (bytes: Uint8Array) => EvidenceValidationResult<T>,
): Promise<T> {
  const parsed = validate(await readFile(join(directory, name)));
  if (parsed.kind !== "complete") throw new Error(parsed.diagnostic);
  return parsed.value;
}

it("should check every nested proof source extent against the actual build inventory", async () => {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "route-sidecars-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(
      join(root, "src/game.blend"),
      `module Game;
let seed: byte = 7;
let answer: byte = 0;
function main(): void { answer = 1 << seed; }`,
    );
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "routes",
        sourceRoot: "src",
        entry: "Game",
        target: "c64-pal-prg-kernal-6581",
        assetPaths: [],
        outDir: "out",
        optimization: "balanced",
      }),
    );
    const built = await buildProject({ project });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const directory = built.generation.directory;
    const build = await sidecar(directory, ".build.json", validateBuildEvidence);
    const assets = await sidecar(directory, ".assets.json", validateAssetsEvidence);
    const memory = await sidecar(directory, ".memory.json", validateMemoryEvidence);
    const costs = await sidecar(directory, ".costs.json", validateCostsEvidence);
    const debug = await sidecar(directory, ".debug.json", validateDebugEvidence);
    expect(sidecarReferencesAgree(build, assets, memory, costs, debug)).toBe(true);
    const decision = costs.decisions[0]!;
    if (!isEvidenceRecord(decision.routeProof) || !Array.isArray(decision.routeProof.paths))
      throw new Error("Expected selected relative admission");
    const proof = decision.routeProof;
    const paths = proof.paths;
    if (!Array.isArray(paths)) throw new Error("Expected proof paths");
    for (const site of [
      { path: "src/missing.blend", startByte: 0, endByte: 1 },
      { path: "src/game.blend", startByte: 0, endByte: 1_000_000 },
    ]) {
      const changed: unknown = {
        ...costs,
        decisions: [
          {
            ...decision,
            routeProof: {
              ...proof,
              paths: paths.map((path) => {
                if (!isEvidenceRecord(path) || !Array.isArray(path.leaves))
                  throw new Error("Expected proof leaves");
                return {
                  ...path,
                  leaves: path.leaves.map((leaf) => {
                    if (!isEvidenceRecord(leaf)) throw new Error("Expected a proof leaf");
                    return { ...leaf, sourceSites: [site] };
                  }),
                };
              }),
            },
          },
        ],
      };
      expect(costsEvidenceValue(changed)).toBe(true);
      if (!costsEvidenceValue(changed)) throw new Error("Expected a locally valid cost record");
      expect(sidecarReferencesAgree(build, assets, memory, changed, debug)).toBe(false);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
