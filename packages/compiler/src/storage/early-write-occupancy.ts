import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SourceSpan } from "../project/types.js";
import type { SemanticFunction } from "../semantic/operations.js";
import type { SemanticPosition, ValueLifetime } from "../semantic/whole-program.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
} from "../machine/machine-types.js";
import { semanticBlockOwner } from "../machine/semantic-block-owner.js";
import { positionKey, sourceAccessPositions } from "./interference.js";
import type { StorageRequest } from "./storage-types.js";

/**
 * Occupancy for frame homes that a cleanup writes earlier than lowering did.
 *
 * When a computed value is stored straight into its variable instead of being
 * parked in a temporary first, the variable's home holds the value from the
 * moved store on. The binding's sealed occupancy only starts at the store
 * lowering wrote, so storage could still share the home with a value that is
 * live in between. These functions derive the longer occupancy the selected
 * code needs, separately from the sealed source fact, and refuse it unless the
 * actual code still matches: the moved store, the position of the store it
 * replaced, and every instruction between the moved store and the home's next
 * access. Anything that no longer matches leaves the request with its declared
 * whole-function lifetime, which is always safe.
 */

/** Instructions that leave the straight line of one block. */
const TRANSFERS = new Set(["jsr", "jmp", "brk", "rts", "rti"]);

/**
 * The record a cleanup keeps for each store it moved earlier, apart from the
 * instruction itself.
 *
 * The instruction marker alone is not enough: a later pass that rebuilds the
 * store could drop it while the store and its source span stay, and the home
 * would then lose the occupancy between the two positions without any check
 * noticing. Storage therefore receives these records separately and requires
 * each one to find its marked store unchanged; a record without one keeps
 * the home's declared lifetime.
 */
export interface EarlyWriteObligation {
  /** Identity of the body holding the moved store. */
  readonly body: string;
  /** Home the store writes. */
  readonly requestId: string;
  /** Byte of the home the store writes. */
  readonly offset: number;
  /** Source span the moved store carries. */
  readonly store: SourceSpan;
  /** Source span of the store it replaced. */
  readonly through: SourceSpan;
  /** Only the shorter occupancy of a replaced record or array needs this record. */
  readonly shorterOnly?: true;
}

/**
 * Group the early-write records by the home they write.
 * @param obligations Every record the cleanup produced for the selected code.
 * @returns The records of each request, in their original order.
 * @example const byHome = earlyWriteObligations(rules.earlyWrites ?? []);
 */
export function earlyWriteObligations(
  obligations: readonly EarlyWriteObligation[],
): ReadonlyMap<string, readonly EarlyWriteObligation[]> {
  const grouped = new Map<string, EarlyWriteObligation[]>();
  for (const obligation of obligations)
    grouped.set(obligation.requestId, [...(grouped.get(obligation.requestId) ?? []), obligation]);
  return grouped;
}

/** Whether two spans name the same source text. */
const sameSpan = (left: SourceSpan, right: SourceSpan) =>
  left.sourceId === right.sourceId && left.start === right.start && left.end === right.end;

/** Whether one marked store is exactly the one a record describes. */
function fulfils(site: EarlyWriteSite, obligation: EarlyWriteObligation): boolean {
  const store = site.block.instructions[site.index];
  const operand = store?.operand;
  return (
    site.fn.id === obligation.body &&
    store?.earlyWrite !== undefined &&
    store.source !== null &&
    operand?.kind === "storage" &&
    operand.requestId === obligation.requestId &&
    (operand.offset ?? 0) === obligation.offset &&
    sameSpan(store.source, obligation.store) &&
    sameSpan(store.earlyWrite.through, obligation.through)
  );
}

/** One moved store, located in the body that holds it. */
export interface EarlyWriteSite {
  /** Body holding the store. */
  readonly fn: MachineFunction;
  /** Machine block holding the store. */
  readonly block: MachineBlock;
  /** Index of the store in that block. */
  readonly index: number;
}

/**
 * Find every moved store, grouped by the home it writes.
 * @param functions Every selected body, including context variants and helper blocks.
 * @returns The sites of each request written early, in body and block order.
 * @example const sites = earlyWriteSites(functions).get(request.id) ?? [];
 */
export function earlyWriteSites(
  functions: readonly MachineFunction[],
): ReadonlyMap<string, readonly EarlyWriteSite[]> {
  const sites = new Map<string, EarlyWriteSite[]>();
  for (const fn of functions)
    for (const block of fn.blocks)
      block.instructions.forEach((instruction, index) => {
        const operand = instruction.operand;
        // A marked instruction that no longer stores into a home writes no
        // home early, so it needs no occupancy.
        if (instruction.earlyWrite === undefined || operand?.kind !== "storage") return;
        const id = operand.requestId;
        sites.set(id, [...(sites.get(id) ?? []), { fn, block, index }]);
      });
  return sites;
}

/** Source positions per source function, computed once per lowering attempt. */
const positionsByFunction = new WeakMap<
  SemanticFunction,
  ReturnType<typeof sourceAccessPositions>
>();

/** Key one source span the same way the access index does. */
const spanKey = (span: SourceSpan) => JSON.stringify([span.sourceId, span.start, span.end]);

/** The one operation index a span names inside one source block, or null. */
function operationIn(fn: SemanticFunction, block: string, span: SourceSpan): number | null {
  let sites = positionsByFunction.get(fn);
  if (sites === undefined) {
    sites = sourceAccessPositions(fn);
    positionsByFunction.set(fn, sites);
  }
  const matches = sites.get(spanKey(span));
  return matches?.length === 1 && matches[0]!.position.block === block
    ? matches[0]!.position.operation
    : null;
}

/**
 * Whether an instruction plainly accesses one byte of a home. Any other access
 * to the home, such as another byte, an effect or a pointer through it, does
 * not end the wait and is checked like every other instruction.
 */
function accessesByte(instruction: MachineInstruction, id: string, offset: number): boolean {
  const operand = instruction.operand;
  return (
    operand?.kind === "storage" &&
    instruction.mode === "storage" &&
    operand.requestId === id &&
    operand.addressByte === undefined &&
    (operand.offset ?? 0) === offset
  );
}

/**
 * The positions of every instruction that runs while one moved value waits for
 * its home's next access, or null when one cannot be attributed.
 *
 * The wait is followed through every machine block that belongs to the same
 * source block, because a later pass may split a block; a path ends at the
 * next plain access to the same byte, at a block of another source block, or
 * where the body ends. A transfer that cannot be attributed, a dispatch and a
 * successor outside the body leave the wait unknown.
 */
function waitPositions(
  fn: SemanticFunction,
  { site, block }: EarlyRange,
  id: string,
): readonly number[] | null {
  const store = site.block.instructions[site.index]!;
  const offset = store.operand?.kind === "storage" ? (store.operand.offset ?? 0) : 0;
  const blocks = new Map(site.fn.blocks.map((entry) => [entry.label, entry]));
  blocks.set(site.block.label, site.block);
  const positions: number[] = [];
  const seen = new Set<string>();
  const pending: [MachineBlock, number][] = [[site.block, site.index + 1]];
  while (pending.length > 0) {
    const [machine, start] = pending.pop()!;
    let accessed = false;
    for (let at = start; at < machine.instructions.length; at += 1) {
      const instruction = machine.instructions[at]!;
      accessed = accessesByte(instruction, id, offset);
      if (accessed) break;
      if (instruction.source === null) {
        if (TRANSFERS.has(instruction.opcode)) return null;
        continue;
      }
      const operation = operationIn(fn, block, instruction.source);
      if (operation === null) return null;
      positions.push(operation);
    }
    if (accessed) continue;
    if (machine.indirectTargets !== undefined) return null;
    const edge = machine.terminator;
    const successors =
      edge.kind === "branch"
        ? [edge.target, edge.fallthrough]
        : edge.kind === "long-branch"
          ? [edge.jump.target, edge.fallthrough]
          : edge.kind === "jump" || edge.kind === "fallthrough"
            ? [edge.target]
            : [];
    for (const label of successors) {
      const next = blocks.get(label);
      if (next === undefined) return null;
      if (semanticBlockOwner(next.label, fn.blocks)?.id !== block || seen.has(label)) continue;
      seen.add(label);
      pending.push([next, 0]);
    }
  }
  return positions;
}

/** One moved store's source block and the operation range it now spans. */
interface EarlyRange {
  readonly site: EarlyWriteSite;
  readonly block: string;
  readonly first: number;
  readonly last: number;
}

/**
 * Extend a binding's sealed occupancy over the stores moved earlier into its home.
 *
 * Each moved store adds every boundary from its own position through the
 * position of the store it replaced, and the calls at those boundaries. The
 * result is then checked against the actual code: the replaced store's
 * position must already be occupied, and every instruction from the moved
 * store up to the home's next access within the same source block must be
 * attributed to an occupied position of that block. The extended occupancy is a new
 * value, never a copy of the sealed one, so consumers that only trust sealed
 * occupancy treat it conservatively.
 *
 * Every record the cleanup kept for this home must find exactly one marked
 * store that still matches it. A record whose store lost its marker, moved to
 * another body or changed span fails the check, so a home never falls back to
 * its sealed occupancy while an early write may still be in the code.
 *
 * A moved store never leaves the source block of the store it replaced: the
 * replaced store's position is looked up only inside the moved store's own
 * source block, and a position anywhere else fails the check. Within that
 * block the wait follows every machine block, so a pass that splits the block
 * is still checked instruction by instruction.
 * @param request The home the stores write.
 * @param fn The source function owning the home.
 * @param sites Every marked store into this home.
 * @param lifetime The binding's sealed occupancy.
 * @param obligations The cleanup's records for this home; each needs a site.
 * @returns The extended occupancy, the sealed one when nothing was moved, or
 *   null when any record or moved store fails its check.
 * @example const occupancy = earlyWriteOccupancy(request, fn, sites, sealed, records);
 */
export function earlyWriteOccupancy(
  request: StorageRequest,
  fn: SemanticFunction,
  sites: readonly EarlyWriteSite[],
  lifetime: ValueLifetime,
  obligations: readonly EarlyWriteObligation[],
): ValueLifetime | null {
  for (const obligation of obligations)
    if (sites.filter((site) => fulfils(site, obligation)).length !== 1) return null;
  if (sites.length === 0) return lifetime;
  const sealed = new Set(lifetime.liveAt.map(positionKey));
  const ranges: EarlyRange[] = [];
  for (const site of sites) {
    const store = site.block.instructions[site.index];
    const operand = store?.operand;
    const owner = semanticBlockOwner(site.block.label, fn.blocks);
    if (
      store?.earlyWrite === undefined ||
      store.source === null ||
      !["sta", "stx", "sty"].includes(store.opcode) ||
      store.mode !== "storage" ||
      operand?.kind !== "storage" ||
      operand.requestId !== request.id ||
      operand.addressByte !== undefined ||
      site.fn.sourceFunction === undefined ||
      bindingIdentityKey(site.fn.sourceFunction) !== bindingIdentityKey(fn.id) ||
      owner === undefined
    )
      return null;
    const first = operationIn(fn, owner.id, store.source);
    const last = operationIn(fn, owner.id, store.earlyWrite.through);
    if (
      first === null ||
      last === null ||
      first > last ||
      !sealed.has(positionKey({ block: owner.id, operation: last }))
    )
      return null;
    ranges.push({ site, block: owner.id, first, last });
  }
  const occupied = new Map(lifetime.liveAt.map((position) => [positionKey(position), position]));
  // Calls the home now spans: every call inside an added range, and every call
  // at a position the moved value waits through before its next access.
  const spanned: SemanticPosition[] = [];
  for (const { block, first, last } of ranges)
    for (let operation = first; operation <= last; operation += 1) {
      const position: SemanticPosition = Object.freeze({ block, operation });
      occupied.set(positionKey(position), position);
      spanned.push(position);
    }
  for (const range of ranges) {
    const waited = waitPositions(fn, range, request.id);
    if (waited === null) return null;
    for (const operation of waited) {
      if (!occupied.has(positionKey({ block: range.block, operation }))) return null;
      spanned.push({ block: range.block, operation });
    }
  }
  const calls = new Map(lifetime.callsCrossed.map((span) => [spanKey(span), span]));
  const blocks = new Map(fn.blocks.map((block) => [block.id, block]));
  for (const position of spanned) {
    const operation = blocks.get(position.block)?.operations[position.operation];
    if (operation?.kind === "call" || operation?.kind === "indirect-call")
      calls.set(spanKey(operation.span), operation.span);
  }
  return Object.freeze({
    function: lifetime.function,
    value: lifetime.value,
    definition: lifetime.definition,
    liveAt: Object.freeze([...occupied.values()]),
    callsCrossed: Object.freeze([...calls.values()]),
  });
}
