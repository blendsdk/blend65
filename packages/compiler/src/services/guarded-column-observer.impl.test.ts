import { beforeAll, expect, it } from "vitest";
import { roomSource } from "../../test-support/actor-publication-fixture.js";
import { spriteSuffixCostFixture } from "../../test-support/sprite-suffix-cost-fixture.js";
import { guardedSupportShape } from "../machine/guarded-support.js";
import { inputGuardShape } from "../machine/input-guard-shape.js";
import { machineCost, machineState } from "../machine/lower-control.js";
import type { MachineBlock } from "../machine/machine-types.js";
import {
  frameGuardContinuationCloses,
  validateInputGuardDelivery,
} from "./size-observer-input-guards.js";
import type { FinalObserverInput } from "./size-observers.js";

let input: FinalObserverInput;
let rightUpdate: string;
let rightBound: string;
let remember: string;
beforeAll(() => {
  const fixture = spriteSuffixCostFixture(roomSource);
  const successor = fixture.frameCandidate(
    ":guarded-column-updates:private-byte-arguments:guarded-support:sprite-between-bodies",
  );
  const shape = inputGuardShape(successor.plan.sourceFacts.inputGuardFunctions![0]!)!;
  rightUpdate = shape.rightGuard.update.id;
  rightBound = shape.rightGuard.bound.id;
  remember = guardedSupportShape(fixture.checked.program, shape)!.remember;
  input = {
    checked: fixture.checked,
    reference: fixture.reference,
    candidate: { lowered: successor.pipeline.lowered, shared: successor.shared },
  };
}, 120_000);

/** Alter one actual final block without changing the source or its proof facts. */
function changeBlock(
  label: string,
  edit: (block: MachineBlock) => MachineBlock,
): FinalObserverInput {
  const { candidate } = input;
  const { layout } = candidate.shared;
  const functions = layout.program.functions.map((fn) =>
    fn.blocks.some((block) => block.label === label)
      ? { ...fn, blocks: fn.blocks.map((block) => (block.label === label ? edit(block) : block)) }
      : fn,
  );
  const program = { ...layout.program, functions };
  return {
    ...input,
    candidate: { ...candidate, shared: { ...candidate.shared, layout: { ...layout, program } } },
  };
}

it("accepts both of the bounded resident updates in the placed candidate", () => {
  expect(validateInputGuardDelivery(input)).toBeNull();
});

it("refuses an increment of a different certified byte", () => {
  const wrongByte = changeBlock(rightUpdate, (block) => ({
    ...block,
    instructions: [{ ...block.instructions[0]!, operand: { kind: "absolute", value: 7 } }],
  }));
  expect(validateInputGuardDelivery(wrongByte)?.kind).toBe("rejected");
});

it("refuses an update without the matching resident proof", () => {
  const { candidate } = input;
  const { lowered } = candidate;
  const selection = lowered.program.storageSelection!;
  const facts = selection.sourceFacts;
  const sourceFacts = {
    ...facts,
    zeroPageResidents: facts.zeroPageResidents!.filter(({ address }) => address !== 6),
  };
  const program = { ...lowered.program, storageSelection: { ...selection, sourceFacts } };
  const unowned = { ...input, candidate: { ...candidate, lowered: { ...lowered, program } } };
  expect(validateInputGuardDelivery(unowned)?.kind).toBe("rejected");
});

it("refuses an increment reached without the matched original bound", () => {
  const wrongBound = changeBlock(rightBound, (block) => ({
    ...block,
    instructions: [
      block.instructions[0]!,
      { ...block.instructions[1]!, operand: { kind: "immediate", value: 30 } },
    ],
  }));
  expect(validateInputGuardDelivery(wrongBound)?.kind).toBe("rejected");
});

it("checks overflow status as well as the accumulator only for the memory form", () => {
  const modified = changeBlock(remember, (block) => {
    if (block.terminator.kind !== "branch") throw new Error("Missing remembered-fire continuation");
    return {
      ...block,
      terminator: {
        ...block.terminator,
        opcode: "bvc",
        uses: machineState([], ["v"]),
        cost: machineCost(input.checked.profile.cpu, "bvc", "relative"),
      },
    };
  });
  const program = modified.candidate.shared.layout.program;
  const resume = program.functions
    .flatMap(({ blocks }) => blocks)
    .find(({ label }) => label === remember)!;
  expect(frameGuardContinuationCloses(program, resume)).toBe(true);
  expect(frameGuardContinuationCloses(program, resume, true)).toBe(false);
  expect(validateInputGuardDelivery(modified)?.kind).toBe("rejected");
});

it("still refuses an accumulator use before the post-motion reload", () => {
  const modified = changeBlock(remember, (block) => {
    const instructions = [block.instructions[1]!, ...block.instructions];
    instructions[0] = {
      ...instructions[0]!,
      opcode: "sta",
      uses: machineState(["a"], []),
      defines: machineState([], []),
    };
    return { ...block, instructions };
  });
  const program = modified.candidate.shared.layout.program;
  const resume = program.functions
    .flatMap(({ blocks }) => blocks)
    .find(({ label }) => label === remember)!;
  expect(frameGuardContinuationCloses(program, resume, true)).toBe(false);
});
