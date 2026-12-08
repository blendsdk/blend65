import { machineCost, machineInstruction, machineState } from "./lower-control.js";
import type { MachineBlock, MachineInstruction, MachineTerminator } from "./machine-types.js";
import type { InputGuardShape } from "./input-guard-shape.js";
import type { CpuFacts } from "../target/nmos6510.js";
import type { SourceSpan } from "../project/types.js";
import { isDeepStrictEqual } from "node:util";

/** Source block reusable for the true arm, newly positioned after the call. */
export function supportTrueLabel(shape: InputGuardShape): string {
  return `${shape.captureBlock.id}.boolean.support.true`;
}

/** Retain the checked call and capture, then lower the pure direction guards in place. */
export function lowerInputGuardDelivery(
  shape: InputGuardShape,
  blocks: readonly MachineBlock[],
  cpu: CpuFacts,
): readonly MachineBlock[] | undefined {
  const { entry, captureBlock, bypass, leftGuard, rightGuard } = shape;
  const byLabel = new Map(blocks.map((block) => [block.label, block]));
  const start = byLabel.get(entry.id);
  const captured = byLabel.get(captureBlock.id);
  const test = byLabel.get(leftGuard.test.id);
  const leftBound = byLabel.get(leftGuard.bound.id);
  const rightBound = byLabel.get(rightGuard.bound.id);
  const leftUpdate = byLabel.get(leftGuard.update.id);
  const rightUpdate = byLabel.get(rightGuard.update.id);
  if (
    start === undefined ||
    captured === undefined ||
    test === undefined ||
    leftBound === undefined ||
    rightBound === undefined ||
    leftUpdate === undefined ||
    rightUpdate === undefined ||
    start.instructions.length !== 1 ||
    start.instructions[0]?.opcode !== "lda" ||
    start.terminator.kind !== "branch" ||
    start.terminator.opcode !== "beq" ||
    start.terminator.target !== captureBlock.id ||
    start.terminator.fallthrough !== bypass.id
  )
    return;

  const [captureRead, captureWrite] = captured.instructions;
  const callIndex = captured.instructions.findIndex(
    (instruction) => instruction.opcode === "jsr" && instruction.source === shape.call.span,
  );
  const captureReload = captured.instructions[callIndex + 2];
  if (
    callIndex !== 6 ||
    captureRead?.opcode !== "lda" ||
    captureRead.source !== shape.capture.span ||
    captureWrite?.opcode !== "sta" ||
    captureWrite.operand?.kind !== "storage" ||
    captureReload?.opcode !== "lda" ||
    !isDeepStrictEqual(captureReload.operand, captureWrite.operand)
  )
    return;

  const [mergeLoad, support, sample] = test.instructions;
  const rightSample = test.instructions.find(
    ({ opcode, source }) => opcode === "lda" && source === shape.right.span,
  );
  const last = test.instructions.at(-1);
  if (
    mergeLoad?.opcode !== "lda" ||
    support?.opcode !== "sta" ||
    support.source !== shape.supportStore.span ||
    support.operand?.kind !== "storage" ||
    sample?.opcode !== "lda" ||
    sample.source !== shape.left.span ||
    sample.operand?.kind !== "storage" ||
    rightSample === undefined ||
    !isDeepStrictEqual(sample.operand, rightSample.operand) ||
    last?.opcode !== "lda"
  )
    return;
  const lastRemoved = test.instructions.findLastIndex(
    ({ source }) => source === shape.rightStore.span,
  );
  if (lastRemoved < 3 || lastRemoved >= test.instructions.length - 1) return;
  const retained = test.instructions.slice(lastRemoved + 1, -1);

  const [leftValue, setCarry, subtract, leftStore] = leftUpdate.instructions;
  const [rightValue, clearCarry, add, rightStore] = rightUpdate.instructions;
  if (
    leftUpdate.instructions.length !== 4 ||
    rightUpdate.instructions.length !== 4 ||
    leftValue?.opcode !== "lda" ||
    rightValue?.opcode !== "lda" ||
    setCarry?.opcode !== "sec" ||
    clearCarry?.opcode !== "clc" ||
    subtract?.opcode !== "sbc" ||
    add?.opcode !== "adc" ||
    subtract.operand?.kind !== "immediate" ||
    subtract.operand.value !== 1 ||
    add.operand?.kind !== "immediate" ||
    add.operand.value !== 1 ||
    leftStore?.opcode !== "sta" ||
    rightStore?.opcode !== "sta" ||
    !isDeepStrictEqual(leftValue.operand, leftStore.operand) ||
    !isDeepStrictEqual(rightValue.operand, rightStore.operand) ||
    !isDeepStrictEqual(leftValue.operand, rightValue.operand)
  )
    return;

  const immediate = (opcode: string, value: number, source: SourceSpan | null) =>
    machineInstruction(cpu, opcode, "immediate", { kind: "immediate", value }, [], source);
  const jump = (target: string): MachineTerminator => ({
    kind: "jump",
    opcode: "jmp",
    target,
    cost: machineCost(cpu, "jmp", "absolute"),
  });
  const branch = (opcode: string, target: string, fallthrough: string, flag: "z" | "c") =>
    ({
      kind: "branch",
      opcode,
      target,
      fallthrough,
      uses: machineState([], [flag]),
      cost: machineCost(cpu, opcode, "relative"),
    }) as const;
  const replaced = new Map<string, MachineBlock>();
  const replace = (
    label: string,
    instructions: readonly MachineInstruction[],
    terminator: MachineTerminator,
  ) => replaced.set(label, { label, instructions: Object.freeze(instructions), terminator });
  const next = rightGuard.next.id;
  const trueLabel = supportTrueLabel(shape);
  replace(start.label, start.instructions, branch("bne", bypass.id, captured.label, "z"));
  const cmpCapture = machineInstruction(
    cpu,
    "cmp",
    captureReload.mode,
    captureReload.operand,
    captureReload.memory,
    shape.compare.span,
  );
  replace(
    captured.label,
    [...captured.instructions.slice(0, callIndex + 1), cmpCapture],
    branch("bne", bypass.id, trueLabel, "z"),
  );
  // Both arms deliver the value at the original store. In particular, its
  // home is not written early while the callee and its parameters are live.
  replace(
    trueLabel,
    [immediate("lda", 1, support.source)],
    branch("bne", test.label, bypass.id, "z"),
  );
  replace(bypass.id, [immediate("lda", 0, support.source)], jump(test.label));
  replace(
    test.label,
    [
      support,
      ...retained,
      sample,
      immediate("and", 12, sample.source),
      immediate("cmp", 8, sample.source),
    ],
    branch("bne", rightGuard.test.id, leftBound.label, "z"),
  );
  // Both comparisons preserve A. A successful left/right bound also sets
  // exactly the carry that subtracting/adding one needs on its own edge.
  replace(
    leftBound.label,
    [leftValue, immediate("cmp", leftGuard.limit + 1, leftBound.instructions[0]?.source ?? null)],
    branch("bcc", next, leftUpdate.label, "c"),
  );
  replace(leftUpdate.label, [subtract, leftStore], jump(next));
  replace(
    rightGuard.test.id,
    [immediate("cmp", 4, rightSample.source)],
    branch("bne", next, rightBound.label, "z"),
  );
  replace(
    rightBound.label,
    [rightValue, immediate("cmp", rightGuard.limit, rightBound.instructions[0]?.source ?? null)],
    branch("bcs", next, rightUpdate.label, "c"),
  );
  replace(rightUpdate.label, [add, rightStore], jump(next));
  for (const guard of [leftGuard, rightGuard]) {
    replace(guard.bypass.id, [], jump(next));
    replace(guard.opposite.id, [], jump(guard.bound.id));
  }
  if ([...replaced.keys()].some((label) => label !== trueLabel && !byLabel.has(label))) return;
  return Object.freeze(
    blocks.flatMap((block) =>
      block === captured
        ? [replaced.get(block.label)!, replaced.get(trueLabel)!]
        : [replaced.get(block.label) ?? block],
    ),
  );
}
