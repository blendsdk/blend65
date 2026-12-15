import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { deriveLocalStorageLifetimes } from "../semantic/local-storage-lifetimes.js";
import { semanticBlockOwner } from "../machine/semantic-block-owner.js";
import { potentialValueInputs } from "../semantic/value-lifetimes.js";
import type { SemanticFunction } from "../semantic/operations.js";
import type { SemanticPosition, ValueLifetime, WholeProgram } from "../semantic/whole-program.js";
import { narrowBindingRequests, positionKey, sourceAccessPositions } from "./interference.js";
import type { MachineStorageAccess } from "./interference.js";
import type { StorageRequest } from "./storage-types.js";

/** Machine request classes that hold one operation's value or its private scratch. */
const VALUE_CLASSES = new Set<StorageRequest["storageClass"]>(["temporary", "pointer"]);

/**
 * Whether an instruction forms the request's address rather than reading or
 * writing its bytes. Once the address escapes, a callee may read or write the
 * storage through a pointer, and those accesses are not visible here.
 */
const formsAddress = ({ operand }: MachineStorageAccess["instruction"], id: string) =>
  operand?.kind === "storage" && operand.requestId === id && operand.addressByte !== undefined;

/** The machine block holding each instruction, per emitted body. */
const instructionBlocks = new WeakMap<
  MachineStorageAccess["function"],
  ReadonlyMap<MachineStorageAccess["instruction"], string>
>();

/**
 * Whether an access executes in the source block it is attributed to.
 *
 * An instruction keeps the source span of the operation it serves, but lowering
 * may place it elsewhere: a loop-invariant value, for example, is computed once
 * in the loop's preheader under the span of its first use inside the loop. Its
 * span then names a position the instruction does not execute at, so only an
 * access whose machine block belongs to the attributed source block counts.
 */
function executesAt(access: MachineStorageAccess, fn: SemanticFunction, block: string): boolean {
  let blocks = instructionBlocks.get(access.function);
  if (blocks === undefined) {
    const owned = new Map<MachineStorageAccess["instruction"], string>();
    for (const machineBlock of access.function.blocks)
      for (const instruction of machineBlock.instructions)
        owned.set(instruction, machineBlock.label);
    blocks = owned;
    instructionBlocks.set(access.function, blocks);
  }
  const label = blocks.get(access.instruction);
  return label !== undefined && semanticBlockOwner(label, fn.blocks)?.id === block;
}

/** Key one source span the same way the access index does. */
const spanKey = (span: {
  readonly sourceId: string;
  readonly start: number;
  readonly end: number;
}) => JSON.stringify([span.sourceId, span.start, span.end]);

/** One narrowable function's values, and which values each value feeds. */
interface OwnerFacts {
  readonly fn: SemanticFunction;
  readonly lifetimes: ReadonlyMap<string, ValueLifetime>;
  readonly consumers: ReadonlyMap<string, readonly string[]>;
}

/**
 * Owners whose machine storage may be narrowed: ordinary functions that run only
 * in the main execution domain and are not entered from outside the call graph.
 */
function ordinaryOwners(program: WholeProgram): ReadonlyMap<string, OwnerFacts> {
  const excluded = new Set(
    program.roots
      .filter((root) => root.kind === "callable" || root.kind === "interrupt")
      .map((root) => bindingIdentityKey(root.function)),
  );
  const owners = new Map<string, OwnerFacts>();
  for (const fn of program.semantic.functions) {
    const key = bindingIdentityKey(fn.id);
    const domains = program.executionDomains?.find(
      (entry) => bindingIdentityKey(entry.function) === key,
    )?.domains;
    if (excluded.has(key) || domains === undefined || domains.some((domain) => domain !== "main"))
      continue;
    const lifetimes = new Map<string, ValueLifetime>();
    for (const lifetime of program.lifetimes)
      if (bindingIdentityKey(lifetime.function) === key) lifetimes.set(lifetime.value, lifetime);
    const consumers = new Map<string, string[]>();
    for (const block of fn.blocks)
      for (const operation of block.operations) {
        if (!("result" in operation) || typeof operation.result !== "string") continue;
        for (const input of potentialValueInputs(operation))
          consumers.set(input, [...(consumers.get(input) ?? []), operation.result]);
      }
    owners.set(key, { fn, lifetimes, consumers });
  }
  return owners;
}

/**
 * Every position at which a value computed from the seeds is live.
 *
 * Lowering may represent a value by the home it was read from, or by the home
 * of a value it was computed from (a zero-extended byte, say), and read that
 * home wherever the value is used. Such a read keeps the source span of the
 * operation that loaded the bytes, not the position where it executes. A home
 * therefore stays occupied wherever any value derived from its contents is
 * still live; this over-approximates every forwarded representation without
 * depending on how lowering chose one.
 */
function derivedPositions(
  owner: OwnerFacts,
  seeds: readonly string[],
): ReadonlyMap<string, SemanticPosition> | null {
  const positions = new Map<string, SemanticPosition>();
  const seen = new Set<string>();
  const pending = [...seeds];
  while (pending.length > 0) {
    const value = pending.pop()!;
    if (seen.has(value)) continue;
    seen.add(value);
    const lifetime = owner.lifetimes.get(value);
    if (lifetime === undefined) return null;
    for (const position of lifetime.liveAt) positions.set(positionKey(position), position);
    pending.push(...(owner.consumers.get(value) ?? []));
  }
  return positions;
}

/**
 * Every call at a position where the home is occupied, including a call that
 * consumes the value as an argument and a call that defines it. A value's own
 * lifetime lists only calls it survives, but its home is still occupied while
 * a consuming call's arguments are marshalled and while a defining call runs,
 * so the callee's frame must not overlay it at those calls either.
 */
function callsAt(
  fn: SemanticFunction,
  positions: Iterable<SemanticPosition>,
): ValueLifetime["callsCrossed"] {
  const blocks = new Map(fn.blocks.map((block) => [block.id, block]));
  const calls = [];
  for (const { block, operation } of positions) {
    const candidate = blocks.get(block)?.operations[operation];
    if (candidate?.kind === "call" || candidate?.kind === "indirect-call")
      calls.push(candidate.span);
  }
  return Object.freeze(calls);
}

/** Replace a lifetime's occupancy, keeping its identity fields and deriving its calls. */
function occupying(
  fn: SemanticFunction,
  lifetime: ValueLifetime,
  positions: ReadonlyMap<string, SemanticPosition>,
): ValueLifetime {
  const liveAt = Object.freeze([...positions.values()]);
  return Object.freeze({ ...lifetime, liveAt, callsCrossed: callsAt(fn, liveAt) });
}

/**
 * Give each machine temporary the lifetime of the source value it serves.
 *
 * Lowering records a temporary against the operation that requested it, but
 * declares it live across the whole function, so a function with many
 * independent steps keeps one private home per step. A temporary is narrowed
 * to the positions where that operation's result, or any value computed from
 * it, is live, only when every instruction that touches it belongs to the same
 * function, is attributed to one of those positions and does not take its
 * address. Anything else, including storage shared between operations or
 * reachable through a pointer, keeps its conservative whole-function lifetime.
 * @param program Checked program whose value lifetimes and CFG positions are authoritative.
 * @param requests Complete declarations, including machine-discovered demand.
 * @param accesses Every actual operand and memory-effect reference after cleanup.
 * @returns The same requests, with proved temporaries carrying their value occupancy.
 * @example const narrowed = valueScopedTemporaries(program, requests, machineStorageAccesses(bodies));
 */
export function valueScopedTemporaries(
  program: WholeProgram,
  requests: readonly StorageRequest[],
  accesses: ReadonlyMap<string, readonly MachineStorageAccess[]>,
): readonly StorageRequest[] {
  const owners = ordinaryOwners(program);
  const sites = new Map<string, ReturnType<typeof sourceAccessPositions>>();
  const positions = (owner: string, fn: SemanticFunction) => {
    let entry = sites.get(owner);
    if (entry === undefined) {
      entry = sourceAccessPositions(fn);
      sites.set(owner, entry);
    }
    return entry;
  };
  return requests.map((request) => {
    const owner = bindingIdentityKey(request.owner);
    const facts = owners.get(owner);
    if (
      facts === undefined ||
      !VALUE_CLASSES.has(request.storageClass) ||
      request.binding !== null ||
      request.persistent === true ||
      request.pageSafeIndirect === true ||
      request.activationRoot !== undefined ||
      (request.domain !== undefined && request.domain !== "main") ||
      request.source === null
    )
      return request;
    const site = positions(owner, facts.fn).get(spanKey(request.source));
    const operation = site?.length === 1 ? site[0]!.operation : null;
    const value =
      operation !== null && "result" in operation && typeof operation.result === "string"
        ? operation.result
        : null;
    const lifetime = value === null ? undefined : facts.lifetimes.get(value);
    const occupied = value === null ? null : derivedPositions(facts, [value]);
    if (lifetime === undefined || occupied === null) return request;
    for (const access of accesses.get(request.id) ?? []) {
      const caller = access.function.sourceFunction;
      const source = access.instruction.source;
      if (
        caller === undefined ||
        source === null ||
        bindingIdentityKey(caller) !== owner ||
        formsAddress(access.instruction, request.id)
      )
        return request;
      const matches = positions(owner, facts.fn).get(spanKey(source));
      if (
        matches?.length !== 1 ||
        !occupied.has(positionKey(matches[0]!.position)) ||
        !executesAt(access, facts.fn, matches[0]!.position.block)
      )
        return request;
    }
    return Object.freeze({ ...request, lifetime: occupying(facts.fn, lifetime, occupied) });
  });
}

/**
 * Give private source locals and parameters their access-complete occupancy in
 * the direct build, using the same covered-access proof as size selection, and
 * extend it to every position where a value read from or stored into the
 * binding, or computed from one, is live.
 * @param program Checked program; its sealed binding lifetimes are derived here.
 * @param requests Complete declarations, including machine-discovered demand.
 * @param accesses Every actual operand and memory-effect reference after cleanup.
 * @returns The same requests, with covered bindings carrying their occupancy.
 * @example const narrowed = coveredLocalRequests(program, requests, accesses);
 */
export function coveredLocalRequests(
  program: WholeProgram,
  requests: readonly StorageRequest[],
  accesses: ReadonlyMap<string, readonly MachineStorageAccess[]>,
): readonly StorageRequest[] {
  const lifetimes = deriveLocalStorageLifetimes(program);
  const owners = ordinaryOwners(program);
  const covered = narrowBindingRequests(
    program,
    (owner) => {
      const facts = owners.get(owner);
      return facts === undefined
        ? undefined
        : {
            function: facts.fn,
            lifetime: (key) => {
              const lifetime = lifetimes.get(key);
              return lifetime !== undefined && bindingIdentityKey(lifetime.function) === owner
                ? lifetime
                : undefined;
            },
          };
    },
    requests,
    accesses,
  );
  return covered.map((request, index) => {
    if (request === requests[index] || request.binding === null) return request;
    const facts = owners.get(bindingIdentityKey(request.owner));
    if (facts === undefined) return requests[index]!;
    // The covered-access proof places each access by its source span alone.
    const sites = sourceAccessPositions(facts.fn);
    const misplaced = (accesses.get(request.id) ?? []).some((access) => {
      const source = access.instruction.source;
      const matches = source === null ? undefined : sites.get(spanKey(source));
      return matches?.length !== 1 || !executesAt(access, facts.fn, matches[0]!.position.block);
    });
    if (misplaced) return requests[index]!;
    const key = bindingIdentityKey(request.binding);
    const seeds: string[] = [];
    for (const block of facts.fn.blocks)
      for (const operation of block.operations) {
        if (operation.kind === "load" && bindingIdentityKey(operation.place.root) === key)
          seeds.push(operation.result);
        if (operation.kind === "store" && bindingIdentityKey(operation.place.root) === key)
          seeds.push(operation.value);
      }
    const derived = derivedPositions(facts, seeds);
    if (derived === null) return requests[index]!;
    const occupied = new Map(request.lifetime.liveAt.map((at) => [positionKey(at), at]));
    for (const [at, position] of derived) occupied.set(at, position);
    return Object.freeze({ ...request, lifetime: occupying(facts.fn, request.lifetime, occupied) });
  });
}
