import type { MachineInstruction } from "../machine/machine-types.js";

/** Only explicit byte values are known; absence is never interpreted as zero. */
export interface LoopMachineState {
  /** Known accumulator byte. */
  a?: number | undefined;
  /** Known X index byte. */
  x?: number | undefined;
  /** Known Y index byte. */
  y?: number | undefined;
  /** Carry/no-borrow bit; loads, stores and increments preserve it. */
  c?: number | undefined;
  /** Zero bit from its actual last producer. */
  z?: number | undefined;
  /** Negative bit from its actual last producer. */
  n?: number | undefined;
  /** Signed overflow bit; comparisons preserve it. */
  v?: number | undefined;
  /** Decimal-mode bit, which must be zero at binary arithmetic. */
  d?: number | undefined;
  /** Proved effective processor-port mapping; absent never exposes RAM under BASIC. */
  mapping?: number | undefined;
  /** Direct ordinary-RAM bytes established by the current fragment. */
  readonly memory: Map<number, number>;
}

/** Accept direct ordinary RAM only, not processor ports, stack or MMIO/ROM. */
export function loopRam(address: number): boolean {
  return (
    Number.isInteger(address) &&
    address >= 2 &&
    address < 0xd000 &&
    (address < 0x100 || address >= 0x200)
  );
}

/** A numeric RAM home under BASIC is readable only with a proved RAM selection. */
export function loopRamVisible(address: number, mapping: number | undefined): boolean {
  return (
    loopRam(address) &&
    (address < 0xa000 || address >= 0xc000 || (mapping !== undefined && (mapping & 3) !== 3))
  );
}

/** Recover a bound direct byte operand, excluding indexed and unresolved addressing. */
export function directByte(i: MachineInstruction | undefined): number | undefined {
  return i?.operand?.kind === "absolute" &&
    (i.mode === "absolute" || i.mode === "zero-page") &&
    (i.mode !== "zero-page" || i.operand.value <= 255) &&
    loopRam(i.operand.value)
    ? i.operand.value
    : undefined;
}

/** Set only the flags the CPU produces from a byte result. */
function nz(s: LoopMachineState, value: number): void {
  s.z = Number(value === 0);
  s.n = value >> 7;
}

/** Evaluate one allowlisted control instruction; an unknown consumed input fails closed. */
export function evaluateControlInstruction(i: MachineInstruction, s: LoopMachineState): boolean {
  const direct = directByte(i);
  const address = direct !== undefined && loopRamVisible(direct, s.mapping) ? direct : undefined;
  const operand =
    i.mode === "immediate" && i.operand?.kind === "immediate"
      ? Number(i.operand.value)
      : address === undefined
        ? undefined
        : s.memory.get(address);
  const byte =
    operand !== undefined && Number.isInteger(operand) && operand >= 0 && operand <= 255
      ? operand
      : undefined;
  if (i.memory.some((m) => m.volatile)) return false;
  if (i.opcode === "nop") return true;
  if (i.opcode === "clc" || i.opcode === "sec") {
    s.c = Number(i.opcode === "sec");
    return true;
  }
  if (i.opcode === "cld" || i.opcode === "sed") {
    s.d = Number(i.opcode === "sed");
    return true;
  }
  if (i.opcode === "clv") {
    s.v = 0;
    return true;
  }
  if (i.opcode === "lda" || i.opcode === "ldx" || i.opcode === "ldy") {
    if (byte === undefined) return false;
    s[i.opcode === "lda" ? "a" : i.opcode === "ldx" ? "x" : "y"] = byte;
    nz(s, byte);
    return true;
  }
  if (i.opcode === "sta" || i.opcode === "stx" || i.opcode === "sty") {
    const value = s[i.opcode === "sta" ? "a" : i.opcode === "stx" ? "x" : "y"];
    if (address === undefined || value === undefined) return false;
    s.memory.set(address, value);
    return true;
  }
  const transfer =
    i.opcode === "tax"
      ? (["a", "x"] as const)
      : i.opcode === "tay"
        ? (["a", "y"] as const)
        : i.opcode === "txa"
          ? (["x", "a"] as const)
          : i.opcode === "tya"
            ? (["y", "a"] as const)
            : undefined;
  if (transfer) {
    const value = s[transfer[0]];
    if (value === undefined) return false;
    s[transfer[1]] = value;
    nz(s, value);
    return true;
  }
  if (["inc", "dec", "inx", "iny", "dex", "dey"].includes(i.opcode)) {
    const register = i.opcode.endsWith("x") ? "x" : i.opcode.endsWith("y") ? "y" : undefined;
    const value = register ? s[register] : byte;
    if (value === undefined || (!register && address === undefined)) return false;
    const result = (value + (i.opcode.startsWith("in") ? 1 : -1)) & 255;
    if (register) s[register] = result;
    else s.memory.set(address!, result);
    nz(s, result);
    return true;
  }
  if (i.opcode === "cmp" || i.opcode === "cpx" || i.opcode === "cpy") {
    const value = s[i.opcode === "cmp" ? "a" : i.opcode === "cpx" ? "x" : "y"];
    if (byte === undefined || value === undefined) return false;
    s.c = Number(value >= byte);
    nz(s, (value - byte) & 255);
    return true;
  }
  if (i.opcode === "adc" || i.opcode === "sbc") {
    if (byte === undefined || s.a === undefined || s.c === undefined || s.d !== 0) return false;
    const a = s.a;
    const subtract = i.opcode === "sbc";
    const sum = subtract ? a - byte - (1 - s.c) : a + byte + s.c;
    const result = sum & 255;
    s.c = Number(subtract ? sum >= 0 : sum > 255);
    // Signed overflow changes A's sign when equal-sign inputs are added, or
    // when an opposite-sign operand is subtracted. Only bit 7 decides it.
    s.v = Number(((subtract ? a ^ byte : ~(a ^ byte)) & (a ^ result) & 128) !== 0);
    s.a = result;
    nz(s, result);
    return true;
  }
  if (i.opcode === "and" || i.opcode === "ora" || i.opcode === "eor") {
    if (byte === undefined || s.a === undefined) return false;
    s.a = i.opcode === "and" ? s.a & byte : i.opcode === "ora" ? s.a | byte : s.a ^ byte;
    nz(s, s.a);
    return true;
  }
  return false;
}

/** Branch decisions consume exactly one known CPU flag. */
export function controlBranch(opcode: string, state: LoopMachineState): boolean | undefined {
  const flag =
    opcode === "bcc" || opcode === "bcs"
      ? state.c
      : opcode === "beq" || opcode === "bne"
        ? state.z
        : opcode === "bmi" || opcode === "bpl"
          ? state.n
          : opcode === "bvs" || opcode === "bvc"
            ? state.v
            : undefined;
  if (flag === undefined) return undefined;
  return Boolean(["bcs", "beq", "bmi", "bvs"].includes(opcode) ? flag : 1 - flag);
}

/**
 * Recover constants at the preheader's end. Calls invalidate every carried
 * byte; only later stores can authenticate an initializer. Uninterpreted work
 * kills its outputs instead of inventing a value for an unrelated expression.
 * @param preserves Optional cost-only private-byte exception; declared object values must still be forgotten.
 */
export function preheaderState(
  instructions: readonly MachineInstruction[],
  mapping?: number,
  preserves?: (instruction: MachineInstruction, byte: number) => boolean,
): LoopMachineState {
  let state: LoopMachineState = { d: 0, mapping, memory: new Map() };
  for (const i of instructions) {
    if (i.opcode === "jsr") {
      state = { d: 0, mapping, memory: new Map() };
      continue;
    }
    if (evaluateControlInstruction(i, state)) continue;
    for (const register of i.defines.registers)
      if (register === "a" || register === "x" || register === "y") state[register] = undefined;
    for (const flag of i.defines.flags)
      if (flag === "c" || flag === "z" || flag === "n" || flag === "v" || flag === "d")
        state[flag] = undefined;
    if (
      i.memory.some((m) => m.kind === "write") ||
      ["sta", "stx", "sty", "inc", "dec", "asl", "lsr", "rol", "ror"].includes(i.opcode)
    ) {
      const address = directByte(i);
      if (address === undefined) {
        for (const byte of state.memory.keys())
          if (!preserves?.(i, byte)) state.memory.delete(byte);
      } else state.memory.delete(address);
    }
  }
  return state;
}
