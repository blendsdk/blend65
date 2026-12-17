import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { validateCostsEvidence } from "../artifacts/evidence.js";
import * as costs from "../machine/optimization-cost.js";
import * as knownY from "./size-known-y.js";
import { buildProject } from "./services.js";

afterEach(() => vi.restoreAllMocks());

/** Force direct storage beyond capacity while the optimized return chain still fits. */
function returnedChain(): string {
  const functions = Array.from({ length: 72 }, (_, index) =>
    index === 0
      ? "function f0(): Pair { return { a: 7, b: 9 }; }"
      : `function f${index}(): Pair { return f${index - 1}(); }`,
  ).join("\n");
  return `module Game;
struct Pair { a: byte; b: byte; }
place(at: $3200) let item: Pair = { a: 0, b: 0 };
${functions}
function main(): void { item = f71(); }`;
}

/** The indirect store gives a real direct/canonical tie; the return chain rejects direct storage. */
const BASELINES = [
  { baseline: "feasible", source: "module Game;function main():void{poke(peekw($C110),42);}" },
  { baseline: "infeasible", source: returnedChain() },
] as const;

/** Own a small source project and remove its complete published generation after inspection. */
async function withProject(
  source: string,
  inspect: (project: string, root: string) => Promise<void>,
): Promise<void> {
  const scratch = process.env.CODEOPS_TMPDIR ?? tmpdir();
  const root = await mkdtemp(join(scratch, "balanced-routing-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), source);
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "balanced-routing",
        sourceRoot: "src",
        entry: "Game",
        target: "c64-pal-prg-kernal-6581",
        assetPaths: [],
        outDir: "out",
        optimization: "balanced",
      }),
    );
    await inspect(project, root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Narrow validated sidecar records without silently accepting absent candidate fields. */
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected an evidence record");
  return value as Record<string, unknown>;
}

/** Reconstruct the initial feasible inventory from publication, excluding later known-Y siblings. */
function initialCandidates(value: unknown) {
  if (!Array.isArray(value)) throw new Error("Expected published candidate evidence");
  return value.map(record).flatMap((candidate) => {
    if (typeof candidate.id !== "string") throw new Error("Expected a candidate identity");
    const feasibility = record(candidate.feasibility);
    return feasibility.kind === "feasible" && !candidate.id.endsWith(`:${knownY.KNOWN_Y_SUFFIX}`)
      ? [{ id: candidate.id, cost: feasibility.vector }]
      : [];
  });
}

/** Compare whole vectors by identity without imposing the recipe discovery order. */
function ordered(candidates: readonly { readonly id: string; readonly cost: unknown }[]) {
  return [...candidates].sort((left, right) => left.id.localeCompare(right.id));
}

/** Exercise real selection, assembly and publication, then validate the published cost sidecar. */
async function publishedSelection(project: string, root: string) {
  const built = await buildProject({ project });
  expect(built.kind, JSON.stringify(built.diagnostics)).toBe("success");
  if (built.kind !== "success") throw new Error("Expected a real balanced publication");
  const decoded = validateCostsEvidence(
    await readFile(join(built.generation.directory, ".costs.json")),
  );
  if (decoded.kind !== "complete") throw new Error(decoded.diagnostic);
  expect(decoded.value.decisions).toHaveLength(1);
  const decision = decoded.value.decisions[0]!;
  const artifact = await readFile(
    join(built.generation.directory, built.generation.primaryArtifact),
  );
  expect(artifact.length - 2).toBe(decoded.value.totals.programBytes);
  const pointer = record(JSON.parse(await readFile(join(root, "out/current.json"), "utf8")));
  expect(pointer.generationId).toBe(built.generation.generationId);
  return { decision, totals: decoded.value.totals };
}

it.each(BASELINES)(
  "should route a $baseline direct baseline to its own balanced selection rule",
  async ({ baseline, source }) => {
    const filtered = vi.spyOn(costs, "selectOptimizationCandidate");
    const unfiltered = vi.spyOn(costs, "selectFeasibleBalancedCandidate");
    await withProject(source, async (project, root) => {
      const { decision, totals } = await publishedSelection(project, root);
      const candidates = initialCandidates(decision.candidates);
      expect(decision.mode).toBe("balanced");
      expect(decision.baselineCandidateId).toMatch(/:none$/u);
      expect(decision.candidates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: decision.baselineCandidateId,
            feasibility: expect.objectContaining({
              kind: baseline === "feasible" ? "feasible" : "rejected",
            }),
          }),
        ]),
      );
      expect(filtered).toHaveBeenCalledTimes(baseline === "feasible" ? 1 : 0);
      expect(unfiltered).toHaveBeenCalledTimes(baseline === "infeasible" ? 1 : 0);
      if (baseline === "feasible") {
        const direct = candidates.find(({ id }) => id === decision.baselineCandidateId);
        expect(direct).toBeDefined();
        const call = filtered.mock.calls[0]!;
        expect(call[0]).toBe("balanced");
        expect(call[1]).toEqual(direct);
        expect(ordered(call[2])).toEqual(
          ordered(candidates.filter(({ id }) => id !== decision.baselineCandidateId)),
        );
        expect(filtered.mock.results[0]).toEqual({
          type: "return",
          value: {
            kind: "selected",
            candidateId: decision.baselineCandidateId,
            tieBreak: "none",
            incomparableComponents: [],
          },
        });
        expect(decision.selectedCandidateId).toBe(decision.baselineCandidateId);
      } else {
        expect(ordered(unfiltered.mock.calls[0]![0])).toEqual(ordered(candidates));
        expect(candidates.some(({ id }) => id === decision.baselineCandidateId)).toBe(false);
        expect(unfiltered.mock.results[0]).toMatchObject({
          type: "return",
          value: { kind: "selected", candidateId: decision.selectedCandidateId },
        });
        expect(decision.selectedCandidateId).not.toBe(decision.baselineCandidateId);
      }
      const winner = candidates.find(({ id }) => id === decision.selectedCandidateId);
      expect(winner?.cost).toEqual(totals);
      expect(decision.incomparableComponents).toEqual([]);
    });
  },
  120_000,
);

it.each(BASELINES)(
  "should preserve $baseline direct-baseline provenance during known-Y handling",
  async ({ baseline, source }) => {
    const rebuild = vi.spyOn(knownY, "tryKnownYCandidate");
    const publication = vi.spyOn(knownY, "knownYSelection");
    await withProject(source, async (project, root) => {
      const { decision, totals } = await publishedSelection(project, root);
      expect(publication).toHaveBeenCalledTimes(1);
      const call = publication.mock.calls[0]!;
      expect(call[0]).toBe("balanced");
      expect(call[5]).toBe(baseline === "feasible");
      const candidates = initialCandidates(decision.candidates);
      expect(ordered([call[1], ...call[2]])).toEqual(ordered(candidates));
      expect(publication.mock.results[0]).toMatchObject({
        type: "return",
        value: { kind: "selected", candidateId: decision.selectedCandidateId },
      });
      expect(candidates.find(({ id }) => id === decision.selectedCandidateId)?.cost).toEqual(
        totals,
      );
      if (baseline === "feasible") {
        expect(call[1].id).toBe(decision.baselineCandidateId);
        expect(call[3]).toEqual({
          kind: "selected",
          candidateId: decision.baselineCandidateId,
          tieBreak: "none",
          incomparableComponents: [],
        });
        expect(call[4]).toBeNull();
        expect(rebuild).not.toHaveBeenCalled();
        expect(decision.selectedCandidateId).toBe(decision.baselineCandidateId);
        expect(decision.tieBreak).toEqual({ kind: "none" });
      } else {
        expect(call[1].id).not.toBe(decision.baselineCandidateId);
      }
    });
  },
  120_000,
);
