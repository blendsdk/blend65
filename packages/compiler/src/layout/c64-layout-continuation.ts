import { machineSuccessors } from "../machine/lower-control.js";
import type { MachineBlock, MachineCost, MachineFunction } from "../machine/machine-types.js";

/**
 * The body a placed function continues into from its physically last block.
 *
 * Only a jump marked as a continuation qualifies, and only from the last block,
 * because that is the one place control can fall out of a body into whatever is
 * placed after it. Any other jump is part of the body's own control flow, or a
 * transfer whose target layout is not asked to move.
 * @param fn A function after branch repair, blocks in placed order.
 * @returns The label the closing continuation jump names, or `undefined`.
 * @example
 * continuationTarget(main); // "fn.work" when main ends `jmp work` as a continuation
 */
export function continuationTarget(fn: MachineFunction): string | undefined {
  const terminator = fn.blocks.at(-1)?.terminator;
  return terminator?.kind === "jump" && terminator.continuation === true
    ? terminator.target
    : undefined;
}

/**
 * Replace a placed function's closing continuation jump with a fall-through.
 *
 * The caller has already placed the target at the address right after the
 * last block's instructions. Nothing else moves: removing a jump from the very
 * end changes no branch distance inside the body, since nothing follows it.
 * @param fn A placed function whose last block ends in a continuation jump.
 * @returns The same function, three bytes shorter; unchanged without such a jump.
 * @example
 * const fallen = fallIntoNext(main); // main now falls into work
 */
export function fallIntoNext(fn: MachineFunction): MachineFunction {
  const last = fn.blocks.at(-1);
  const jump = last?.terminator;
  if (last === undefined || jump?.kind !== "jump" || jump.continuation !== true) return fn;
  return Object.freeze({
    ...fn,
    blocks: Object.freeze([
      ...fn.blocks.slice(0, -1),
      Object.freeze({
        ...last,
        terminator: Object.freeze({
          kind: "fallthrough" as const,
          target: jump.target,
          ...(jump.source === undefined ? {} : { source: jump.source }),
        }),
      }),
    ]),
  });
}

/**
 * Give a body that falls into another one its closing continuation jump back.
 *
 * This undoes the fall-through: the body may then shrink, and its target
 * stays at the address it already has, reached by the jump instead.
 * @param fn A placed function whose last block falls into another body.
 * @param cost The selected CPU's cost of an absolute `jmp`.
 * @returns The same function ending in a continuation jump; unchanged otherwise.
 * @example
 * const rejoined = jumpIntoNext(main, machineCost(cpu, "jmp", "absolute"));
 */
export function jumpIntoNext(fn: MachineFunction, cost: MachineCost): MachineFunction {
  const last = fn.blocks.at(-1);
  const edge = last?.terminator;
  if (last === undefined || edge?.kind !== "fallthrough" || !fallsIntoAnotherBody(fn)) return fn;
  return Object.freeze({
    ...fn,
    blocks: Object.freeze([
      ...fn.blocks.slice(0, -1),
      Object.freeze({
        ...last,
        terminator: Object.freeze({
          kind: "jump" as const,
          opcode: "jmp" as const,
          target: edge.target,
          cost,
          continuation: true as const,
          ...(edge.source === undefined ? {} : { source: edge.source }),
        }),
      }),
    ]),
  });
}

/**
 * The fewest cycles a shrunk body saves on any route from its entry to its
 * last block.
 *
 * A jump put back at the end of the last block runs on every route that
 * reaches it, while a removed instruction saves only on the routes through its
 * block. So the jump is free only when even the cheapest route saves at least
 * what the jump costs. Each block's saving is what its own instructions lost.
 * Branch changes are left out: a long branch that becomes short saves more,
 * but a branch that moves can also start crossing a page and take one cycle
 * more, which this figure does not count.
 *
 * Any route this cannot see makes the answer unknown: a branch inside a
 * block, or a block other than the entry that something outside the body
 * names and might enter by.
 * @param before The body as placed, blocks in placed order.
 * @param after The same blocks after removing and folding instructions.
 * @param named Every label an instruction anywhere, or another body's edge, names.
 * @returns The least saving in cycles, or `undefined` when a route is unknown.
 * @example
 * leastSavingToEnd(main, folded, named); // 4 after `clc / adc #1` is folded
 */
export function leastSavingToEnd(
  before: MachineFunction,
  after: readonly MachineBlock[],
  named: ReadonlySet<string>,
): number | undefined {
  const blocks = before.blocks;
  const entry = blocks[0];
  const end = blocks.at(-1);
  if (entry === undefined || end === undefined || after.length !== blocks.length) return undefined;
  const cycles = (block: MachineBlock) =>
    block.instructions.reduce((sum, instruction) => sum + instruction.cost.minCycles, 0);
  const saving = new Map<string, number>();
  for (const [index, block] of blocks.entries()) {
    const next = after[index]!;
    const saved = cycles(block) - cycles(next);
    if (
      next.label !== block.label ||
      saved < 0 ||
      block.instructions.some(({ mode }) => mode === "relative") ||
      (index > 0 && named.has(block.label))
    )
      return undefined;
    saving.set(block.label, saved);
  }
  // Savings are never negative, so the cheapest route is found by always
  // extending the cheapest one reached so far.
  const byLabel = new Map(blocks.map((block) => [block.label, block] as const));
  const best = new Map([[entry.label, saving.get(entry.label)!]]);
  const settled = new Set<string>();
  for (;;) {
    let current: string | undefined;
    let least = Number.POSITIVE_INFINITY;
    for (const [label, value] of best)
      if (!settled.has(label) && value < least) {
        current = label;
        least = value;
      }
    if (current === undefined) return undefined;
    if (current === end.label) return least;
    settled.add(current);
    for (const label of machineSuccessors(byLabel.get(current)!)) {
      const step = saving.get(label);
      if (step !== undefined && least + step < (best.get(label) ?? Number.POSITIVE_INFINITY))
        best.set(label, least + step);
    }
  }
}

/**
 * Whether a function falls out of its last block into another body.
 *
 * Such a function is bound to the address of what follows it, so it must not
 * be laid out again in a way that changes its length.
 * @param fn A placed function.
 * @returns True when the last block falls through to a label the body does not own.
 * @example
 * if (fallsIntoAnotherBody(fn)) return fn; // keep its length
 */
export function fallsIntoAnotherBody(fn: MachineFunction): boolean {
  const terminator = fn.blocks.at(-1)?.terminator;
  return (
    terminator?.kind === "fallthrough" &&
    !fn.blocks.some((block) => block.label === terminator.target)
  );
}

/**
 * Whether a function is nothing but a fall-through into the body after it.
 *
 * Such a body shares its entry address with what follows and owns no bytes,
 * so it has no output range of its own; the body after it owns the code that
 * runs.
 * @param fn A placed function.
 * @returns True when no block holds an instruction and the body falls into another.
 * @example
 * if (occupiesNoBytes(main)) return []; // main's address is work's
 */
export function occupiesNoBytes(fn: MachineFunction): boolean {
  return (
    fallsIntoAnotherBody(fn) &&
    fn.blocks.every(
      ({ instructions, terminator }) =>
        instructions.length === 0 &&
        (terminator.kind === "fallthrough" || terminator.kind === "unreachable"),
    )
  );
}

/** BASIC ROM, which the handback mapping exposes over RAM once the restoration writes the CPU port. */
const BASIC_ROM = Object.freeze({ start: 0xa000, end: 0xbfff });

/**
 * Whether the restoration can run from an address range to its last byte.
 *
 * The restoration writes the CPU port back to the mapping BASIC handed over
 * while it is still running. Under that mapping BASIC ROM covers
 * $A000-$BFFF, so restoration code placed there would stop being fetched
 * from RAM halfway through. Anywhere else in the resident window stays RAM.
 * @param start First address of the restoration.
 * @param bytes Its length.
 * @returns True when no byte of it lies under BASIC ROM.
 * @example
 * restorationVisible(0x0863, 26); // true
 */
export function restorationVisible(start: number, bytes: number): boolean {
  const end = start + bytes - 1;
  return end < BASIC_ROM.start || start > BASIC_ROM.end;
}
