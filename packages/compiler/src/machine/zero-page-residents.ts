import { bindingLabel, machineInstruction } from "./lower-control.js";
import type { MachineBlock, MachineInstruction, ZeroPageResident } from "./machine-types.js";
import type { CpuFacts } from "../target/nmos6510.js";

/**
 * The machine labels of the module bytes that live in zero page.
 * @param residents The plan's residents, if any.
 * @returns Their global labels; empty when there are none.
 * @example
 * const labels = residentLabels(plan.sourceFacts.zeroPageResidents);
 */
export function residentLabels(
  residents: readonly ZeroPageResident[] | undefined,
): ReadonlySet<string> {
  return new Set((residents ?? []).map(({ global }) => bindingLabel("global", global)));
}

/**
 * Address one resident access in zero page. An absolute access to the whole
 * byte becomes the same instruction with a one-byte operand; it reads or
 * writes the same byte, sets the same flags and takes one cycle less. Every
 * other instruction is returned unchanged.
 * @param instruction Any selected instruction.
 * @param residents Labels of the module bytes in zero page.
 * @param cpu The selected CPU.
 * @returns The zero-page form, or the instruction itself.
 * @example
 * const narrowed = narrowResidentAccess(lda, residentLabels(residents), cpu);
 */
export function narrowResidentAccess(
  instruction: MachineInstruction,
  residents: ReadonlySet<string>,
  cpu: CpuFacts,
): MachineInstruction {
  const operand = instruction.operand;
  if (
    instruction.mode !== "absolute" ||
    operand?.kind !== "label" ||
    !residents.has(operand.label) ||
    (operand.offset ?? 0) !== 0 ||
    operand.addressByte !== undefined ||
    operand.transform !== undefined ||
    operand.addressTransform !== undefined
  )
    return instruction;
  return Object.freeze({
    ...instruction,
    mode: "zero-page" as const,
    cost: machineInstruction(cpu, instruction.opcode, "zero-page", operand).cost,
  });
}

/**
 * Address every resident access in these bodies in zero page. Lowering applies
 * this last, after every other rewrite has matched its absolute forms, and the
 * observers that rebuild a body apply it to their expectation.
 * @param functions Bodies to rewrite.
 * @param residents Labels of the module bytes in zero page.
 * @param cpu The selected CPU.
 * @returns The bodies, each rebuilt only where an access changed.
 * @example
 * const functions = narrowResidentAccesses(optimized, residentLabels(residents), cpu);
 */
export function narrowResidentAccesses<T extends { readonly blocks: readonly MachineBlock[] }>(
  functions: readonly T[],
  residents: ReadonlySet<string>,
  cpu: CpuFacts,
): readonly T[] {
  if (residents.size === 0) return functions;
  return functions.map((fn) => {
    let changed = false;
    const blocks = fn.blocks.map((block) => {
      const instructions = block.instructions.map((instruction) =>
        narrowResidentAccess(instruction, residents, cpu),
      );
      if (instructions.every((instruction, index) => instruction === block.instructions[index]))
        return block;
      changed = true;
      return Object.freeze({ ...block, instructions: Object.freeze(instructions) });
    });
    return changed ? Object.freeze({ ...fn, blocks: Object.freeze(blocks) }) : fn;
  });
}

/** One borrowed byte whose every function home the lowering has released. */
export interface ReleasedByte {
  /** The zero-page address. */
  readonly address: number;
  /** Every request whose home covers that byte. */
  readonly released: readonly string[];
}

/**
 * Pair the hottest module bytes with released borrowed bytes. A module byte
 * is offered only when it is plain at its current home and lives in RAM as
 * zero-filled data whose value startup stores, so the byte image needs no
 * loading into zero page. Bytes accessed more often take the lower addresses;
 * each pair is checked again where it lands by the resident observer.
 * @param candidates Eligible module bytes with their access counts.
 * @param bytes Released borrowed bytes, in any order.
 * @returns One resident per pair, hottest first.
 * @example
 * const residents = pairResidents([{ global, accesses: 11 }], [{ address: 6, released }]);
 */
export function pairResidents(
  candidates: readonly { readonly global: ZeroPageResident["global"]; readonly accesses: number }[],
  bytes: readonly ReleasedByte[],
): readonly ZeroPageResident[] {
  const hottest = [...candidates]
    .filter(({ accesses }) => accesses > 0)
    .sort((left, right) => right.accesses - left.accesses);
  const free = [...bytes].sort((left, right) => left.address - right.address);
  return Object.freeze(
    hottest.slice(0, free.length).map(({ global }, index) =>
      Object.freeze({
        global,
        address: free[index]!.address,
        released: Object.freeze([...free[index]!.released]),
      }),
    ),
  );
}
