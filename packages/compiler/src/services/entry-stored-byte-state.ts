import type { MachineFunction, MachineInstruction } from "../machine/machine-types.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";

/** Inclusive bounds of one actual byte; absence means that no value proof is available. */
export interface StoredByteBounds {
  /** Smallest possible unsigned value. */
  readonly minimum: number;
  /** Largest possible unsigned value. */
  readonly maximum: number;
}

/** Block-local byte facts used only by the stored-value cost proof. */
export interface StoredByteState {
  /** Accumulator value, if bounded independently of a declared byte type. */
  a: StoredByteBounds | undefined;
  /** X value, if bounded. */
  x: StoredByteBounds | undefined;
  /** Y value, if bounded. */
  y: StoredByteBounds | undefined;
  /** Known carry; an unknown carry contributes both possibilities to addition. */
  carry: 0 | 1 | undefined;
  /** Whether binary arithmetic is justified at this position. */
  binary: boolean;
  /** Actual writes earlier in this block, not facts from a previous invocation. */
  readonly memory: Map<number, StoredByteBounds>;
  /**
   * Present while the walk is still in its body's entry block and every byte outside
   * `killed` still holds the value the callers left there. Any unknown write ends it.
   */
  entry?:
    | {
        /** Body whose callers supply the entry values. */
        readonly fn: MachineFunction;
        /** Bytes possibly changed since entry, by an unknown update or a call. */
        readonly killed: LoopWriteRange[];
        /** Selected lent object per incoming slot, when the walk evaluates one activation. */
        readonly context?: ReadonlyMap<number, number>;
      }
    | undefined;
}

/** Construct a singleton fact without treating an unknown input as a type-width bound. */
export function exactStoredByte(value: number): StoredByteBounds {
  return { minimum: value & 255, maximum: value & 255 };
}

/** Join alternatives only when every alternative has a proved bound. */
export function joinStoredBytes(
  values: readonly (StoredByteBounds | undefined)[],
): StoredByteBounds | undefined {
  if (!values.length) return undefined;
  let minimum = 255;
  let maximum = 0;
  for (const value of values) {
    if (!value) return undefined;
    minimum = Math.min(minimum, value.minimum);
    maximum = Math.max(maximum, value.maximum);
  }
  return { minimum, maximum };
}

/** An interval crossing byte wrap loses precision, but never silently loses possible values. */
function wrapped(minimum: number, maximum: number): StoredByteBounds {
  return Math.floor(minimum / 256) === Math.floor(maximum / 256)
    ? { minimum: minimum & 255, maximum: maximum & 255 }
    : { minimum: 0, maximum: 255 };
}

/**
 * Carry byte bounds through the actual final instruction, not the source's intended mask.
 * Unsupported operations discard their outputs. This query emits no code and grants no
 * address proof; its caller must still close every writer and typed destination.
 */
export function stepStoredByte(
  instruction: MachineInstruction,
  state: StoredByteState,
  read: () => StoredByteBounds | undefined,
  call: () => { readonly a?: StoredByteBounds; readonly x?: StoredByteBounds } | undefined,
): StoredByteBounds | undefined {
  const opcode = instruction.opcode;
  if (opcode === "jsr") {
    const result = call();
    state.a = result?.a;
    state.x = result?.x;
    state.y = undefined;
    state.carry = undefined;
    state.memory.clear();
    return;
  }
  const before = { a: state.a, x: state.x, y: state.y, carry: state.carry };
  for (const register of instruction.defines.registers)
    if (register === "a" || register === "x" || register === "y") state[register] = undefined;
  if (instruction.defines.flags.includes("c")) state.carry = undefined;
  if (opcode === "cld") state.binary = true;
  if (opcode === "sed" || opcode === "plp" || opcode === "rti") state.binary = false;
  if (opcode === "clc") state.carry = 0;
  if (opcode === "sec") state.carry = 1;
  if (opcode === "lda" || opcode === "ldx" || opcode === "ldy") {
    state[opcode === "lda" ? "a" : opcode === "ldx" ? "x" : "y"] = read();
    return;
  }
  const transfer =
    opcode === "tax"
      ? (["a", "x"] as const)
      : opcode === "tay"
        ? (["a", "y"] as const)
        : opcode === "txa"
          ? (["x", "a"] as const)
          : opcode === "tya"
            ? (["y", "a"] as const)
            : undefined;
  if (transfer) {
    state[transfer[1]] = before[transfer[0]];
    return;
  }
  if (["cmp", "cpx", "cpy"].includes(opcode)) {
    const left = before[opcode === "cmp" ? "a" : opcode === "cpx" ? "x" : "y"];
    const right = read();
    if (left && right) {
      if (left.minimum >= right.maximum) state.carry = 1;
      else if (left.maximum < right.minimum) state.carry = 0;
    }
    return;
  }
  if (opcode === "and") {
    const right = read();
    if (right || before.a)
      state.a = {
        minimum: 0,
        maximum: Math.min(before.a?.maximum ?? 255, right?.maximum ?? 255),
      };
    if (
      right &&
      before.a &&
      right.minimum === right.maximum &&
      before.a.minimum === before.a.maximum
    )
      state.a = exactStoredByte(right.minimum & before.a.minimum);
    return;
  }
  if ((opcode === "adc" || opcode === "sbc") && state.binary) {
    const right = read();
    const left = before.a;
    if (!left || !right) return;
    const carryLow = before.carry ?? 0;
    const carryHigh = before.carry ?? 1;
    const minimum =
      opcode === "adc"
        ? left.minimum + right.minimum + carryLow
        : left.minimum - right.maximum - 1 + carryLow;
    const maximum =
      opcode === "adc"
        ? left.maximum + right.maximum + carryHigh
        : left.maximum - right.minimum - 1 + carryHigh;
    state.a = wrapped(minimum, maximum);
    if (opcode === "adc") {
      if (maximum < 256) state.carry = 0;
      else if (minimum >= 256) state.carry = 1;
    } else {
      if (minimum >= 0) state.carry = 1;
      else if (maximum < 0) state.carry = 0;
    }
    return;
  }
  if (["asl", "lsr", "rol", "ror"].includes(opcode)) {
    const value = instruction.mode === "accumulator" ? before.a : read();
    if (!value) return;
    const left = opcode === "asl" || opcode === "rol";
    const carryLow = opcode === "rol" || opcode === "ror" ? (before.carry ?? 0) : 0;
    const carryHigh = opcode === "rol" || opcode === "ror" ? (before.carry ?? 1) : 0;
    const result = left
      ? wrapped(value.minimum * 2 + carryLow, value.maximum * 2 + carryHigh)
      : {
          minimum: Math.floor(value.minimum / 2) + carryLow * 128,
          maximum: Math.floor(value.maximum / 2) + carryHigh * 128,
        };
    if (left) {
      if (value.maximum < 128) state.carry = 0;
      else if (value.minimum >= 128) state.carry = 1;
    } else if (value.minimum === value.maximum) state.carry = (value.minimum & 1) === 0 ? 0 : 1;
    if (instruction.mode === "accumulator") state.a = result;
    else return result;
    return undefined;
  }
  if (opcode === "inx" || opcode === "dex" || opcode === "iny" || opcode === "dey") {
    const register = opcode.endsWith("x") ? "x" : "y";
    const value = before[register];
    if (value) {
      const step = opcode.startsWith("in") ? 1 : -1;
      state[register] = wrapped(value.minimum + step, value.maximum + step);
    }
  }
  if (opcode === "inc" || opcode === "dec") {
    const value = read();
    const step = opcode === "inc" ? 1 : -1;
    if (value) return wrapped(value.minimum + step, value.maximum + step);
  }
  return undefined;
}
