import { describe, expect, it } from "vitest";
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
import { validateSelectedLoops } from "./size-observer-selected-loops.js";

const SOURCE = `module Game;
let answer: byte = 0;
function work(): void {
  for (let i: word = 0; i < 4; i += 1) { answer += byte(i); }
}
function main(): void { work(); }`;

/** Rebuild the optimized observer reference and close one actual register recipe without ranking. */
function closeAddition(policy: "x-first" | "y-first", boundsCheck: boolean) {
  const { checked: fixture } = effectFixture(SOURCE, "size", boundsCheck);
  const analyzed = analyzeProject(fixture.snapshot);
  if (analyzed.kind !== "complete") throw new Error("Missing checked source");
  const checked = {
    ...fixture,
    loopNesting: collectSourceLoopNesting(fixture.program, analyzed.program),
  };
  const facts = deriveOptimizationFacts({ checked, mode: "size" });
  const storage = closeCanonicalStorage(checked, facts);
  if (storage.kind !== "complete") throw new Error("Missing canonical storage");
  const reference = closeCanonicalReference(storage.value);
  if (reference.kind !== "feasible") throw new Error("Missing canonical reference");
  const plan = [...sizeSelectionPlans({ checked })].find(
    ({ nonLoopBundle, loopPolicy, startupPolicy }) =>
      nonLoopBundle === "closed" && loopPolicy === policy && startupPolicy === "compact-unrolled",
  );
  if (plan === undefined) throw new Error(`Missing ${policy} recipe`);
  const candidate = closeSizeCandidate({
    checked,
    reference,
    plan,
    optimizationFacts: {
      ...facts,
      deadHomes: reference.checked.deadHomes,
      unreadBytes: reference.checked.unreadBytes ?? new Set<string>(),
    },
  });
  if (candidate.kind === "failure") throw new Error(JSON.stringify(candidate.failure));
  if (candidate.kind === "rejected") throw new Error(candidate.reason);
  return {
    checked,
    reference,
    candidate: { lowered: candidate.value.pipeline.lowered, shared: candidate.value.shared },
  };
}

describe.each(["x-first", "y-first"] as const)("snapshot-free %s", (policy) => {
  it.each([true, false])("closes and binds the direct add with bounds=%s", (bounds) => {
    const { candidate } = closeAddition(policy, bounds);
    const work = candidate.shared.layout.program.functions.find(
      (fn) => fn.fixedCounterProofs?.length === 1,
    );
    const register = policy === "x-first" ? "x" : "y";
    expect(work?.fixedCounterProofs?.[0]).toMatchObject({
      representation: register,
      loop: { type: { kind: "scalar", name: "word" } },
    });
    expect(
      work?.blocks.flatMap(({ instructions }) => instructions.map(({ opcode }) => opcode)),
    ).toEqual([
      `ld${register}`,
      register === "x" ? "txa" : "tya",
      "clc",
      "adc",
      "sta",
      `in${register}`,
      `cp${register}`,
    ]);
    expect(candidate.shared.certificate.certificate.staticBytes).toEqual({ ram: 0, zeroPage: 0 });
  });
});

it("refuses a second use of the otherwise unused reference result home", () => {
  const input = closeAddition("x-first", true);
  const { reference } = input;
  const program = reference.checked.lowered.program;
  const request = reference.shared.certificate.inventory.requests.find(
    ({ value, bytes }) => bytes === 1 && value?.startsWith("retained-value:") === true,
  );
  expect(request).toBeDefined();
  const startup = {
    ...program.startup,
    blocks: program.startup.blocks.map((block, index) =>
      index === 0
        ? {
            ...block,
            instructions: [
              ...block.instructions,
              {
                ...block.instructions[0]!,
                operand: { kind: "storage" as const, requestId: request!.id },
              },
            ],
          }
        : block,
    ),
  };
  // The added symbolic use is outside the loop, where a body-only check would miss it.
  expect(
    validateSelectedLoops({
      ...input,
      reference: {
        ...reference,
        checked: {
          ...reference.checked,
          lowered: { ...reference.checked.lowered, program: { ...program, startup } },
        },
      },
    }),
  ).toMatchObject({
    kind: "rejected",
    reason: "Selected loop body, storage or lifetime correspondence is unresolved",
  });
});
