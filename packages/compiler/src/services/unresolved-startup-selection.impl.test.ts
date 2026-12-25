import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { validateCostsEvidence } from "../artifacts/evidence.js";
import { isEvidenceRecord } from "../artifacts/evidence-validation.js";
import { buildProject } from "./services.js";

const OWNED = "zeropage { place(at: $03) owned: byte[7] = [1, 2, 3, 4, 5, 6, 7]; }";
const PROGRAMS = [
  [
    "ordinary startup",
    `module Game;
${OWNED}
function main(): void { poke($C100, owned[0]); poke($C101, owned[6]); }`,
    148,
  ],
  [
    "returning NMI startup",
    `module Game;
import { setNMI, restoreNMI } from c64.system;
${OWNED}
interrupt function hook(): void { poke($DC00, $7F); poke($C102, 1); }
function main(): void {
  setNMI(&hook); asm_nop(); restoreNMI();
  poke($C100, owned[0]); poke($C101, owned[6]);
}`,
    344,
  ],
] as const;

describe("public size fallback for compact startup", () => {
  it.each(PROGRAMS)(
    "should publish the smallest recorded image for %s",
    async (_name, source, expected) => {
      const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "compact-fallback-"));
      try {
        await mkdir(join(root, "src"));
        await writeFile(join(root, "src/game.blend"), source);
        const project = join(root, "blend65.json");
        await writeFile(
          project,
          JSON.stringify({
            schemaVersion: 1,
            name: "compact-fallback",
            sourceRoot: "src",
            entry: "Game",
            target: "c64-pal-prg-kernal-8580",
            assetPaths: [],
            outDir: "out",
            optimization: "size",
          }),
        );
        const built = await buildProject({ project });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const costs = validateCostsEvidence(
          await readFile(join(built.generation.directory, ".costs.json")),
        );
        if (costs.kind !== "complete") throw new Error(JSON.stringify(costs));
        const bytes = costs.value.totals.programBytes;
        expect(bytes).toBe(expected);
        const payload = await readFile(
          join(built.generation.directory, built.generation.primaryArtifact),
        );
        expect(payload.length - 2).toBe(bytes);
        for (const decision of costs.value.decisions ?? []) {
          if (!Array.isArray(decision.candidates))
            throw new TypeError("Expected recorded candidates");
          for (const candidate of decision.candidates) {
            if (!isEvidenceRecord(candidate) || !isEvidenceRecord(candidate.feasibility))
              throw new TypeError("Expected candidate feasibility");
            if (candidate.feasibility.kind !== "feasible") continue;
            const vector = candidate.feasibility.vector;
            if (!isEvidenceRecord(vector) || typeof vector.programBytes !== "number")
              throw new TypeError("Expected closed candidate bytes");
            expect(bytes).toBeLessThanOrEqual(vector.programBytes);
          }
        }
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    },
    120_000,
  );
});
