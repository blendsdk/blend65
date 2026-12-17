import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { analyzeProject } from "../frontend/service.js";
import { deriveOptimizationFacts } from "../machine/optimization-facts.js";
import { collectSourceLoopNesting } from "../semantic/fixed-loop-facts.js";
import {
  closeCanonicalReference,
  closeCanonicalStorage,
  closeSizeCandidate,
  sizeSelectionPlans,
} from "./size-selection.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";

const SOURCE = `module Game;
let rows: byte[8] = [;0];
function work(): void { for (let i: word = 0; i < 8; i += 1) { rows[i] = 7; } }
function main(): void { work(); }`;

/** Close the actual compact register recipe through the source, layout and observer owners. */
function candidate(policy: "x-first" | "y-first", startup: "compact-unrolled" | "compact-looped") {
  const { checked: fixture } = effectFixture(SOURCE, "size", false);
  const analyzed = analyzeProject(fixture.snapshot);
  if (analyzed.kind !== "complete") throw new Error("Expected checked source");
  const checked = {
    ...fixture,
    loopNesting: collectSourceLoopNesting(fixture.program, analyzed.program),
  };
  const facts = deriveOptimizationFacts({ checked, mode: "size" });
  const storage = closeCanonicalStorage(checked, facts);
  if (storage.kind !== "complete") throw new Error("Expected canonical storage");
  const reference = closeCanonicalReference(storage.value);
  if (reference.kind !== "feasible") throw new Error("Expected canonical reference");
  const plan = [...sizeSelectionPlans({ checked })].find(
    (plan) =>
      plan.nonLoopBundle === "closed" &&
      plan.loopPolicy === policy &&
      plan.startupPolicy === startup,
  );
  if (!plan) throw new Error("Expected the admitted register recipe");
  const result = closeSizeCandidate({
    checked,
    reference,
    plan,
    optimizationFacts: {
      ...facts,
      deadHomes: reference.checked.deadHomes,
      unreadBytes: reference.checked.unreadBytes ?? new Set<string>(),
    },
  });
  if (result.kind !== "complete") throw new Error(`Register recipe did not close: ${result.kind}`);
  return result.value;
}

it.each(["x-first", "y-first"] as const)(
  "should retain known entry clocks for the compact %s counter candidate",
  (policy) => {
    const result = candidate(policy, "compact-unrolled");
    const program = result.shared.layout.program;
    expect(program.functions.flatMap((fn) => fn.fixedCounterProofs ?? [])).toHaveLength(1);
    expect(deriveEntryPathCycles(program)).toEqual({ kind: "range", minimum: 246, maximum: 248 });
    expect(result.cost.programBytes).toBe(119);
  },
);

it.each(["x-first", "y-first"] as const)(
  "should retain known clocks for the looped-startup %s candidate",
  (policy) => {
    const result = candidate(policy, "compact-looped");
    // With no borrowed BASIC bytes, both compact startup spellings coincide.
    expect(deriveEntryPathCycles(result.shared.layout.program)).toEqual({
      kind: "range",
      minimum: 246,
      maximum: 248,
    });
    expect(result.cost.programBytes).toBe(119);
  },
);

it("should also retain the existing memory-byte counter proof", () => {
  const { candidate: result } = effectFixture(SOURCE, "size", false, "low-byte");
  expect(
    result.shared.layout.program.functions.flatMap(
      (fn) => fn.fixedCounterProofs?.map((proof) => proof.representation) ?? [],
    ),
  ).toEqual(["low-byte"]);
  expect(deriveEntryPathCycles(result.shared.layout.program).kind).not.toBe("unknown");
});

it.each(["initializer", "comparison", "missing exit alias"] as const)(
  "should still reject a damaged physical %s premise",
  (fault) => {
    const result = candidate("x-first", "compact-unrolled");
    const program = result.shared.layout.program;
    const owner = program.functions.find((fn) => fn.fixedCounterProofs?.length === 1)!;
    const proof = owner.fixedCounterProofs![0]!;
    const mapping = new Map(owner.observerBlocks);
    const exit = mapping.get(proof.loop.exit)?.[0];
    if (!exit || !owner.blocks.some((block) => block.label === exit))
      throw new Error("Expected the retained physical exit alias");
    const changed = {
      ...program,
      functions: program.functions.map((fn) =>
        fn !== owner
          ? fn
          : {
              ...fn,
              blocks: fn.blocks
                .filter((block) => fault !== "missing exit alias" || block.label !== exit)
                .map((block) => ({
                  ...block,
                  instructions: block.instructions.map((i) => {
                    if (
                      fault === "initializer" &&
                      i.opcode === "ldx" &&
                      i.operand?.kind === "immediate"
                    )
                      return { ...i, operand: { ...i.operand, value: 1 } };
                    if (
                      fault === "comparison" &&
                      i.opcode === "cpx" &&
                      i.operand?.kind === "immediate"
                    )
                      return { ...i, operand: { ...i.operand, value: 9 } };
                    return i;
                  }),
                })),
            },
      ),
    };
    expect(deriveEntryPathCycles(changed)).toEqual({ kind: "unknown" });
  },
);
