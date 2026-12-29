import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { analyzeProject } from "../frontend/service.js";
import { deriveOptimizationFacts } from "../machine/optimization-facts.js";
import { collectSourceLoopNesting } from "../semantic/fixed-loop-facts.js";
import * as registerValues from "./register-values-candidate.js";
import { buildProject } from "./services.js";
import { closeCanonicalReference, closeCanonicalStorage } from "./size-selection.js";

// Values in registers are only added to the build that the search has chosen.
beforeEach(() => {
  vi.spyOn(registerValues, "registerValuesBuild").mockReturnValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

/**
 * A fill in a called function, then a record whose build closes only against
 * the reference that kept the order of protected stores.
 */
const SOURCE = `module Game;
struct T{x:byte;y:byte;}
let data:byte[200];
function show(s:T):void{poke($C200,s.x);poke($C201,s.y);}
function clear():void{for(let i:byte=0;i<200;i+=1){data[i]=7;}}
function main():void{
clear();let p:T={x:peek($C300),y:peek($C301)};poke($C204,peek(peekw($C110)));show(p);
}`;

/** Narrow generated evidence without treating malformed or missing fields as defaults. */
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Expected an evidence record");
  return value as Record<string, unknown>;
}

describe("a fill on a recipe retried against the reference that kept the order", () => {
  it("should publish the fill on the retried recipe", async () => {
    const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "kept-order-fill-"));
    try {
      await mkdir(join(root, "src"));
      await writeFile(join(root, "src/game.blend"), SOURCE);
      const project = join(root, "blend65.json");
      await writeFile(
        project,
        JSON.stringify({
          schemaVersion: 1,
          name: "kept-order-fill",
          sourceRoot: "src",
          entry: "Game",
          target: "c64-pal-prg-kernal-6581",
          outDir: "out",
          optimization: "size",
          boundsCheck: false,
          divisionZeroCheck: false,
        }),
      );
      const result = await buildProject({ project });
      expect(result.kind, JSON.stringify(result.diagnostics)).toBe("success");
      if (result.kind !== "success") throw new Error("Expected a published generation");
      const costs = record(
        JSON.parse(await readFile(join(result.generation.directory, ".costs.json"), "utf8")),
      );
      const decisions = costs.decisions;
      if (!Array.isArray(decisions)) throw new Error("Expected size decisions");
      const whole = decisions
        .map(record)
        .find(({ id }) => typeof id === "string" && id.endsWith("whole-program"));
      expect(whole?.selectedCandidateId).toMatch(/:closed:original:full:ordered-reference:fill$/u);
      expect(record(costs.totals).programBytes).toBe(708);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("should lower no loop as a fill in either reference", () => {
    const { checked: fixture } = effectFixture(SOURCE, "size", false);
    const analyzed = analyzeProject(fixture.snapshot);
    if (analyzed.kind !== "complete") throw new Error("Missing checked source");
    const checked = {
      ...fixture,
      loopNesting: collectSourceLoopNesting(fixture.program, analyzed.program),
    };
    const facts = deriveOptimizationFacts({ checked, mode: "size" });
    for (const given of [facts, { ...facts, keepDestinationOrder: true as const }]) {
      const storage = closeCanonicalStorage(checked, given);
      if (storage.kind !== "complete") throw new Error("Missing canonical storage");
      const reference = closeCanonicalReference(storage.value);
      if (reference.kind !== "feasible") throw new Error("Missing canonical reference");
      const fills = reference.shared.layout.program.functions.flatMap(
        ({ constantFills }) => constantFills ?? [],
      );
      expect(fills).toEqual([]);
    }
  });
});
