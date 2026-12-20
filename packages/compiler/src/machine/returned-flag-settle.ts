import type { SourceSpan } from "../project/types.js";
import type { CpuFacts } from "../target/nmos6510.js";
import { machineInstruction, machineSuccessors as successors } from "./lower-control.js";
import type { MachineBlock, MachineInstruction } from "./machine-types.js";
import { RAW_TRANSFERS } from "./raw-transfers.js";

/** An index register a flag settle may overwrite when nothing reads it afterwards. */
type IndexRegister = "x" | "y";

/** Look up one block a control edge can reach; `null` marks an ambiguous label. */
export type BlockLookup = (label: string) => MachineBlock | null | undefined;

/**
 * Whether this walk cannot follow control past one instruction. A call may read
 * either register in code the walk does not see, and a raw transfer leaves for
 * code it cannot name, so both count as a read.
 */
function opaque(instruction: MachineInstruction): boolean {
  return instruction.opcode === "jsr" || RAW_TRANSFERS.has(instruction.opcode);
}

/** Whether one instruction reads the register, including through an indexed operand. */
function reads(instruction: MachineInstruction, register: IndexRegister): boolean {
  if (instruction.uses.registers.includes(register)) return true;
  const mode = instruction.mode;
  return register === "x"
    ? mode.endsWith("-x") || mode === "indexed-indirect-x"
    : mode.endsWith("-y") ||
        mode === "indirect-indexed-y" ||
        instruction.operand?.kind === "indirect-y";
}

/**
 * Whether no path from one position reads the register before overwriting it.
 *
 * The walk is deliberately narrow. It follows structured edges through the
 * body and into the platform restore sequence a body jumps to, and stops a
 * path at the first instruction that writes the register without reading it.
 * Anything it cannot see through refuses: a call, a raw transfer, a run-time
 * dispatch, a label it cannot resolve, and a return, because the caller's use
 * of the register after the call is not visible here. A path that loops back to
 * a block already scanned in full adds nothing new.
 */
function deadFrom(
  lookup: BlockLookup,
  block: MachineBlock,
  start: number,
  register: IndexRegister,
  scanned: Set<string>,
): boolean {
  if (block.indirectTargets !== undefined) return false;
  for (let at = start; at < block.instructions.length; at += 1) {
    const instruction = block.instructions[at]!;
    if (opaque(instruction) || reads(instruction, register)) return false;
    if (instruction.defines.registers.includes(register)) return true;
  }
  const edge = block.terminator;
  if (edge.kind === "unreachable") return true;
  if (edge.kind === "return") return false;
  return successors(block).every((label) => {
    if (scanned.has(label)) return true;
    const next = lookup(label);
    if (next === undefined || next === null) return false;
    scanned.add(label);
    return deadFrom(lookup, next, 0, register, scanned);
  });
}

/**
 * The cheapest instruction that leaves A unchanged and sets N and Z from it.
 *
 * This is what a caller needs after a call whose callee does not leave the
 * returned byte's flags behind: the byte is already in A, so reloading it from
 * a temporary only restates A at the cost of a store and a load. A transfer to
 * an index register nothing reads afterwards does the same job in one byte and
 * two cycles. Otherwise `ora #0` does it in two bytes and two cycles, and like
 * the load it replaces it touches no flag besides N and Z — `cmp #0` would cost
 * the same but also overwrite C.
 *
 * @param cpu Selected CPU, for the instruction's encoding and effects.
 * @param lookup Blocks reachable from the position, by label.
 * @param block The block holding the position.
 * @param start First instruction after the position.
 * @param source Source span the settle answers for, usually the replaced load's.
 * @returns `tax`, `tay` or `ora #0`, in that order of preference.
 * @example
 * // jsr shift; sta t; lda t; beq … with X dead  ->  jsr shift; tax; beq …
 * cheapestFlagSettle(cpu, lookup, block, at + 1, load.source);
 */
export function cheapestFlagSettle(
  cpu: CpuFacts,
  lookup: BlockLookup,
  block: MachineBlock,
  start: number,
  source: SourceSpan | null,
): MachineInstruction {
  for (const register of ["x", "y"] as const)
    if (deadFrom(lookup, block, start, register, new Set()))
      return machineInstruction(cpu, register === "x" ? "tax" : "tay", "implied", null, [], source);
  return machineInstruction(cpu, "ora", "immediate", { kind: "immediate", value: 0 }, [], source);
}
