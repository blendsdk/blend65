import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { analyzeProject } from "../frontend/service.js";
import { deriveOptimizationFacts } from "../machine/optimization-facts.js";
import { collectSourceLoopNesting } from "../semantic/fixed-loop-facts.js";
import type { MachineBlock, MachineFunction } from "../machine/machine-types.js";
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
function closeAddition(policy: "x-first" | "y-first", boundsCheck: boolean, source = SOURCE) {
  const { checked: fixture } = effectFixture(source, "size", boundsCheck);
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
      "clc",
      register === "x" ? "txa" : "tya",
      "adc",
      "sta",
      `in${register}`,
      `cp${register}`,
    ]);
    expect(candidate.shared.certificate.certificate.staticBytes).toEqual({ ram: 0, zeroPage: 0 });
  });
});

it("keeps the existing body clear when a single trip has no repeat to save", () => {
  const { candidate } = closeAddition("x-first", true, SOURCE.replace("i < 4", "i < 1"));
  const work = candidate.shared.layout.program.functions.find(
    (fn) => fn.fixedCounterProofs?.length === 1,
  );
  expect(work?.blocks[0]?.instructions.map(({ opcode }) => opcode)).toEqual(["ldx"]);
  expect(
    work?.blocks
      .find(({ instructions }) => instructions[0]?.opcode === "txa")
      ?.instructions.map(({ opcode }) => opcode),
  ).toEqual(["txa", "clc", "adc", "sta"]);
});

/** Damage one placed edge or first-entry instruction after the genuine candidate is closed. */
function changeCarryIngress(
  input: ReturnType<typeof closeAddition>,
  role: "preheader" | "header" | "update",
  change: (block: MachineBlock) => MachineBlock,
) {
  const { candidate } = input;
  const program = candidate.shared.layout.program;
  const functions = program.functions.map((fn): MachineFunction => {
    const proof = fn.fixedCounterProofs?.[0];
    if (proof === undefined) return fn;
    const labels = new Map(fn.observerBlocks).get(proof.loop[role]);
    return {
      ...fn,
      blocks: fn.blocks.map((block) => (block.label === labels?.[0] ? change(block) : block)),
    };
  });
  return {
    ...input,
    candidate: {
      ...candidate,
      shared: {
        ...candidate.shared,
        layout: { ...candidate.shared.layout, program: { ...program, functions } },
      },
    },
  };
}

it("rejects a placed first entry carrying set carry instead of CLC", () => {
  const input = closeAddition("x-first", true);
  const changed = changeCarryIngress(input, "preheader", (block) => ({
    ...block,
    instructions: [block.instructions[0]!, { ...block.instructions[1]!, opcode: "sec" }],
  }));
  expect(validateSelectedLoops(changed)).toMatchObject({
    kind: "rejected",
    reason: "Selected loop binding or actual physical interference is unresolved",
  });
});

it("rejects a placed repeat that tests Z instead of clear carry", () => {
  const input = closeAddition("y-first", false);
  const changed = changeCarryIngress(input, "header", (block) => ({
    ...block,
    terminator:
      block.terminator.kind === "branch"
        ? { ...block.terminator, opcode: "bne", uses: { registers: [], flags: ["z"] } }
        : block.terminator,
  }));
  expect(validateSelectedLoops(changed)).toMatchObject({
    kind: "rejected",
    reason: "Selected loop needs exactly five unshared actual source blocks",
  });
});

it("rejects a placed extra entry from the update that bypasses the comparison", () => {
  const input = closeAddition("x-first", false);
  const changed = changeCarryIngress(input, "update", (block) => {
    const owner = input.candidate.shared.layout.program.functions.find(
      (fn) => fn.fixedCounterProofs?.length === 1,
    )!;
    const loop = owner.fixedCounterProofs![0]!.loop;
    const [target] = new Map(owner.observerBlocks).get(loop.body)!;
    return {
      ...block,
      terminator:
        block.terminator.kind === "jump" || block.terminator.kind === "fallthrough"
          ? { ...block.terminator, target: target! }
          : block.terminator,
    };
  });
  expect(validateSelectedLoops(changed)).toMatchObject({
    kind: "rejected",
    reason: "Selected loop needs exactly five unshared actual source blocks",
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
