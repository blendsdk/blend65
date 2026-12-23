import type { BinaryOperation, SemanticBlock, SemanticOperation } from "../semantic/operations.js";
import {
  machineCost,
  machineInstruction,
  machineState,
  modeForValue,
  operandForValue,
  type LoweredValue,
} from "./lower-control.js";
import type { MachineBlock, MachineInstruction, MachineTerminator } from "./machine-types.js";
import {
  appendLoadA,
  isSignedType,
  loweringFailure,
  retainMachineValue,
  requestStorage,
  storeA,
  type FunctionLoweringState,
  typeBytes,
} from "./lower-state.js";

/** Make one branch with its actual flag use and selected NMOS cost. */
function branch(
  opcode: "bcs" | "beq" | "bne",
  target: string,
  fallthrough: string,
  state: FunctionLoweringState,
): MachineTerminator {
  return Object.freeze({
    kind: "branch",
    opcode,
    target,
    fallthrough,
    uses: machineState([], [opcode === "bcs" ? "c" : "z"]),
    cost: machineCost(state.input.profile.cpu, opcode, "relative"),
  });
}

/** Select one bit shift in place, with signed right shifts taking the old sign into carry. */
function shiftOne(
  operation: BinaryOperation,
  result: LoweredValue,
  width: number,
  state: FunctionLoweringState,
): readonly MachineInstruction[] {
  const cpu = state.input.profile.cpu;
  const source = operation.span;
  const instruction = (opcode: string, mode: string, offset: number) =>
    machineInstruction(cpu, opcode, mode, operandForValue(result, offset), [], source);
  if (operation.operator === "<<") {
    return width === 1
      ? Object.freeze([instruction("asl", "storage", 0)])
      : Object.freeze([instruction("asl", "storage", 0), instruction("rol", "storage", 1)]);
  }
  const high = width - 1;
  const instructions: MachineInstruction[] = [];
  if (isSignedType(operation.type)) {
    appendLoadA(instructions, result, high, state, source);
    instructions.push(
      machineInstruction(
        cpu,
        "cmp",
        "immediate",
        Object.freeze({ kind: "immediate", value: 0x80 }),
        [],
        source,
      ),
      instruction("ror", "storage", high),
    );
  } else {
    instructions.push(instruction("lsr", "storage", high));
  }
  if (width === 2) instructions.push(instruction("ror", "storage", 0));
  return Object.freeze(instructions);
}

/** Build a saturated fixed-width result without repeating a potentially huge shift count. */
function saturatedShift(
  operation: BinaryOperation,
  result: LoweredValue,
  width: number,
  state: FunctionLoweringState,
): readonly MachineInstruction[] {
  const instructions: MachineInstruction[] = [];
  if (operation.operator === ">>" && isSignedType(operation.type)) {
    appendLoadA(instructions, result, width - 1, state, operation.span);
    instructions.push(
      machineInstruction(
        state.input.profile.cpu,
        "cmp",
        "immediate",
        Object.freeze({ kind: "immediate", value: 0x80 }),
        [],
        operation.span,
      ),
      machineInstruction(
        state.input.profile.cpu,
        "lda",
        "immediate",
        Object.freeze({ kind: "immediate", value: 0 }),
        [],
        operation.span,
      ),
      machineInstruction(
        state.input.profile.cpu,
        "sbc",
        "immediate",
        Object.freeze({ kind: "immediate", value: 0 }),
        [],
        operation.span,
      ),
      machineInstruction(
        state.input.profile.cpu,
        "eor",
        "immediate",
        Object.freeze({ kind: "immediate", value: 0xff }),
        [],
        operation.span,
      ),
    );
  } else {
    instructions.push(
      machineInstruction(
        state.input.profile.cpu,
        "lda",
        "immediate",
        Object.freeze({ kind: "immediate", value: 0 }),
        [],
        operation.span,
      ),
    );
  }
  for (let offset = 0; offset < width; offset += 1) {
    instructions.push(storeA(result, offset, state, operation.span));
  }
  return Object.freeze(instructions);
}

/** Lower a runtime-count shift into a bounded loop and a direct saturation path. */
export function lowerVariableShift(
  operation: BinaryOperation,
  state: FunctionLoweringState,
  entryLabel: string,
  prefix: readonly MachineInstruction[],
  ordinal: number,
): {
  readonly blocks: readonly MachineBlock[];
  readonly continuation: string;
  readonly continuationInstructions: readonly MachineInstruction[];
} {
  const left = state.values.get(operation.left);
  const right = state.values.get(operation.right);
  if (
    left === undefined ||
    right === undefined ||
    left.kind === "condition" ||
    right.kind === "condition"
  ) {
    throw loweringFailure("Variable shift operands were not retained", operation.span);
  }
  const width = typeBytes(operation.type);
  if (width !== 1 && width !== 2)
    throw loweringFailure("Variable shift needs a byte or word", operation.span);
  const source = operation.span;
  const cpu = state.input.profile.cpu;
  const stem = `${entryLabel}.shift.${ordinal}`;
  const lowLabel = `${stem}.low`;
  const zeroLabel = `${stem}.zero`;
  const loopLabel = `${stem}.loop`;
  const saturationLabel = `${stem}.saturated`;
  const continuation = `${stem}.continue`;
  if (width === 1 && (right.bytes === 1 || right.kind !== "register")) {
    const maximum = state.ordinalBounds?.get(operation.right);
    // This fact bounds the complete count, including a word's high byte.
    // Without it, preserve both full-count saturation tests and the fill path.
    const boundedCount = maximum !== undefined && maximum >= 0n && maximum < 8n;
    const countLow = right.kind === "zero-extended" ? right.low : right;
    // Only private homes can swap these reads. Loading X last owns a fresh
    // count-zero flag; labels or live registers keep the conservative order.
    // Loading the value first and the count last leaves X holding the count and
    // its fresh N/Z for the zero gate. An immediate or addressable value load
    // does not touch X; a live count register would need TAX and clobber A.
    const freshCountZero = boundedCount && countLow.kind !== "register";
    const result: LoweredValue = Object.freeze({
      kind: "register",
      registers: "a",
      bytes: 1,
      signed: isSignedType(operation.type),
    });
    const entryInstructions = [...prefix];
    const lowInstructions: MachineInstruction[] = [];
    if (right.bytes === 2 && !boundedCount) {
      entryInstructions.push(
        machineInstruction(
          cpu,
          "ldy",
          modeForValue(right, 1),
          operandForValue(right, 1),
          [],
          source,
        ),
      );
      lowInstructions.push(
        machineInstruction(
          cpu,
          "ldx",
          modeForValue(right, 0),
          operandForValue(right, 0),
          [],
          source,
        ),
      );
      appendLoadA(lowInstructions, left, 0, state, source);
    } else if (countLow.kind === "register" && countLow.registers === "x") {
      // The count was read straight into X at its own source position. Every
      // zero test below compares X explicitly, so only the value load remains.
      appendLoadA(entryInstructions, left, 0, state, source);
    } else {
      if (freshCountZero) appendLoadA(entryInstructions, left, 0, state, source);
      const countLoad = machineInstruction(
        cpu,
        countLow.kind === "register" ? "tax" : "ldx",
        countLow.kind === "register" ? "implied" : modeForValue(countLow, 0),
        countLow.kind === "register" ? null : operandForValue(countLow, 0),
        [],
        source,
      );
      // The zero gate below consumes this load's N/Z at this position. Do not
      // let the size cleanup fold it to an earlier TAX/TYA at the storing site.
      entryInstructions.push(
        countLow.kind === "register"
          ? countLoad
          : Object.freeze({ ...countLoad, noReloadFold: true }),
      );
      if (!freshCountZero) appendLoadA(entryInstructions, left, 0, state, source);
    }
    if (!boundedCount)
      lowInstructions.push(
        machineInstruction(
          cpu,
          "cpx",
          "immediate",
          Object.freeze({ kind: "immediate", value: 8 }),
          [],
          source,
        ),
      );
    const shifted =
      operation.operator === "<<"
        ? [machineInstruction(cpu, "asl", "accumulator", null, [], source)]
        : isSignedType(operation.type)
          ? [
              machineInstruction(
                cpu,
                "cmp",
                "immediate",
                Object.freeze({ kind: "immediate", value: 0x80 }),
                [],
                source,
              ),
              machineInstruction(cpu, "ror", "accumulator", null, [], source),
            ]
          : [machineInstruction(cpu, "lsr", "accumulator", null, [], source)];
    const saturated: MachineInstruction[] = [];
    if (!boundedCount && operation.operator === ">>" && isSignedType(operation.type)) {
      if (right.bytes === 2) appendLoadA(saturated, left, 0, state, source);
      saturated.push(
        machineInstruction(
          cpu,
          "cmp",
          "immediate",
          Object.freeze({ kind: "immediate", value: 0x80 }),
          [],
          source,
        ),
        machineInstruction(
          cpu,
          "lda",
          "immediate",
          Object.freeze({ kind: "immediate", value: 0 }),
          [],
          source,
        ),
        machineInstruction(
          cpu,
          "sbc",
          "immediate",
          Object.freeze({ kind: "immediate", value: 0 }),
          [],
          source,
        ),
        machineInstruction(
          cpu,
          "eor",
          "immediate",
          Object.freeze({ kind: "immediate", value: 0xff }),
          [],
          source,
        ),
      );
    } else if (!boundedCount) {
      saturated.push(
        machineInstruction(
          cpu,
          "lda",
          "immediate",
          Object.freeze({ kind: "immediate", value: 0 }),
          [],
          source,
        ),
      );
    }
    const retained = retainMachineValue(
      operation.result,
      result,
      [],
      operation.type,
      source,
      state,
    );
    state.values.set(operation.result, retained.value);
    return Object.freeze({
      blocks: Object.freeze([
        Object.freeze({
          label: entryLabel,
          instructions: Object.freeze(entryInstructions),
          terminator:
            right.bytes === 2 && !boundedCount
              ? branch("bne", saturationLabel, lowLabel, state)
              : Object.freeze({ kind: "fallthrough", target: lowLabel }),
        }),
        Object.freeze({
          label: lowLabel,
          instructions: Object.freeze(lowInstructions),
          terminator: boundedCount
            ? Object.freeze({ kind: "fallthrough", target: zeroLabel })
            : branch("bcs", saturationLabel, zeroLabel, state),
        }),
        Object.freeze({
          label: zeroLabel,
          instructions: Object.freeze(
            freshCountZero
              ? []
              : [
                  machineInstruction(
                    cpu,
                    "cpx",
                    "immediate",
                    Object.freeze({ kind: "immediate", value: 0 }),
                    [],
                    source,
                  ),
                ],
          ),
          terminator: branch("beq", continuation, loopLabel, state),
        }),
        Object.freeze({
          label: loopLabel,
          instructions: Object.freeze([
            ...shifted,
            machineInstruction(cpu, "dex", "implied", null, [], source),
          ]),
          terminator: branch("bne", loopLabel, continuation, state),
        }),
        ...(!boundedCount
          ? [
              Object.freeze({
                label: saturationLabel,
                instructions: Object.freeze(saturated),
                terminator: Object.freeze({
                  kind: "jump" as const,
                  opcode: "jmp" as const,
                  target: continuation,
                  cost: machineCost(cpu, "jmp", "absolute"),
                }),
              }),
            ]
          : []),
      ]),
      continuation,
      continuationInstructions: retained.instructions,
    });
  }
  const request = requestStorage(
    state,
    `variable-shift:${operation.result}`,
    "temporary",
    width,
    "ram",
    source,
    "Retain a runtime-count shifted value",
    operation.type,
  );
  const result: LoweredValue = Object.freeze({
    kind: "storage",
    requestId: request.id,
    bytes: width,
    signed: isSignedType(operation.type),
  });
  state.values.set(operation.result, result);
  const entryInstructions = [...prefix];
  let count = right;
  if (right.kind === "register") {
    const countRequest = requestStorage(
      state,
      `variable-shift-count:${operation.result}`,
      "temporary",
      right.bytes,
      "ram",
      source,
      "Preserve a register shift count",
    );
    count = Object.freeze({
      kind: "storage",
      requestId: countRequest.id,
      bytes: right.bytes,
      signed: false,
    });
    for (let offset = 0; offset < right.bytes; offset += 1) {
      appendLoadA(entryInstructions, right, offset, state, source);
      entryInstructions.push(storeA(count, offset, state, source));
    }
  }
  for (let offset = 0; offset < width; offset += 1) {
    appendLoadA(entryInstructions, left, offset, state, source);
    entryInstructions.push(storeA(result, offset, state, source));
  }
  const blocks: MachineBlock[] = [];
  if (count.bytes === 2) {
    appendLoadA(entryInstructions, count, 1, state, source);
    blocks.push(
      Object.freeze({
        label: entryLabel,
        instructions: Object.freeze(entryInstructions),
        terminator: branch("bne", saturationLabel, lowLabel, state),
      }),
    );
  } else {
    blocks.push(
      Object.freeze({
        label: entryLabel,
        instructions: Object.freeze(entryInstructions),
        terminator: Object.freeze({ kind: "fallthrough", target: lowLabel }),
      }),
    );
  }
  blocks.push(
    Object.freeze({
      label: lowLabel,
      instructions: Object.freeze([
        machineInstruction(
          cpu,
          "ldx",
          modeForValue(count, 0),
          operandForValue(count, 0),
          [],
          source,
        ),
        machineInstruction(
          cpu,
          "cpx",
          "immediate",
          Object.freeze({ kind: "immediate", value: width * 8 }),
          [],
          source,
        ),
      ]),
      terminator: branch("bcs", saturationLabel, zeroLabel, state),
    }),
    Object.freeze({
      label: zeroLabel,
      instructions: Object.freeze([
        machineInstruction(
          cpu,
          "cpx",
          "immediate",
          Object.freeze({ kind: "immediate", value: 0 }),
          [],
          source,
        ),
      ]),
      terminator: branch("beq", continuation, loopLabel, state),
    }),
    Object.freeze({
      label: loopLabel,
      instructions: Object.freeze([
        ...shiftOne(operation, result, width, state),
        machineInstruction(cpu, "dex", "implied", null, [], source),
      ]),
      terminator: branch("bne", loopLabel, continuation, state),
    }),
    Object.freeze({
      label: saturationLabel,
      instructions: saturatedShift(operation, result, width, state),
      terminator: Object.freeze({
        kind: "jump",
        opcode: "jmp",
        target: continuation,
        cost: machineCost(cpu, "jmp", "absolute"),
      }),
    }),
  );
  return Object.freeze({
    blocks: Object.freeze(blocks),
    continuation,
    continuationInstructions: Object.freeze([]),
  });
}

/** The parts of the lowering context through which X can already be in use. */
export interface XOccupancy {
  /** X holds a stack-pointer copy for stack-retained locals. */
  readonly stackXValid: boolean;
  /** Pushed bytes that later stack accesses address through X. */
  readonly stackDepth: number;
  /** Every value lowered so far and where it is held. */
  readonly values: ReadonlyMap<string, LoweredValue>;
}

/** Whether a lowered value is held, wholly or in part, in X. */
function heldInX(value: LoweredValue): boolean {
  if (value.kind === "zero-extended") return heldInX(value.low);
  return value.kind === "register" && value.registers.includes("x");
}

/**
 * Whether loading the count into X at its read would destroy something the shift needs.
 *
 * Every variable byte shift loads its count into X and counts it down, so no
 * value held in X survives the shift on either path. Loading the count at its
 * read only moves that X write ahead of the load of the shifted value. That is
 * unsafe when the shifted value itself sits in X, when it is unknown here, or
 * when stack-retained locals address the stack through X. Each keeps the
 * ordinary path, which reads the count through A. A loop counter kept in X
 * needs no test here: the loop's own check rejects any instruction inside the
 * loop that writes X, and both paths write it.
 * @param state The parts of the lowering context that can hold X.
 * @param shifted The semantic value the shift moves.
 * @returns True when the count must not be loaded straight into X.
 * @example if (shifted !== undefined && !xMayBeHeld(state, shifted)) { ... }
 */
export function xMayBeHeld(state: XOccupancy, shifted: string): boolean {
  if (state.stackXValid || state.stackDepth > 0) return true;
  const value = state.values.get(shifted);
  return value === undefined || heldInX(value);
}

/**
 * Select volatile byte reads that load straight into X as the count of the next variable shift.
 *
 * A byte shift keeps its count in X. A count read from a fixed address would
 * otherwise go through A into a private home and back into X. Reading it with
 * one LDX at its own source position keeps the single bus access exactly where
 * the source performs it, leaves A untouched, and needs no home. Only constants
 * may stand between the read and the shift, because they emit no code and so
 * cannot disturb X.
 * @param blocks Original blocks of the body being lowered.
 * @param singleUseValues Values read by exactly one operation.
 * @param optimized Whether this is an optimized build; the unoptimized build keeps its form.
 * @returns Each memory-read result to load into X, with the value its shift moves.
 * @example
 * // In `poke($C10A, value << peek($C101))` the read of $C101 becomes `LDX $C101`.
 * const counts = selectShiftCountsInX(main.blocks, singleUse, true);
 */
export function selectShiftCountsInX(
  blocks: readonly SemanticBlock[],
  singleUseValues: ReadonlySet<string>,
  optimized: boolean,
): ReadonlyMap<string, string> {
  const selected = new Map<string, string>();
  if (!optimized) return selected;
  const definitions = new Map<string, SemanticOperation>();
  for (const block of blocks)
    for (const operation of block.operations)
      if ("result" in operation && operation.result !== null)
        definitions.set(operation.result, operation);
  const emitsNothing = (operation: SemanticOperation): boolean =>
    operation.kind === "constant" ||
    (operation.kind === "convert" && definitions.get(operation.operand)?.kind === "constant");
  for (const block of blocks)
    for (const [index, read] of block.operations.entries()) {
      if (
        read.kind !== "memory-read" ||
        read.width !== 1 ||
        !singleUseValues.has(read.result) ||
        definitions.get(read.address)?.kind !== "constant"
      )
        continue;
      let next = index + 1;
      while (block.operations[next] !== undefined && emitsNothing(block.operations[next]!))
        next += 1;
      const shift = block.operations[next];
      if (
        shift?.kind === "binary" &&
        (shift.operator === "<<" || shift.operator === ">>") &&
        shift.right === read.result &&
        typeBytes(shift.type) === 1
      )
        selected.set(read.result, shift.left);
    }
  return selected;
}
