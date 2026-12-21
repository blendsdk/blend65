import { plainEntryLabel } from "../machine/call-site-facts.js";
import { machineSuccessors } from "../machine/lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "../machine/machine-types.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";
import { storedWritesMemory } from "./entry-stored-writers.js";

/** The hardware stack page, written by calls and pushes. */
const STACK_PAGE: LoopWriteRange = { start: 0x100, length: 256 };

/**
 * Every byte a direct call may write before it returns.
 *
 * The walk follows the callee's actual blocks, its branches, tail transfers and
 * nested calls. Each reached writer contributes its inventoried footprint, so a
 * hypothesised destination counts exactly as it does for every other query.
 * Return addresses and pushes stay on the stack page. Anything the walk cannot
 * follow, a writer without a footprint, or an instruction that may write without
 * being in the inventory makes the whole call unknown.
 *
 * Interrupts are not part of this summary; readers add asynchronous writers at
 * each read.
 *
 * @param program Final placed program.
 * @param callee Body entered by the call.
 * @param footprints Writer footprints of the current joint closure; undefined is unknown.
 * @param charge Shared finite proof-work budget.
 * @returns Possibly written ranges, or undefined when the call is not summarised.
 * @example const written = storedCallWrites(program, draw, footprints, charge);
 */
export function storedCallWrites(
  program: MachineProgram,
  callee: MachineFunction,
  footprints: ReadonlyMap<MachineInstruction, readonly LoopWriteRange[] | undefined>,
  charge: (amount: number) => boolean,
): readonly LoopWriteRange[] | undefined {
  const bodies = [program.startup, ...program.functions];
  const blocks = new Map<string, MachineBlock>();
  for (const fn of bodies) {
    if (fn.blocks[0]) blocks.set(fn.id, fn.blocks[0]);
    for (const block of fn.blocks) blocks.set(block.label, block);
  }
  const first = callee.blocks[0];
  if (!first) return undefined;
  const pending = [first];
  const seen = new Set(pending);
  const ranges: LoopWriteRange[] = [];
  const enqueue = (label: string | undefined): boolean => {
    const block = label === undefined ? undefined : blocks.get(label);
    if (!block) return false;
    if (!seen.has(block)) {
      seen.add(block);
      pending.push(block);
    }
    return true;
  };
  for (let at = 0; at < pending.length; at++) {
    const block = pending[at]!;
    if (!charge(1 + block.instructions.length) || block.indirectTargets !== undefined)
      return undefined;
    for (const instruction of block.instructions) {
      if (["rti", "brk", "jmp"].includes(instruction.opcode)) return undefined;
      if (instruction.opcode === "jsr") {
        if (!enqueue(plainEntryLabel(instruction))) return undefined;
        ranges.push(STACK_PAGE);
        continue;
      }
      if (instruction.opcode === "pha" || instruction.opcode === "php") {
        ranges.push(STACK_PAGE);
        continue;
      }
      if (footprints.has(instruction)) {
        const footprint = footprints.get(instruction);
        if (!footprint) return undefined;
        ranges.push(...footprint);
      } else if (storedWritesMemory(instruction)) return undefined;
    }
    for (const target of machineSuccessors(block)) if (!enqueue(target)) return undefined;
  }
  return ranges;
}

/** Whether a byte lies inside any of the ranges. */
export function storedRangesCover(ranges: readonly LoopWriteRange[], byte: number): boolean {
  return ranges.some((range) => byte >= range.start && byte < range.start + range.length);
}
