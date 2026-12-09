import { continuationsIgnoreState } from "./byte-update-continuations.js";
import type { Continuation } from "./byte-update-continuations.js";
import { plainEntryLabel } from "./call-site-facts.js";
import { BYTE_WINDOW_CHANGED, byteWindowStateMask, machineSuccessors } from "./lower-control.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "./machine-types.js";

/** A point between two instructions, named by label so it can be found again after placement. */
export interface RegisterPosition {
  /** Label of the block that owns the point. */
  readonly label: string;
  /** Index of the next instruction in that block. */
  readonly index: number;
}

/** One value held in Y from just after its definition until its lifetime ends. */
export interface YCarry {
  /** First point at which Y holds the value. */
  readonly from: RegisterPosition;
  /** Instructions allowed to read (and, for a counter, update) the held value. */
  readonly uses: readonly RegisterPosition[];
  /** Points after which the value is no longer needed. */
  readonly ends: readonly RegisterPosition[];
  /** Direct calls whose complete bodies are proved not to touch Y. */
  readonly calls: readonly RegisterPosition[];
}

/** A point from which a register or flag difference must die before it is used. */
export interface RegisterStart extends RegisterPosition {
  /** Bounded register and flag mask that may differ at this point. */
  readonly changed: number;
}

/**
 * Labels of every block that holds a carried value's definition, use, end or
 * call, or a point from which a difference is followed. Instruction indexes
 * in these blocks must not move.
 */
export function provedPositionLabels(
  carries: readonly YCarry[],
  starts: readonly RegisterPosition[],
): ReadonlySet<string> {
  return new Set([
    ...carries.flatMap(({ from, uses, ends, calls }) =>
      [from, ...uses, ...ends, ...calls].map(({ label }) => label),
    ),
    ...starts.map(({ label }) => label),
  ]);
}

const Y = BYTE_WINDOW_CHANGED.y;
const key = ({ label, index }: RegisterPosition) => `${label}\0${index}`;

/** Predecessors among blocks reachable from the entry; a dead label never transfers control. */
export function reachablePredecessors(fn: MachineFunction) {
  const blocks = new Map(fn.blocks.map((block) => [block.label, block]));
  const parents = new Map<string, string[]>();
  const pending = fn.blocks[0] === undefined ? [] : [fn.blocks[0]];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const block = pending.pop()!;
    if (seen.has(block.label)) continue;
    seen.add(block.label);
    for (const target of machineSuccessors(block)) {
      parents.set(target, [...(parents.get(target) ?? []), block.label]);
      const next = blocks.get(target);
      if (next !== undefined) pending.push(next);
    }
  }
  return parents;
}

/** Whether a complete callee graph leaves Y untouched; interrupt handlers restore it. */
function calleeKeepsY(
  bodies: ReadonlyMap<string, MachineFunction>,
  callee: MachineFunction,
  active = new Set<string>(),
): boolean {
  if (active.has(callee.id)) return false;
  active.add(callee.id);
  const own = new Set(callee.blocks.map(({ label }) => label));
  const keeps = callee.blocks.every(
    (block) =>
      machineSuccessors(block).every((label) => own.has(label)) &&
      block.instructions.every((instruction) => {
        if (["jmp", "rti", "brk"].includes(instruction.opcode)) return false;
        if (instruction.opcode === "jsr") {
          const label = plainEntryLabel(instruction);
          const nested = label === undefined ? undefined : bodies.get(label);
          return nested !== undefined && calleeKeepsY(bodies, nested, active);
        }
        return (
          (byteWindowStateMask(instruction.uses) & Y) === 0 &&
          (byteWindowStateMask(instruction.defines) & Y) === 0
        );
      }),
  );
  active.delete(callee.id);
  return keeps;
}

/** Instructions ahead of the defining one may neither read Y nor leave the block. */
function beforeDefinitionIgnoresY(block: MachineBlock | undefined, definition: number): boolean {
  return (
    block !== undefined &&
    definition >= 0 &&
    block.instructions
      .slice(0, definition)
      .every(
        ({ opcode, uses }) =>
          !["jsr", "jmp", "rts", "rti", "brk"].includes(opcode) &&
          (byteWindowStateMask(uses) & Y) === 0,
      )
  );
}

/**
 * Prove that Y still holds one value at every allowed use. No other
 * instruction on a path from the definition may read or write Y, every call
 * on those paths must leave Y alone, and no block inside the lifetime may be
 * entered from outside it. The value must die before any return.
 */
export function yCarriesHold(
  program: Pick<MachineProgram, "functions" | "startup">,
  carries: readonly YCarry[],
): boolean {
  const all = [...program.functions, program.startup];
  const bodies = new Map<string, MachineFunction>();
  for (const body of all) {
    bodies.set(body.id, body);
    if (body.blocks[0] !== undefined) bodies.set(body.blocks[0].label, body);
  }
  return carries.every((carry) => {
    const fn = all.find(({ blocks }) => blocks.some(({ label }) => label === carry.from.label));
    if (fn === undefined) return false;
    const blocks = new Map(fn.blocks.map((block) => [block.label, block]));
    const uses = new Set(carry.uses.map(key));
    const ends = new Set(carry.ends.map(key));
    const calls = new Set(carry.calls.map(key));
    const reached = new Set<string>();
    const entered = new Set<string>();
    const pending: RegisterPosition[] = [carry.from];
    while (pending.length > 0) {
      const position = pending.pop()!;
      const block = blocks.get(position.label);
      if (block === undefined) return false;
      let ended = false;
      // A lifetime may also end exactly at the end of a block.
      for (let index = position.index; index <= block.instructions.length; index += 1) {
        const at = key({ label: block.label, index });
        if (ends.has(at)) {
          reached.add(at);
          ended = true;
          break;
        }
        if (index === block.instructions.length) break;
        const instruction = block.instructions[index]!;
        if (uses.has(at)) {
          reached.add(at);
          continue;
        }
        if (calls.has(at)) {
          const label = plainEntryLabel(instruction);
          const callee = label === undefined ? undefined : bodies.get(label);
          if (callee === undefined || !calleeKeepsY(bodies, callee)) return false;
          reached.add(at);
          continue;
        }
        if (["jsr", "jmp", "rts", "rti", "brk"].includes(instruction.opcode)) return false;
        if (
          ((byteWindowStateMask(instruction.uses) | byteWindowStateMask(instruction.defines)) &
            Y) !==
          0
        )
          return false;
      }
      if (ended) continue;
      const successors = machineSuccessors(block);
      if (successors.length === 0) return false;
      for (const label of successors) {
        // Re-entering the defining block executes the definition again, but
        // the instructions before it still see the carried value in Y.
        if (label === carry.from.label) {
          if (!beforeDefinitionIgnoresY(blocks.get(label), carry.from.index - 1)) return false;
          continue;
        }
        if (entered.has(label)) continue;
        entered.add(label);
        pending.push({ label, index: 0 });
      }
    }
    const parents = reachablePredecessors(fn);
    return (
      [...uses, ...ends, ...calls].every((at) => reached.has(at)) &&
      [...entered].every((label) =>
        (parents.get(label) ?? []).every(
          (parent) => parent === carry.from.label || entered.has(parent),
        ),
      )
    );
  });
}

/**
 * Follow a Y difference inside its own function. A call whose whole body
 * leaves Y alone returns with the same difference to this site only, so the
 * shared-callee walk never borrows another caller's continuation. At a
 * return, or at any other call, the ordinary interprocedural walk takes over.
 */
function yDifferenceHandoffs(
  program: Pick<MachineProgram, "functions" | "startup">,
  bodies: ReadonlyMap<string, MachineFunction>,
  blocks: ReadonlyMap<string, MachineBlock>,
  start: Continuation,
): Continuation[] | undefined {
  const fn = [...program.functions, program.startup].find(({ blocks }) =>
    blocks.includes(start.block),
  );
  if (fn === undefined) return;
  const own = new Set(fn.blocks.map(({ label }) => label));
  const handoffs: Continuation[] = [];
  const pending: Continuation[] = [start];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const { block, index } = pending.pop()!;
    const at = key({ label: block.label, index });
    if (seen.has(at)) continue;
    seen.add(at);
    let open = true;
    for (let next = index; next < block.instructions.length && open; next += 1) {
      const instruction = block.instructions[next]!;
      if (["jmp", "rts", "rti", "brk"].includes(instruction.opcode)) return;
      if ((byteWindowStateMask(instruction.uses) & Y) !== 0) return;
      if (instruction.opcode === "jsr") {
        const label = plainEntryLabel(instruction);
        const callee = label === undefined ? undefined : bodies.get(label);
        if (callee !== undefined && calleeKeepsY(bodies, callee)) continue;
        handoffs.push({ block, index: next, changed: Y });
        open = false;
      } else if ((byteWindowStateMask(instruction.defines) & Y) !== 0) open = false;
    }
    if (!open) continue;
    if (block.terminator.kind === "return") {
      handoffs.push({ block, index: block.instructions.length, changed: Y });
      continue;
    }
    const successors = machineSuccessors(block);
    if (successors.length === 0 || successors.some((label) => !own.has(label))) return;
    for (const label of successors)
      pending.push({ block: blocks.get(label)!, index: 0, changed: Y });
  }
  return handoffs;
}

/**
 * Recheck every Y lifetime and every remaining difference on one exact
 * program. Placement keeps labels and instruction order, so the same
 * label-based obligations apply before binding and after final layout.
 */
export function registerObligationsClose(
  program: Pick<MachineProgram, "functions" | "startup">,
  result: { readonly starts: readonly RegisterStart[]; readonly carries: readonly YCarry[] },
): boolean {
  const all = [...program.functions, program.startup];
  const blocks = new Map(
    all.flatMap(({ blocks }) => blocks.map((block) => [block.label, block] as const)),
  );
  const bodies = new Map<string, MachineFunction>();
  for (const body of all) {
    bodies.set(body.id, body);
    if (body.blocks[0] !== undefined) bodies.set(body.blocks[0].label, body);
  }
  const located: Continuation[] = [];
  for (const { label, index, changed } of result.starts) {
    const block = blocks.get(label);
    if (block === undefined || index > block.instructions.length) return false;
    if ((changed & ~Y) !== 0) located.push({ block, index, changed: changed & ~Y });
    if ((changed & Y) === 0) continue;
    const handoffs = yDifferenceHandoffs(program, bodies, blocks, { block, index, changed: Y });
    if (handoffs === undefined) return false;
    located.push(...handoffs);
  }
  return yCarriesHold(program, result.carries) && continuationsIgnoreState(program, located);
}
