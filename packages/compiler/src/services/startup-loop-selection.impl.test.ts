import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { validateCostsEvidence } from "../artifacts/evidence.js";
import { isEvidenceRecord } from "../artifacts/evidence-validation.js";
import { buildProject } from "./services.js";

/** Require a finite published clock interval without coercing unknown evidence. */
function clocks(value: unknown): { minimum: number; maximum: number } {
  if (!isEvidenceRecord(value)) throw new TypeError("Expected cycles");
  if (value.kind === "exact" && typeof value.value === "number")
    return { minimum: value.value, maximum: value.value };
  if (
    value.kind === "range" &&
    typeof value.minimum === "number" &&
    typeof value.maximum === "number"
  )
    return { minimum: value.minimum, maximum: value.maximum };
  throw new Error("Expected known startup timing");
}

const OWNED = "zeropage { place(at: $03) owned: byte[7] = [1, 2, 3, 4, 5, 6, 7]; }";
const PROGRAMS = [
  [
    "ordinary",
    `module Game;\n${OWNED}
function main(): void { poke($C100, owned[0]); poke($C101, owned[6]); }`,
    148,
    196,
  ],
  [
    "NMI",
    `module Game;
import { setNMI, restoreNMI } from c64.system;
${OWNED}
interrupt function hook(): void { poke($DC00, $7F); poke($C102, 1); }
function main(): void {
  setNMI(&hook); asm_nop(); restoreNMI();
  poke($C100, owned[0]); poke($C101, owned[6]);
}`,
    // Main falls into the restoration here too, but the NMI wrapper's fixed
    // slot keeps the image's end, so the freed jump becomes fill.
    344,
    344,
  ],
] as const;

describe("known generated startup timing", () => {
  it.each(PROGRAMS)(
    "should select the faster startup in speed and smaller startup in size for %s",
    async (name, source, small, fast) => {
      const root = await mkdtemp(
        join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "startup-loop-timing-"),
      );
      try {
        await mkdir(join(root, "src"));
        await writeFile(join(root, "src/game.blend"), source);
        const project = join(root, "blend65.json");
        await writeFile(
          project,
          JSON.stringify({
            schemaVersion: 1,
            name: "startup-loop-timing",
            sourceRoot: "src",
            entry: "Game",
            target: "c64-pal-prg-kernal-8580",
            assetPaths: [],
            outDir: "out",
          }),
        );
        const intervals = [];
        for (const optimization of ["size", "speed"] as const) {
          const result = await buildProject({ project, optimization });
          if (result.kind !== "success") throw new Error(JSON.stringify(result.diagnostics));
          const evidence = validateCostsEvidence(
            await readFile(join(result.generation.directory, ".costs.json")),
          );
          if (evidence.kind !== "complete") throw new Error(JSON.stringify(evidence));
          expect(evidence.value.totals.programBytes).toBe(optimization === "size" ? small : fast);
          const interval = clocks(evidence.value.totals.pathCycles[0]!.cycles);
          if (name === "ordinary")
            expect(interval).toEqual(
              optimization === "size"
                ? { minimum: 367, maximum: 383 }
                : { minimum: 267, maximum: 269 },
            );
          else expect(interval).toEqual({ minimum: 327, maximum: 329 });
          intervals.push(interval);
        }
        if (name === "ordinary") expect(intervals[1]!.maximum).toBeLessThan(intervals[0]!.minimum);
        else expect(intervals[1]).toEqual(intervals[0]);
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    },
    120_000,
  );

  it.each([130, 141])(
    "should publish known looped startup timing for %i borrowed bytes",
    async (length) => {
      const root = await mkdtemp(
        join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "startup-loop-large-"),
      );
      try {
        await mkdir(join(root, "src"));
        await writeFile(
          join(root, "src/game.blend"),
          `module Game;
zeropage { place(at: $03) owned: byte[${length}] = [; 7]; }
function main(): void { poke($C100, owned[0]); poke($C101, owned[${length - 1}]); }`,
        );
        const project = join(root, "blend65.json");
        await writeFile(
          project,
          JSON.stringify({
            schemaVersion: 1,
            name: "startup-loop-large",
            sourceRoot: "src",
            entry: "Game",
            target: "c64-pal-prg-kernal-8580",
            assetPaths: [],
            outDir: "out",
          }),
        );
        const result = await buildProject({ project, optimization: "size" });
        if (result.kind !== "success") throw new Error(JSON.stringify(result.diagnostics));
        const evidence = validateCostsEvidence(
          await readFile(join(result.generation.directory, ".costs.json")),
        );
        if (evidence.kind !== "complete") throw new Error(JSON.stringify(evidence));
        expect(evidence.value.decisions[0]!.selectedCandidateId).toMatch(/:compact-looped$/u);
        const interval = clocks(evidence.value.totals.pathCycles[0]!.cycles);
        expect(interval.minimum).toBeGreaterThan(length * 28);
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    },
    120_000,
  );
});
