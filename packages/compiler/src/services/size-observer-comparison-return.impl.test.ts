import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { deriveBooleanExitFacts } from "../machine/boolean-exit-facts.js";
import type { MachineFunction } from "../machine/machine-types.js";
import { comparisonTailEdgesMatch } from "./size-observer-comparison-return.js";
import { closeSizeCandidate, sizeSelectionPlans } from "./size-selection.js";

it("proves the exact predicate operands and routes before admitting canonical Boolean exits", () => {
  const { checked, reference } = effectFixture(`module Game;
    place(at: $3300) let guard: boolean;
    place(at: $3200) let result: boolean;
    function chain(): boolean {
      return guard && (peek($3301) == 29) && (peek($3302) == 20);
    }
    function main(): void { while (true) { result = chain(); } }`);
  const source = checked.program.semantic.functions.find((fn) => fn.name === "Game.chain");
  const plan = sizeSelectionPlans({ checked }).find(
    ({ nonLoopBundle, loopPolicy, startupPolicy }) =>
      nonLoopBundle === "direct" && loopPolicy === "original" && startupPolicy === "full",
  );
  if (source === undefined || plan === undefined) throw new Error("Missing checked return fixture");
  const closed = closeSizeCandidate({
    checked,
    reference,
    plan: { ...plan, sourceFacts: { ...plan.sourceFacts, comparisonTailReturns: [source] } },
  });
  if (closed.kind !== "complete") throw new Error(JSON.stringify(closed));
  const machine = closed.value.shared.layout.program.functions.find(
    (fn) => fn.sourceFunction === source.id,
  );
  const entry = machine?.blocks[0];
  const edge = entry?.terminator;
  if (
    machine === undefined ||
    entry === undefined ||
    edge?.kind !== "branch" ||
    (edge.opcode !== "beq" && edge.opcode !== "bne")
  )
    throw new Error("Expected an ordinary zero-test guard");
  const intervals = closed.value.shared.layout.intervals;
  const inverted: MachineFunction = {
    ...machine,
    blocks: [
      { ...entry, terminator: { ...edge, opcode: edge.opcode === "beq" ? "bne" : "beq" } },
      ...machine.blocks.slice(1),
    ],
  };
  expect(comparisonTailEdgesMatch(source, machine, intervals)).toBe(true);
  expect(deriveBooleanExitFacts(inverted)).not.toBeNull();
  expect(comparisonTailEdgesMatch(source, inverted, intervals)).toBe(false);

  const load = entry.instructions.at(-1);
  if (load?.opcode !== "lda") throw new Error("Expected the guard load before its branch");
  const wrongGuard: MachineFunction = {
    ...machine,
    blocks: [
      {
        ...entry,
        instructions: [
          ...entry.instructions.slice(0, -1),
          { ...load, operand: { kind: "absolute", value: 0x3200 } },
        ],
      },
      ...machine.blocks.slice(1),
    ],
  };
  expect(deriveBooleanExitFacts(wrongGuard)).not.toBeNull();
  expect.soft(comparisonTailEdgesMatch(source, wrongGuard, intervals)).toBe(false);

  // An absolute LDX reads the same byte in the same cycles but does not put it
  // in A for the following comparison.
  const wrongRegister: MachineFunction = {
    ...machine,
    blocks: machine.blocks.map((block) => ({
      ...block,
      instructions: block.instructions.map((instruction) =>
        instruction.opcode === "lda" &&
        instruction.operand?.kind === "absolute" &&
        instruction.operand.value === 0x3301
          ? {
              ...instruction,
              opcode: "ldx",
              defines: { ...instruction.defines, registers: ["x"] },
            }
          : instruction,
      ),
    })),
  };
  expect(deriveBooleanExitFacts(wrongRegister)).not.toBeNull();
  expect.soft(comparisonTailEdgesMatch(source, wrongRegister, intervals)).toBe(false);

  // A stale program identity represents an invariant failure, not a bad fit.
  const stale = closeSizeCandidate({
    checked,
    reference,
    plan: {
      ...plan,
      sourceFacts: {
        ...plan.sourceFacts,
        comparisonTailReturns: [source],
        program: {
          ...checked.program,
          semantic: {
            ...checked.program.semantic,
            functions: [...checked.program.semantic.functions],
          },
        },
      },
    },
  });
  expect.soft(stale.kind).toBe("failure");
});
