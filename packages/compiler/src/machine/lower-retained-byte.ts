import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { rawMayObserve } from "../semantic/aggregate-place-proof.js";
import type { MemoryWriteOperation, SemanticFunction } from "../semantic/operations.js";
import {
  hasNoAsynchronousInterleaving,
  hasUnobservedByteCapture,
} from "./byte-capture-observers.js";
import type { FunctionLoweringState } from "./lower-state.js";
import type { MachineBlock, MachineFunction, MachineInstruction } from "./machine-types.js";

/** Match a single original bus operation and return its exact unconditional address. */
function fixedByteAccess(
  instruction: MachineInstruction,
  kind: "read" | "write",
): number | undefined {
  const [effect] = instruction.memory;
  const operand = instruction.operand;
  if (
    instruction.opcode === (kind === "read" ? "lda" : "sta") &&
    instruction.mode === "absolute" &&
    operand?.kind === "absolute" &&
    instruction.memory.length === 1 &&
    effect?.kind === kind &&
    effect.width === 1 &&
    effect.volatile &&
    effect.order === 0 &&
    effect.address.kind === "absolute" &&
    effect.address.value === operand.value
  )
    return operand.value;
  return undefined;
}

/** Retain the original bus effect and renumber its fixed sequence after dropping the reload. */
function retainWrite(
  instruction: MachineInstruction,
  reload: MachineInstruction,
  operation: MemoryWriteOperation,
): MachineInstruction | undefined {
  const [setup] = reload.observerOrigins ?? [];
  const [write] = instruction.observerOrigins ?? [];
  if (
    reload.observerOrigins?.length !== 1 ||
    instruction.observerOrigins?.length !== 1 ||
    setup?.kind !== "raw" ||
    write?.kind !== "raw" ||
    setup.operation !== operation ||
    write.operation !== operation ||
    setup.recipe !== "raw-fixed" ||
    write.recipe !== "raw-fixed" ||
    setup.position !== 0 ||
    write.position !== 1 ||
    setup.length !== 2 ||
    write.length !== 2 ||
    setup.byte !== null ||
    write.byte !== 0
  )
    return undefined;
  return Object.freeze({
    ...instruction,
    observerOrigins: Object.freeze([Object.freeze({ ...write, position: 0, length: 1 })]),
  });
}

/**
 * Keep an entry function's fixed byte sample in A through two screen RAM writes.
 *
 * Require the entire source and machine window. The private byte has no address
 * uses, both writes are disjoint from all possible homes, and the shared capture
 * proof excludes other observers and source writes to firmware state. LDA and both STAs remain in
 * order. STA preserves A and flags, so both omitted reloads would only repeat
 * the same A, N and Z. The allocated home is retained and independently marked
 * as register-backed for debug; no allocation or candidate observer rule changes.
 */
export function selectRetainedByteCapture(
  blocks: readonly MachineBlock[],
  { input, interruptDepth }: Pick<FunctionLoweringState, "input" | "interruptDepth">,
  source: SemanticFunction | undefined,
): {
  readonly block: MachineBlock;
  readonly capture: NonNullable<MachineFunction["retainedByteCapture"]>;
} | null {
  if (
    input.optimizationFacts?.mode !== "size" ||
    input.profile.machine.ownership !== "cooperative" ||
    input.profile.packager.id !== "cbm-prg" ||
    interruptDepth.domain !== "main" ||
    source === undefined ||
    source.id !== input.program.semantic.main ||
    source.blocks.length !== 1 ||
    blocks.length !== 1
  )
    return null;
  const block = blocks[0]!;
  const sourceBlock = source.blocks[0]!;
  if (
    sourceBlock.terminator.kind !== "return" ||
    sourceBlock.terminator.value !== null ||
    sourceBlock.operations.length !== 8 ||
    block.terminator.kind !== "jump" ||
    block.terminator.target !== "startup.restore" ||
    block.instructions.length !== 6
  )
    return null;
  const [read, save, firstAddress, firstLoad, first, secondAddress, secondLoad, second] =
    sourceBlock.operations;
  if (
    read?.kind !== "platform" ||
    read.result === null ||
    save?.kind !== "store" ||
    save.type.kind !== "scalar" ||
    save.type.name !== "byte" ||
    save.place.path.length !== 0 ||
    save.value !== read.result ||
    firstAddress?.kind !== "constant" ||
    firstLoad?.kind !== "load" ||
    first?.kind !== "memory-write" ||
    secondAddress?.kind !== "constant" ||
    secondLoad?.kind !== "load" ||
    second?.kind !== "memory-write"
  )
    return null;
  const binding = save.place.root;
  const key = bindingIdentityKey(binding);
  const [load, home, reloadFirst, writeFirst, reloadSecond, writeSecond] = block.instructions;
  const requestId = `${bindingIdentityKey(source.id)}:local:${key}`;
  if (!load || !home || !reloadFirst || !writeFirst || !reloadSecond || !writeSecond) return null;
  const windows = [...input.profile.storage.ram, ...input.profile.storage.zeroPage];
  const readAddress = fixedByteAccess(load, "read");
  const expectedPort =
    read.capability === "c64.input.readJoystick1"
      ? input.profile.machine.joystick1
      : read.capability === "c64.input.readJoystick2"
        ? input.profile.machine.joystick2
        : undefined;
  if (
    load.source !== read.span ||
    home.source !== save.span ||
    home.observerOrigins !== undefined ||
    readAddress === undefined ||
    readAddress !== expectedPort ||
    rawMayObserve(BigInt(readAddress), 1, windows)
  )
    return null;
  const accesses = [
    { instruction: home, opcode: "sta" },
    { instruction: reloadFirst, opcode: "lda" },
    { instruction: reloadSecond, opcode: "lda" },
  ];
  if (
    !accesses.every(
      ({ instruction, opcode }) =>
        instruction.opcode === opcode &&
        instruction.mode === "storage" &&
        instruction.operand?.kind === "storage" &&
        instruction.operand.requestId === requestId &&
        instruction.operand.addressByte === undefined &&
        (instruction.operand.offset ?? 0) === 0 &&
        instruction.memory.length === 0,
    )
  )
    return null;
  const writes = [
    { address: firstAddress, use: firstLoad, operation: first, instruction: writeFirst },
    { address: secondAddress, use: secondLoad, operation: second, instruction: writeSecond },
  ];
  const { screenAddress, spritePointerBase } = input.profile.machine;
  if (
    !writes.every(
      ({ address, use, operation, instruction }) =>
        use.place.path.length === 0 &&
        bindingIdentityKey(use.place.root) === key &&
        operation.value === use.result &&
        operation.width === 1 &&
        operation.address === address.result &&
        instruction.source === operation.span &&
        typeof address.value === "bigint" &&
        address.value >= BigInt(screenAddress) &&
        address.value < BigInt(spritePointerBase) &&
        fixedByteAccess(instruction, "write") === Number(address.value) &&
        !rawMayObserve(address.value, 1, windows),
    ) ||
    !hasNoAsynchronousInterleaving(input, source) ||
    !hasUnobservedByteCapture(input, source, read)
  )
    return null;
  const firstWrite = retainWrite(writeFirst, reloadFirst, first);
  const secondWrite = retainWrite(writeSecond, reloadSecond, second);
  if (firstWrite === undefined || secondWrite === undefined) return null;
  return {
    block: Object.freeze({
      ...block,
      instructions: Object.freeze([load, firstWrite, secondWrite]),
    }),
    capture: Object.freeze({
      binding,
      block: block.label,
      spans: Object.freeze([read.span, first.span, second.span] as const),
    }),
  };
}
