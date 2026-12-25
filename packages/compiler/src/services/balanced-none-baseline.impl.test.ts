import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildProject } from "../index.js";
import { costsEvidenceValue } from "../artifacts/costs-evidence-validator.js";
import * as evidence from "../artifacts/evidence.js";
import { isEvidenceRecord } from "../artifacts/evidence-validation.js";
import type { CostsEvidence } from "../artifacts/evidence-types.js";
import * as borrowedFill from "./borrowed-fill-selection.js";
import { sizeCostVector } from "./evidence.js";

afterEach(() => vi.restoreAllMocks());

/** Exercise both publications from the same manifest without changing their source identities. */
async function withProject(
  source: string,
  inspect: (project: string) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(
    join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "balanced-none-baseline-"),
  );
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), source);
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "baseline-fill",
        sourceRoot: "src",
        entry: "Game",
        target: "c64-pal-prg-kernal-8580",
        assetPaths: [],
        outDir: "out",
        optimization: "none",
        boundsCheck: false,
        divisionZeroCheck: false,
      }),
    );
    await inspect(project);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Observe the real encoder input without replacing validation, assembly or publication. */
async function published(project: string, optimization: "none" | "balanced") {
  const encoded = vi.spyOn(evidence, "encodeCostsEvidence");
  encoded.mockClear();
  const built = await buildProject({ project, optimization });
  expect(built.kind, JSON.stringify(built.diagnostics)).toBe("success");
  if (built.kind !== "success") throw new Error("Expected an assembled public build");
  expect(encoded).toHaveBeenCalledTimes(1);
  const costs = encoded.mock.calls[0]?.[0];
  if (!costsEvidenceValue(costs)) throw new Error("Expected valid published costs");
  const bytes = await readFile(join(built.generation.directory, built.generation.primaryArtifact));
  expect(costs.totals.programBytes).toBe(bytes.length - 2);
  return { costs, bytes };
}

/** Require the actual direct baseline, rather than a canonical or selected competitor's vector. */
function baseline(costs: CostsEvidence) {
  expect(costs.mode).toBe("balanced");
  expect(costs.decisions).toHaveLength(1);
  const decision = costs.decisions[0]!;
  expect(decision.baselineCandidateId).toMatch(/:none$/u);
  if (!Array.isArray(decision.candidates)) throw new Error("Expected candidate evidence");
  const direct: unknown = decision.candidates.find(
    (candidate: unknown) =>
      isEvidenceRecord(candidate) && candidate.id === decision.baselineCandidateId,
  );
  if (
    !isEvidenceRecord(direct) ||
    !isEvidenceRecord(direct.feasibility) ||
    direct.feasibility.kind !== "feasible"
  )
    throw new Error("Expected a feasible direct baseline");
  return { decision, vector: direct.feasibility.vector };
}

/** Keep a non-page-aligned loan and a real partial page in each fill shape. */
function fillSource(length: number): string {
  return `module Game;
place(at: $4801) let buffer: byte[${length}];
function clear(data: byte[${length}]): void {
    for (let i: word = 0; i < ${length}; i += 1) { data[i] = $a5; }
}
function main(): void { clear(buffer); }`;
}

describe("published none baseline", () => {
  it.each([300, 600])(
    "should compare balanced against the complete published none program for a %i-byte borrow",
    async (length) => {
      const fills = vi.spyOn(borrowedFill, "tryBorrowedFill");
      await withProject(fillSource(length), async (project) => {
        const none = await published(project, "none");
        expect(fills).toHaveBeenCalledTimes(1);
        const original = fills.mock.calls[0]![0];
        const unfilled = sizeCostVector(
          original.shared.layout,
          original.shared.certificate.certificate,
        );
        // A no-op fixture would let two equally unfinished baselines pass this comparison.
        expect(none.costs.totals.programBytes).toBeLessThan(unfilled.programBytes);

        const balanced = await published(project, "balanced");
        const direct = baseline(balanced.costs);
        expect(direct.vector).toEqual(none.costs.totals);
        expect(fills).toHaveBeenCalledTimes(2);
        if (direct.decision.selectedCandidateId === direct.decision.baselineCandidateId)
          expect(balanced.bytes).toEqual(none.bytes);
      });
    },
  );

  it("should preserve the published none baseline when the fill trial is ineligible", async () => {
    const fills = vi.spyOn(borrowedFill, "tryBorrowedFill");
    await withProject(
      fillSource(300).replace(
        "function main(): void { clear(buffer); }",
        "function main(): void { clear(buffer); poke($C000, peek($080D)); }",
      ),
      async (project) => {
        const none = await published(project, "none");
        const original = fills.mock.calls[0]![0];
        expect(none.costs.totals).toEqual(
          sizeCostVector(original.shared.layout, original.shared.certificate.certificate),
        );
        const balanced = await published(project, "balanced");
        const direct = baseline(balanced.costs);
        expect(direct.vector).toEqual(none.costs.totals);
        // Without the fill, balanced may still prefer a smaller ordinary build.
        expect(direct.decision.selectedCandidateId).not.toMatch(/:fill/u);
        expect(balanced.bytes.length).toBeLessThan(none.bytes.length);
      },
    );
  });
});
