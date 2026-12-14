import type { SemanticOperation } from "../semantic/operations.js";
import { machineInstruction, operandForValue } from "./lower-control.js";
import type { LoweredValue } from "./lower-control.js";
import { appendLoadA, isSignedType, loadA, requestStorage, storeA } from "./lower-state.js";
import type { FunctionLoweringState } from "./lower-state.js";
import type { MachineInstruction } from "./machine-types.js";

/**
 * An anonymous RAM temporary already contains a captured value. Reading it
 * again does not repeat the original source or volatile read. Named homes and
 * register values do not qualify for this reuse.
 */
function capturedLowByte(
  value: LoweredValue,
  state: FunctionLoweringState,
): Extract<LoweredValue, { readonly kind: "storage" }> | null {
  if (value.kind !== "zero-extended" || value.low.kind !== "storage") return null;
  const low = value.low;
  if ((low.offset ?? 0) !== 0) return null;
  const captured = state.requests.some(
    (request) =>
      request.id === low.requestId &&
      request.storageClass === "temporary" &&
      request.binding === null &&
      request.region === "ram" &&
      request.bytes === 1,
  );
  return captured ? low : null;
}

/**
 * Lower a wrapping word product by 320 as `(value << 8) + (value << 6)`.
 * The first term contributes only to the high result byte, so this needs one
 * byte add and no carry from the low result byte. One scratch byte holds the
 * shifted low byte, then the original low byte for the add. A widened byte
 * already captured in private RAM needs no scratch.
 */
export function lowerWordMultiplyBy320(
  operation: Extract<SemanticOperation, { readonly kind: "binary" }>,
  value: LoweredValue,
  state: FunctionLoweringState,
): { readonly instructions: readonly MachineInstruction[]; readonly result: LoweredValue } {
  const { span, type } = operation;
  const { cpu } = state.input.profile;
  const captured = capturedLowByte(value, state);
  let low = captured;
  if (low === null) {
    const scratch = requestStorage(
      state,
      `scale-lanes:${operation.result}`,
      "temporary",
      1,
      "ram",
      span,
      "Low byte used by the word product",
    );
    low = Object.freeze({ kind: "storage", requestId: scratch.id, bytes: 1 });
  }
  const lowOperand = operandForValue(low);
  const instructions: MachineInstruction[] = [];
  const lsr = machineInstruction(cpu, "lsr", "accumulator", null, [], span);
  const ror = machineInstruction(cpu, "ror", "accumulator", null, [], span);

  // Keep the original low byte in Y for the final pack and to restore it
  // after shifting through the scratch byte.
  appendLoadA(instructions, value, 0, state, span);
  instructions.push(machineInstruction(cpu, "tay", "implied", null, [], span));
  if (captured === null) instructions.push(storeA(low, 0, state, span));
  if (value.kind === "zero-extended") {
    instructions.push(lsr, lsr);
  } else {
    // Sample the original high byte once. Each LSR feeds one of its bits into
    // the shifted low byte. The second rotate can finish in A.
    appendLoadA(instructions, value, 1, state, span);
    instructions.push(
      lsr,
      machineInstruction(cpu, "ror", "storage", lowOperand, [], span),
      lsr,
      loadA(low, 0, state, span),
      ror,
      machineInstruction(cpu, "sty", "storage", lowOperand, [], span),
    );
  }
  instructions.push(
    machineInstruction(cpu, "clc", "implied", null, [], span),
    machineInstruction(cpu, "adc", "storage", lowOperand, [], span),
    machineInstruction(cpu, "tax", "implied", null, [], span),
    machineInstruction(cpu, "tya", "implied", null, [], span),
    // Three rotations move the original bits 1 and 0 to bits 7 and 6.
    // The mask discards all other bits, including the unknown incoming carry.
    ror,
    ror,
    ror,
    machineInstruction(
      cpu,
      "and",
      "immediate",
      Object.freeze({ kind: "immediate", value: 0xc0 }),
      [],
      span,
    ),
  );
  state.stackXValid = false;
  state.stackXBulkDepth = null;
  return Object.freeze({
    instructions: Object.freeze(instructions),
    result: Object.freeze({
      kind: "register",
      registers: "ax",
      bytes: 2,
      signed: isSignedType(type),
    }),
  });
}
