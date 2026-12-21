import type { MachineInstruction, MachineOperand } from "./machine-types.js";

/** Storage address information retained separately from machine operand identity. */
export interface BoundAddressOrigin {
  /** Certified request whose address was bound. */
  readonly requestId: string;
  /** Displacement from the home, including a legal one-past address. */
  readonly offset: number;
  /** Byte selected from the displaced address. */
  readonly byte: "low" | "high";
}

/**
 * Instruction copies retain their immutable operand object. Replacing an operand
 * does not inherit its proof accidentally; folded address expressions keep only
 * an unknown-origin marker until their resulting value can be compared.
 */
const origins = new WeakMap<MachineOperand, BoundAddressOrigin | null>();

/**
 * Bind one checked storage address byte without adding fields to its operand.
 * The caller owns home and displacement validation.
 * @param origin Original storage request and selected address byte.
 * @param address Validated base address of that request's home.
 * @returns The ordinary immediate operand with private provenance.
 * @example boundAddressByte({ requestId: "buffer", offset: 2, byte: "low" }, 0x3000)
 */
export function boundAddressByte(origin: BoundAddressOrigin, address: number): MachineOperand {
  const resolved = address + origin.offset;
  const operand: MachineOperand = Object.freeze({
    kind: "immediate",
    value: origin.byte === "low" ? resolved & 0xff : (resolved >> 8) & 0xff,
  });
  origins.set(operand, Object.freeze({ ...origin }));
  return operand;
}

/**
 * Look up only the provenance attached to this actual bound operand.
 * Copied instructions are safe; reconstructed or unrelated immediates have none.
 * @param instruction Instruction whose operand is being compared.
 * @returns The original checked address byte, or no established origin.
 */
export function boundAddressOrigin(
  instruction: MachineInstruction,
): BoundAddressOrigin | undefined {
  const operand = instruction.operand;
  return operand?.kind === "immediate" ? (origins.get(operand) ?? undefined) : undefined;
}

/** Whether this actual operand depends on a bound storage address, even after folding. */
export function boundAddressInput(instruction: MachineInstruction): boolean {
  return instruction.operand?.kind === "immediate" && origins.has(instruction.operand);
}

/**
 * Preserve address dependence when constant folding constructs a new operand.
 * A logical transformation cannot claim to be the original unmodified address byte.
 * @param result Fresh folded operand.
 * @param inputs Actual operands consumed by the fold.
 * @returns The same result object, without any added fields.
 */
export function foldedAddressOperand(
  result: MachineOperand,
  inputs: readonly (MachineOperand | null)[],
): MachineOperand {
  if (inputs.some((operand) => operand !== null && origins.has(operand))) origins.set(result, null);
  return result;
}
