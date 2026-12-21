import { machineSuccessors } from "../machine/lower-control.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "../machine/machine-types.js";
import type { LoopBorrow } from "./entry-loop-borrows.js";
import { possiblyAsynchronous } from "./entry-storage-requests.js";
import { storedRangesCover } from "./entry-stored-calls.js";
import type { BorrowContext } from "./entry-stored-contexts.js";
import { storedAlternatives } from "./entry-stored-writers.js";

/**
 * Whether no block of the body branches back to its entry. A branch may name the
 * entry block's label or the body's own entry symbol; either would re-run the entry
 * block with values no caller supplied.
 *
 * @param fn Emitted body.
 * @returns True when only calls and tail transfers from outside can start the entry block.
 * @example if (!storedEntryBranchFree(relay)) return undefined;
 */
export function storedEntryBranchFree(fn: MachineFunction): boolean {
  const entry = fn.blocks[0];
  return (
    entry !== undefined &&
    !fn.blocks.some((block) =>
      machineSuccessors(block).some((target) => target === entry.label || target === fn.id),
    )
  );
}

/**
 * Whether the body's entry block is reached only by ordinary calls. The startup
 * body and any body an interrupt can run are excluded: their entry values are not
 * the values a caller stored before a call.
 *
 * Interrupt-reachable bodies receive no borrows today, so the asynchronous check
 * also guards a future change that lets them.
 *
 * @param program Final placed program.
 * @param fn Emitted body.
 * @returns True when caller-entry values may stand for this body's entry state.
 * @example if (storedEnteredOnlyByCalls(program, draw)) state.entry = { fn: draw, killed: [] };
 */
export function storedEnteredOnlyByCalls(program: MachineProgram, fn: MachineFunction): boolean {
  return fn !== program.startup && !possiblyAsynchronous(program, fn) && storedEntryBranchFree(fn);
}

/**
 * Whether a call site can lend the context's selected objects. Only the objects the
 * borrow proof authenticated at that exact site count; a site the proof did not
 * record individually stays possible.
 *
 * @param borrows Authenticated incoming slots of every body.
 * @param fn Called body.
 * @param block Block holding the call or tail transfer.
 * @param index Instruction index of the call.
 * @param context Selected object start per incoming slot.
 * @returns False only when the site provably lends another object.
 * @example const possible = storedLendsContext(borrows, draw, site.block, site.index, context);
 */
export function storedLendsContext(
  borrows: ReadonlyMap<string, ReadonlyMap<number, LoopBorrow>>,
  fn: MachineFunction,
  block: MachineBlock,
  index: number,
  context: BorrowContext,
): boolean {
  return [...context].every(([home, start]) => {
    const lender = borrows
      .get(fn.id)
      ?.get(home)
      ?.lenders?.find((entry) => entry.block === block && entry.index === index);
    return lender === undefined || lender.starts.includes(start);
  });
}

/**
 * Select the one lent object containing this byte, when exactly one borrow lends it.
 *
 * @param borrows Authenticated incoming slots of every body.
 * @param fn Body receiving the borrows.
 * @param byte Final address being read.
 * @returns A one-slot context, or undefined when no or several lent objects contain the byte.
 * @example const context = storedLenderOf(borrows, draw, 0x0c40);
 */
export function storedLenderOf(
  borrows: ReadonlyMap<string, ReadonlyMap<number, LoopBorrow>>,
  fn: MachineFunction,
  byte: number,
): BorrowContext | undefined {
  const lenders = [...(borrows.get(fn.id)?.values() ?? [])].flatMap((borrow) =>
    storedAlternatives(borrow.range)
      .filter((range) => storedRangesCover([range], byte))
      .map((range) => [borrow.home, range.start] as const),
  );
  return lenders.length === 1 ? new Map(lenders) : undefined;
}
