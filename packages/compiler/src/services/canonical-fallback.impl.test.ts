import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildProject } from "./services.js";
import * as knownValues from "./known-values-candidate.js";
import * as registerValues from "./register-values-candidate.js";

// Values in registers are only added to the build that the search has chosen.
beforeEach(() => {
  vi.spyOn(registerValues, "registerValuesBuild").mockReturnValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

/** Narrow generated evidence without treating malformed or missing fields as defaults. */
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Expected an evidence record");
  return value as Record<string, unknown>;
}

/** Build one actual public service request and inspect its published selection evidence. */
async function decision(source: string, optimization: "size" | "balanced" | "speed") {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "canonical-fallback-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), source);
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "canonical-fallback",
        sourceRoot: "src",
        entry: "Game",
        target: "c64-pal-prg-kernal-6581",
        outDir: "out",
        optimization,
      }),
    );
    const result = await buildProject({ project });
    expect(result.kind, JSON.stringify(result.diagnostics)).toBe("success");
    if (result.kind !== "success") throw new Error("Expected a published generation");
    const costs: unknown = JSON.parse(
      await readFile(join(result.generation.directory, ".costs.json"), "utf8"),
    );
    const decisions = record(costs).decisions;
    if (!Array.isArray(decisions) || decisions.length !== 1)
      throw new Error("Expected one whole-program decision");
    return record(decisions[0]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Every feasible candidate a decision reports. */
function feasibleCandidates(selected: Record<string, unknown>): Record<string, unknown>[] {
  const candidates = selected.candidates;
  if (!Array.isArray(candidates)) throw new Error("Expected candidate evidence");
  return candidates
    .map(record)
    .filter((candidate) => record(candidate.feasibility).kind === "feasible");
}

/** A cost vector without its size, path cycles and resident RAM, which a dropped jump all lowers. */
function otherComponents(vector: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(vector.resources)) throw new Error("Expected resources");
  return {
    ...Object.fromEntries(
      Object.entries(vector).filter(([key]) => key !== "programBytes" && key !== "pathCycles"),
    ),
    resources: vector.resources.map(record).filter(({ id }) => id !== "residentRam"),
  };
}

/** The resident RAM a cost vector reports. */
function residentRam(vector: Record<string, unknown>): number {
  if (!Array.isArray(vector.resources)) throw new Error("Expected resources");
  const ram = vector.resources.map(record).find(({ id }) => id === "residentRam");
  if (typeof ram?.value !== "number") throw new Error("Expected resident RAM");
  return ram.value;
}

/** The exact cycles of each path in a cost vector. */
function pathCycles(vector: Record<string, unknown>): number[] {
  if (!Array.isArray(vector.pathCycles)) throw new Error("Expected path cycles");
  return vector.pathCycles.map((path) => Number(record(record(path).cycles).value));
}

describe("authenticated canonical fallback", () => {
  const indirectStore = "module Game;function main():void{poke(peekw($C110),42);}";
  // At a fixed address main starts no layout chain, so no build lets its jump
  // fall into the start-up restoration, and the canonical reuse and the
  // unoptimized build tie exactly.
  const fixedStore = "module Game;place(at: $3000) function main():void{poke(peekw($C110),42);}";

  it.each(["size", "speed"] as const)(
    "should publish exact canonical reuse only after every transformed %s recipe rejects",
    async (mode) => {
      // Exercise canonical fallback itself rather than a winning known-values rebuild.
      vi.spyOn(knownValues, "knownValuesEntrant").mockReturnValue(undefined);
      const selected = await decision(fixedStore, mode);
      expect(selected.selectedCandidateId).toMatch(/:canonical$/u);
      const candidates = selected.candidates;
      if (!Array.isArray(candidates)) throw new Error("Expected candidate evidence");
      const feasible = candidates
        .map(record)
        .filter((candidate) => record(candidate.feasibility).kind === "feasible");
      // The unoptimized build is a candidate in both modes; it ties the
      // canonical reuse exactly, so the smaller stable identity is published.
      expect(feasible).toHaveLength(2);
      expect(feasible[0]?.id).toBe(selected.selectedCandidateId);
      expect(selected.baselineCandidateId).toBe(selected.selectedCandidateId);
      expect(record(feasible[0]?.feasibility).vector).toBeDefined();
      expect(feasible[1]?.id).toMatch(/:none$/u);
      expect(record(feasible[1]?.feasibility).vector).toEqual(
        record(feasible[0]?.feasibility).vector,
      );
    },
    30_000,
  );

  it("should keep the direct baseline when authenticated canonical reuse only ties it", async () => {
    vi.spyOn(knownValues, "knownValuesEntrant").mockReturnValue(undefined);
    const selected = await decision(fixedStore, "balanced");
    expect(selected.baselineCandidateId).toMatch(/:none$/u);
    expect(selected.selectedCandidateId).toBe(selected.baselineCandidateId);
    const candidates = selected.candidates;
    if (!Array.isArray(candidates)) throw new Error("Expected candidate evidence");
    const feasible = candidates
      .map(record)
      .filter((candidate) => record(candidate.feasibility).kind === "feasible");
    const canonical = feasible.find(({ id }) => String(id).endsWith(":canonical"));
    const baseline = feasible.find(({ id }) => id === selected.baselineCandidateId);
    if (!canonical || !baseline) throw new Error("Expected both authenticated feasible entries");
    expect(feasible.map(({ id }) => id)).toEqual([canonical.id, baseline.id]);
    const baselineVector = record(baseline.feasibility).vector;
    expect(baselineVector).toBeDefined();
    expect(record(canonical.feasibility).vector).toEqual(baselineVector);
    expect(selected.incomparableComponents).toEqual([]);
    expect(selected.tieBreak).toEqual({ kind: "none" });
  });

  // Where main may fall into the restoration, the canonical reuse drops the
  // three-byte jump the unoptimized build keeps, and wins in every mode.
  it.each(["size", "speed", "balanced"] as const)(
    "should publish canonical reuse, 3 bytes and 3 cycles below the unoptimized build, in %s",
    async (mode) => {
      vi.spyOn(knownValues, "knownValuesEntrant").mockReturnValue(undefined);
      const selected = await decision(indirectStore, mode);
      expect(selected.selectedCandidateId).toMatch(/:canonical$/u);
      expect(selected.baselineCandidateId).toMatch(
        mode === "balanced" ? /:none$/u : /:canonical$/u,
      );
      const feasible = feasibleCandidates(selected);
      expect(feasible.map(({ id }) => String(id).split(":").at(-1))).toEqual(["canonical", "none"]);
      const [canonical, none] = feasible.map((candidate) =>
        record(record(candidate.feasibility).vector),
      );
      expect(canonical!.programBytes).toBe(Number(none!.programBytes) - 3);
      expect(pathCycles(canonical!)).toEqual(pathCycles(none!).map((cycles) => cycles - 3));
      // The three bytes leave the loaded program, so resident RAM falls with them.
      expect(residentRam(canonical!)).toBe(residentRam(none!) - 3);
      expect(otherComponents(canonical!)).toEqual(otherComponents(none!));
      expect(selected.tieBreak).toEqual({ kind: "none" });
    },
    180_000,
  );

  it("should not admit a canonical fallback when a transformed recipe is feasible", async () => {
    const selected = await decision("module Game;function main():void{}", "size");
    expect(selected.selectedCandidateId).not.toMatch(/:canonical(?::known-values)?$/u);
    const candidates = selected.candidates;
    if (!Array.isArray(candidates)) throw new Error("Expected candidate evidence");
    expect(candidates.map(record).some(({ id }) => String(id).endsWith(":canonical"))).toBe(false);
  });
});
