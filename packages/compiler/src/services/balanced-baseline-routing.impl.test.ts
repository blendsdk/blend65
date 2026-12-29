import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { validateCostsEvidence } from "../artifacts/evidence.js";
import * as costs from "../machine/optimization-cost.js";
import * as knownY from "./size-known-y.js";
import * as knownValues from "./known-values-candidate.js";
import * as registerValues from "./register-values-candidate.js";
import { buildProject } from "./services.js";

// Values in registers are only added to the build that these rules have chosen.
beforeEach(() => {
  vi.spyOn(registerValues, "registerValuesBuild").mockReturnValue(undefined);
});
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

/**
 * The indirect store gives a real direct/canonical tie when main sits at a fixed
 * address, where no build lets its jump fall into the start-up restoration; the
 * return chain rejects direct storage.
 */
const BASELINES = [
  {
    baseline: "feasible",
    source: "module Game;place(at: $3000) function main():void{poke(peekw($C110),42);}",
  },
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

/** Every feasible candidate the decision reports, rebuilds and images included. */
function feasibleCandidates(value: unknown) {
  if (!Array.isArray(value)) throw new Error("Expected published candidate evidence");
  return value.map(record).flatMap((candidate) => {
    if (typeof candidate.id !== "string") throw new Error("Expected a candidate identity");
    const feasibility = record(candidate.feasibility);
    return feasibility.kind === "feasible" ? [{ id: candidate.id, cost: feasibility.vector }] : [];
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
    // Keep the original baseline-routing decision visible without a known-values entrant.
    if (baseline === "feasible")
      vi.spyOn(knownValues, "knownValuesEntrant").mockReturnValue(undefined);
    const filtered = vi.spyOn(costs, "selectOptimizationCandidate");
    const unfiltered = vi.spyOn(costs, "selectFeasibleBalancedCandidate");
    await withProject(source, async (project, root) => {
      const { decision, totals } = await publishedSelection(project, root);
      const candidates = feasibleCandidates(decision.candidates);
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
      // Discovery also evaluates the speed and size rules over the same frontier,
      // so only the balanced calls belong to this mode: one while discovery takes
      // each rule's winner, then exactly one publication over every feasible
      // entrant, rebuilds and images included.
      const balanced = filtered.mock.calls
        .map((call, index) => ({ call, result: filtered.mock.results[index] }))
        .filter(({ call }) => call[0] === "balanced");
      expect(balanced).toHaveLength(baseline === "feasible" ? 2 : 0);
      expect(unfiltered).toHaveBeenCalledTimes(baseline === "infeasible" ? 2 : 0);
      if (baseline === "feasible") {
        const direct = candidates.find(({ id }) => id === decision.baselineCandidateId);
        expect(direct).toBeDefined();
        const { call, result } = balanced.at(-1)!;
        expect(call[1]).toEqual(direct);
        expect(ordered(call[2])).toEqual(
          ordered(candidates.filter(({ id }) => id !== decision.baselineCandidateId)),
        );
        expect(result).toEqual({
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
        expect(ordered(unfiltered.mock.calls.at(-1)![0])).toEqual(ordered(candidates));
        expect(candidates.some(({ id }) => id === decision.baselineCandidateId)).toBe(false);
        expect(unfiltered.mock.results.at(-1)).toMatchObject({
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
  "should rebuild each constructed rule winner and enter only a changed rebuild with a $baseline direct baseline",
  async ({ baseline, source }) => {
    if (baseline === "feasible")
      vi.spyOn(knownValues, "knownValuesEntrant").mockReturnValue(undefined);
    const rebuild = vi.spyOn(knownY, "tryKnownYCandidate");
    const filtered = vi.spyOn(costs, "selectOptimizationCandidate");
    const unfiltered = vi.spyOn(costs, "selectFeasibleBalancedCandidate");
    await withProject(source, async (project, root) => {
      const { decision, totals } = await publishedSelection(project, root);
      const candidates = feasibleCandidates(decision.candidates);
      const rebuilt = candidates.filter(({ id }) => id.endsWith(`:${knownY.KNOWN_Y_SUFFIX}`));
      expect(candidates.find(({ id }) => id === decision.selectedCandidateId)?.cost).toEqual(
        totals,
      );
      if (baseline === "feasible") {
        // No rule winner here has a closed construction to rebuild, and the kept
        // direct baseline is published.
        expect(rebuild).not.toHaveBeenCalled();
        expect(rebuilt).toEqual([]);
        expect(decision.selectedCandidateId).toBe(decision.baselineCandidateId);
        expect(decision.tieBreak).toEqual({ kind: "none" });
        const publication = filtered.mock.calls.filter(([mode]) => mode === "balanced").at(-1);
        expect(publication?.[1].id).toBe(decision.baselineCandidateId);
      } else {
        // The one rule winner is rebuilt, but the chain has no Y index to reuse,
        // so the rebuild closes to the same build and is not entered. The one
        // publication call ranks the remaining frontier, which never contains
        // the rejected direct build.
        expect(rebuild).toHaveBeenCalledTimes(1);
        const result = rebuild.mock.results[0];
        const value = result?.type === "return" ? result.value : null;
        expect(value?.kind).toBe("complete");
        const copy = value?.kind === "complete" ? value.value.plan.id : "";
        expect(copy).toBe(`${decision.selectedCandidateId}:${knownY.KNOWN_Y_SUFFIX}`);
        expect(rebuilt).toEqual([]);
        expect(unfiltered).toHaveBeenCalledTimes(2);
        const inputs = unfiltered.mock.calls.at(-1)![0].map(({ id }) => id);
        expect(inputs).toEqual([decision.selectedCandidateId]);
        expect(inputs).not.toContain(copy);
        expect(inputs).not.toContain(decision.baselineCandidateId);
        expect(decision.selectedCandidateId).not.toBe(decision.baselineCandidateId);
      }
    });
  },
  120_000,
);

// Where main may fall into the restoration, canonical reuse drops the jump the
// direct build keeps, so the balanced rule takes it over the feasible baseline.
it("should publish smaller canonical reuse over a feasible direct baseline", async () => {
  vi.spyOn(knownValues, "knownValuesEntrant").mockReturnValue(undefined);
  const filtered = vi.spyOn(costs, "selectOptimizationCandidate");
  await withProject(
    "module Game;function main():void{poke(peekw($C110),42);}",
    async (project, root) => {
      const { decision, totals } = await publishedSelection(project, root);
      const candidates = feasibleCandidates(decision.candidates);
      expect(decision.baselineCandidateId).toMatch(/:none$/u);
      expect(decision.selectedCandidateId).toMatch(/:canonical$/u);
      const direct = candidates.find(({ id }) => id === decision.baselineCandidateId);
      const winner = candidates.find(({ id }) => id === decision.selectedCandidateId);
      expect(winner?.cost).toEqual(totals);
      const cost = (candidate: typeof direct) => record(candidate?.cost);
      expect(cost(winner).programBytes).toBe(Number(cost(direct).programBytes) - 3);
      const cycles = (candidate: typeof direct) => {
        const paths = cost(candidate).pathCycles;
        if (!Array.isArray(paths)) throw new Error("Expected path cycles");
        return paths.map((path) => Number(record(record(path).cycles).value));
      };
      expect(cycles(winner)).toEqual(cycles(direct).map((value) => value - 3));
      const { result } = filtered.mock.calls
        .map((call, index) => ({ call, result: filtered.mock.results[index] }))
        .filter(({ call }) => call[0] === "balanced")
        .at(-1)!;
      expect(result).toEqual({
        type: "return",
        value: {
          kind: "selected",
          candidateId: decision.selectedCandidateId,
          tieBreak: "none",
          incomparableComponents: [],
        },
      });
    },
  );
}, 720_000);
