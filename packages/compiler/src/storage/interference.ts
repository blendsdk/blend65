import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { BindingId } from "../frontend/semantic-types.js";
import type { SourceSpan } from "../project/types.js";
import type { SemanticFunction, SemanticOperation } from "../semantic/operations.js";
import type { IndirectTargetSets } from "../semantic/function-targets.js";
import { interruptDepthAt, interruptExecutionContexts } from "../semantic/interrupt-contexts.js";
import type {
  InterruptExecutionContext,
  InterruptExecutionContexts,
} from "../semantic/interrupt-contexts.js";
import {
  functionEntryContext,
  interruptCodeContexts,
  interruptExecutedBlocks,
  interruptExecutionKey,
  interruptMaterializations,
  interruptRetainedBlocks,
} from "../semantic/interrupt-context-facts.js";
import type { WholeProgram, SemanticPosition, ValueLifetime } from "../semantic/whole-program.js";
import {
  shorterObjectLifetimes,
  validLocalStorageLifetime,
} from "../semantic/local-storage-lifetimes.js";
import { machineSuccessors } from "../machine/lower-control.js";
import type {
  MachineFunction,
  MachineInstruction,
  MachineSourceFacts,
} from "../machine/machine-types.js";
import { semanticBlockOwner } from "../machine/semantic-block-owner.js";
import { hasHandlerSideIrqInstall } from "./inventory.js";
import { addressFormedBindings, isExposed } from "./run-time-read-protection.js";
import type {
  HelperCallDemand,
  InterferenceEdge,
  IrqOverlapFacts,
  StorageInventory,
  StorageRequest,
  SelectedHelperUse,
} from "./storage-types.js";

/** Actual symbolic access site; display names and memory-effect arrays alone are not authority. */
export interface MachineStorageAccess {
  /** Exact emitted body or startup that owns this instruction. */
  readonly function: MachineFunction;
  /** Original symbolic instruction, including address bytes and ordered effects. */
  readonly instruction: MachineInstruction;
}

/**
 * Index all function-storage references before binding or demand projection.
 * @param functions Every emitted body, including startup and helper blocks.
 * @returns One entry per actual request/instruction pair, including effect-only uses.
 */
export function machineStorageAccesses(
  functions: readonly MachineFunction[],
): ReadonlyMap<string, readonly MachineStorageAccess[]> {
  const accesses = new Map<string, MachineStorageAccess[]>();
  for (const fn of functions)
    for (const block of fn.blocks)
      for (const instruction of block.instructions) {
        const ids = new Set<string>();
        const operand = instruction.operand;
        if (operand?.kind === "storage" || operand?.kind === "indirect-y")
          ids.add(operand.requestId);
        for (const effect of instruction.memory) {
          if (effect.address.kind === "storage" || effect.address.kind === "indirect-y")
            ids.add(effect.address.requestId);
        }
        for (const id of ids) {
          const entries = accesses.get(id) ?? [];
          entries.push({ function: fn, instruction });
          accesses.set(id, entries);
        }
      }
  return accesses;
}

/** One exact source operation, or a terminator whose lowering uses the owner span. */
export interface AccessPosition {
  /** Original CFG boundary; no machine address is substituted for a source position. */
  readonly position: SemanticPosition;
  /** Null represents a terminator whose selector uses the whole owner span. */
  readonly operation: SemanticOperation | null;
}

/** Index source associations once, retaining ambiguity instead of choosing a convenient match. */
export function sourceAccessPositions(
  fn: SemanticFunction,
): ReadonlyMap<string, readonly AccessPosition[]> {
  const result = new Map<string, AccessPosition[]>();
  const add = (
    source: SourceSpan,
    position: SemanticPosition,
    operation: SemanticOperation | null,
  ) => {
    const key = JSON.stringify([source.sourceId, source.start, source.end]);
    const entries = result.get(key) ?? [];
    entries.push({ position, operation });
    result.set(key, entries);
  };
  for (const block of fn.blocks) {
    block.operations.forEach((operation, index) =>
      add(operation.span, { block: block.id, operation: index }, operation),
    );
    const edge = block.terminator;
    if (edge.kind === "branch" || (edge.kind === "return" && edge.value !== null))
      add(fn.id.span, { block: block.id, operation: block.operations.length }, null);
  }
  return result;
}

/**
 * Admit producer-sealed binding occupancy only when every selected access is covered.
 * Unknown source association, foreign backing, callable/domain entries or a missing
 * proof retains the original request. Machine snapshots and spills are never narrowed.
 * @param facts Validated original source packets; placed globals do not replace that source.
 * @param requests Complete retained selected declarations and machine demand.
 * @param accesses Actual startup/body/helper operand and memory-effect references.
 * @param extend Occupancy the selected code needs beyond the sealed occupancy.
 * @returns Original requests or covered binding copies, preserving every other constraint.
 */
export function coveredBindingRequests(
  facts: MachineSourceFacts,
  requests: readonly StorageRequest[],
  accesses: ReadonlyMap<string, readonly MachineStorageAccess[]>,
  extend?: OccupancyExtension,
): readonly StorageRequest[] {
  if (facts.nonLoopBundle !== "closed") return requests;
  const byOwner = new Map(
    [...facts.functions].map(([fn, packet]) => [bindingIdentityKey(fn.id), packet]),
  );
  return narrowBindingRequests(
    facts.program,
    (owner) => {
      const packet = byOwner.get(owner);
      return packet === undefined
        ? undefined
        : { function: packet.function, lifetime: (key) => packet.lifetimes.get(key) };
    },
    requests,
    accesses,
    extend,
  );
}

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
 * @param access One actual access and the emitted body that owns it.
 * @param fn The source function the access is attributed to.
 * @param block The source block named by the access's attributed position.
 * @returns True when the access's machine block belongs to that source block.
 * @example if (!executesAt(access, fn, site.position.block)) return request;
 */
export function executesAt(
  access: MachineStorageAccess,
  fn: SemanticFunction,
  block: string,
): boolean {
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

/** Instructions that replace a byte without reading it. */
const STORES = new Set(["sta", "stx", "sty"]);

/**
 * The calls that give a home a complete new value, so that its old bytes need not last until then.
 *
 * Such a call returns a whole record or array into the home. Every path of the called function
 * returns a complete one, and elements it never filled are unspecified, so nothing promises the
 * old bytes. They could still be read through an address. So each byte of the home's address in
 * this body must go into the result pointer of the next call and nowhere else: it is stored once,
 * and then the accumulator is loaded again or the call follows, which takes no value in a
 * register. Nor may this body use that pointer itself.
 * @param fn One finished body of the home's owner.
 * @param request The home.
 * @returns Those calls, or none when the old value could be read in another way.
 */
function replacingCalls(
  fn: MachineFunction,
  { id, binding }: StorageRequest,
): ReadonlySet<MachineInstruction> {
  const calls = new Map<MachineInstruction, string>();
  const used = new Set<string>();
  for (const { instructions } of fn.blocks) {
    let pointer: string | undefined;
    for (const [at, instruction] of [...instructions.entries()].reverse()) {
      const { opcode, operand, resultCalls = [] } = instruction;
      if (opcode === "jsr") {
        const relation = resultCalls.length === 1 ? resultCalls[0]!.relation : undefined;
        const to = relation?.destination.kind === "place" ? relation.destination.place : undefined;
        const same = binding && to && bindingIdentityKey(to.root) === bindingIdentityKey(binding);
        pointer = same && to.path.length === 0 ? relation?.pointerRequestId : undefined;
        if (pointer !== undefined) calls.set(instruction, pointer);
      }
      if (operand?.kind !== "storage" && operand?.kind !== "indirect-y") continue;
      if (operand.kind === "indirect-y" || !STORES.has(opcode)) used.add(operand.requestId);
      if (operand.kind !== "storage" || operand.requestId !== id || !operand.addressByte) continue;
      const [store, next] = instructions.slice(at + 1, at + 3);
      const into = store?.opcode === "sta" && store.operand?.kind === "storage" && store.operand;
      const over = next?.opcode === "lda" || next?.opcode === "jsr";
      if (opcode !== "lda" || !into || into.requestId !== pointer || !over) return new Set();
    }
  }
  return new Set([...calls.values()].some((one) => used.has(one)) ? [] : calls.keys());
}

/**
 * Whether a home keeps a value across an instruction that may overwrite its bytes, at a place
 * where its occupancy does not claim them.
 *
 * That every access lies inside the occupancy does not show this: a store and the read of its
 * value may lie in two parts of it, with a call in the gap between them. So this follows the
 * bytes through the finished code, backwards from each read to the stores it can see, and asks
 * about every call and every use of a home on the way. It knows nothing of the passes that
 * moved code, so it holds for all of them.
 *
 * An indexed store ends no byte's value, since the byte it writes is not known here. Bytes read
 * through a pointer count as read where the address is formed. A call that replaces the whole
 * value ends every byte, see {@link replacingCalls}; the call itself must still lie inside the
 * occupancy. A call may also go to a block of this same function, which then jumps through a
 * function value: what that block reads is needed at the call. The way of an argument from the
 * caller's store to the call is not followed.
 * @param fn One finished body of the home's owner.
 * @param request The home.
 * @param claimed Whether the occupancy covers the place an instruction runs at.
 * @returns True when other storage could overwrite a value the code still reads.
 */
function losesValue(
  fn: MachineFunction,
  request: StorageRequest,
  claimed: (instruction: MachineInstruction) => boolean,
): boolean {
  const needed = new Map<string, ReadonlySet<number>>();
  const replacing = replacingCalls(fn, request);
  for (let changed = true; changed; ) {
    changed = false;
    for (const block of [...fn.blocks].reverse()) {
      const next = machineSuccessors(block);
      const live = new Set(next.flatMap((label) => [...(needed.get(label) ?? [])]));
      for (const instruction of [...block.instructions].reverse()) {
        const { opcode, operand, mode } = instruction;
        const home = operand?.kind === "storage" ? operand : undefined;
        if (live.size > 0 && (opcode === "jsr" || home) && !claimed(instruction)) return true;
        if (replacing.has(instruction)) live.clear();
        const inside = opcode === "jsr" && operand?.kind === "label" && needed.get(operand.label);
        for (const at of inside || []) live.add(at);
        if (home?.requestId !== request.id || (home.addressByte && replacing.size > 0)) continue;
        const exact = mode === "storage" && home.addressByte === undefined;
        for (let at = 0; at < request.bytes; at += 1) {
          if (exact && at !== (home.offset ?? 0)) continue;
          if (!STORES.has(opcode)) live.add(at);
          else if (exact) live.delete(at);
        }
      }
      changed ||= live.size !== (needed.get(block.label)?.size ?? 0);
      needed.set(block.label, live);
    }
  }
  return false;
}

/**
 * Occupancy the selected code needs beyond a binding's sealed occupancy.
 * Returns the sealed lifetime when nothing extends it, a new lifetime when the
 * code needs more, or null when the extension cannot be proved; null keeps the
 * request's declared lifetime. `shorter` tells that the given lifetime is the
 * shorter one of a record or array that is replaced as a whole.
 */
export type OccupancyExtension = (
  request: StorageRequest,
  lifetime: ValueLifetime,
  fn: SemanticFunction,
  shorter: boolean,
) => ValueLifetime | null;

/** Source function and sealed binding occupancy available for one owner. */
export interface BindingOccupancy {
  /** Checked source function owning the bindings. */
  readonly function: SemanticFunction;
  /** Sealed occupancy of one private binding key, when produced. */
  readonly lifetime: (key: string) => ValueLifetime | undefined;
}

/**
 * Narrow private bindings to their sealed occupancy when every actual access is covered, and no
 * value in the finished code waits for its read at a place the occupancy leaves to others.
 * Unknown source association, foreign backing, callable/domain entries or a missing
 * proof retains the original request. Machine snapshots and spills are never narrowed.
 *
 * A record or array first tries the shorter occupancy that begins where a complete new object
 * is built, extended back to the first field value the cleanup computed into it early. When an
 * access still falls outside it, the sealed occupancy is tried instead.
 * @param program Original checked source owning every sealed lifetime.
 * @param occupancy Source function and binding occupancy for one owner key.
 * @param requests Complete retained declarations and machine demand.
 * @param accesses Actual startup/body/helper operand and memory-effect references.
 * @param extend Occupancy the selected code needs beyond the sealed occupancy;
 *   the sealed occupancy itself is still validated before any extension.
 * @returns Original requests or covered binding copies, preserving every other constraint.
 * @example narrowBindingRequests(program, (owner) => occupancyFor(owner), requests, accesses)
 */
export function narrowBindingRequests(
  program: WholeProgram,
  occupancy: (owner: string) => BindingOccupancy | undefined,
  requests: readonly StorageRequest[],
  accesses: ReadonlyMap<string, readonly MachineStorageAccess[]>,
  extend?: OccupancyExtension,
): readonly StorageRequest[] {
  const sites = new Map<string, ReadonlyMap<string, readonly AccessPosition[]>>();
  const excluded = new Set(
    program.roots
      .filter((root) => root.kind === "callable" || root.kind === "interrupt")
      .map((root) => bindingIdentityKey(root.function)),
  );
  const matching = (key: string, source: SourceSpan | null) =>
    (source && sites.get(key)?.get(JSON.stringify([source.sourceId, source.start, source.end]))) ??
    [];
  const narrowed = (request: StorageRequest, shorter: boolean): StorageRequest => {
    if (
      (request.storageClass !== "local" && request.storageClass !== "parameter") ||
      request.binding === null ||
      request.persistent ||
      request.pageSafeIndirect ||
      request.activationRoot !== undefined ||
      (request.domain !== undefined && request.domain !== "main")
    )
      return request;
    const owner = bindingIdentityKey(request.owner);
    const packet = occupancy(owner);
    const domains = program.executionDomains?.find(
      (entry) => bindingIdentityKey(entry.function) === owner,
    )?.domains;
    const key = bindingIdentityKey(request.binding);
    const wider = packet?.lifetime(key);
    const replaced = shorter ? shorterObjectLifetimes(program).get(key) : undefined;
    const sealed = wider && (replaced ?? wider);
    if (
      packet === undefined ||
      excluded.has(owner) ||
      domains === undefined ||
      domains.some((domain) => domain !== "main") ||
      sealed === undefined ||
      !validLocalStorageLifetime(program, key, sealed)
    )
      return request;
    const lifetime =
      extend === undefined ? sealed : extend(request, sealed, packet.function, sealed === replaced);
    if (lifetime === null) return request;
    if (!sites.has(owner)) sites.set(owner, sourceAccessPositions(packet.function));
    const occupied = new Set(lifetime.liveAt.map(positionKey));
    for (const access of accesses.get(request.id) ?? []) {
      const caller = access.function.sourceFunction;
      const source = access.instruction.source;
      if (caller === undefined || source === null) return request;
      const callerKey = bindingIdentityKey(caller);
      if (callerKey !== owner && !sites.has(callerKey)) {
        const callerFunction = occupancy(callerKey)?.function;
        if (callerFunction === undefined) return request;
        sites.set(callerKey, sourceAccessPositions(callerFunction));
      }
      const matches = matching(callerKey, source);
      if (matches.length !== 1) return request;
      const site = matches[0]!;
      if (callerKey === owner) {
        if (
          !occupied.has(positionKey(site.position)) ||
          !executesAt(access, packet.function, site.position.block)
        )
          return request;
        continue;
      }
      // Only actual direct-call stores into this callee parameter are incoming
      // delivery. Foreign object reads/writes are not silently recast as marshals.
      const operand = access.instruction.operand;
      if (
        request.storageClass !== "parameter" ||
        site.operation?.kind !== "call" ||
        bindingIdentityKey(site.operation.callee) !== owner ||
        !packet.function.parameters.some((parameter) => bindingIdentityKey(parameter.id) === key) ||
        !["sta", "stx", "sty"].includes(access.instruction.opcode) ||
        operand?.kind !== "storage" ||
        access.instruction.mode !== "storage" ||
        operand.requestId !== request.id ||
        operand.addressByte !== undefined ||
        (operand.offset ?? 0) < 0 ||
        (operand.offset ?? 0) >= request.bytes ||
        access.instruction.memory.some(
          (effect) =>
            (effect.address.kind === "storage" || effect.address.kind === "indirect-y") &&
            effect.address.requestId === request.id &&
            (effect.kind !== "write" || effect.address.kind !== "storage"),
        ) ||
        !occupied.has(positionKey({ block: packet.function.entry, operation: 0 }))
      )
        return request;
    }
    // Everything above looks at single accesses. A life can have gaps, also that of a plain
    // variable that gets a new value, so what lies between a store and its read counts as well.
    // The declared lifetime is always safe: it claims every place and every call of the function.
    for (const fn of new Set((accesses.get(request.id) ?? []).map((use) => use.function))) {
      const claimed = (instruction: MachineInstruction) =>
        matching(owner, instruction.source).some(
          ({ position }) =>
            occupied.has(positionKey(position)) &&
            executesAt({ function: fn, instruction }, packet.function, position.block),
        );
      if (losesValue(fn, request, claimed)) return request;
    }
    return Object.freeze({ ...request, lifetime });
  };
  return requests.map((request) => {
    const first = narrowed(request, true);
    return first === request ? narrowed(request, false) : first;
  });
}

/**
 * Keep canonical helper conflicts except bindings already proved dead at this exact operation.
 * This does not shorten helper outputs, staging, snapshots or scratch lifetimes.
 * @param facts Original selected packets, or undefined for the canonical path.
 * @param requests Actual complete selected inventory, not its reference declarations.
 * @param rootAware Whether existing specialization distinguishes activation roots.
 * @returns A context-specific lookup sharing one source-position index per lowering attempt.
 */
export function helperLiveRequestQuery(
  facts: MachineSourceFacts | undefined,
  requests: readonly StorageRequest[],
  rootAware: boolean,
): (use: SelectedHelperUse) => readonly string[] {
  const byOwner = new Map<string, StorageRequest[]>();
  for (const request of requests) {
    const key = bindingIdentityKey(request.owner);
    const entries = byOwner.get(key) ?? [];
    entries.push(request);
    byOwner.set(key, entries);
  }
  const sourceSites = new Map(
    facts?.program.semantic.functions.map((fn) => [
      bindingIdentityKey(fn.id),
      sourceAccessPositions(fn),
    ]) ?? [],
  );
  return (use) => {
    const helper = new Set(use.requestIds);
    const owner = bindingIdentityKey(use.caller);
    const canonical = (byOwner.get(owner) ?? []).filter(
      (request) =>
        (!rootAware || request.activationRoot === use.activationRoot) && !helper.has(request.id),
    );
    const sites = sourceSites
      .get(owner)
      ?.get(JSON.stringify([use.source.sourceId, use.source.start, use.source.end]));
    if (facts?.nonLoopBundle !== "closed" || sites?.length !== 1 || sites[0]!.operation === null)
      return Object.freeze(canonical.map((request) => request.id));
    const position = positionKey(sites[0]!.position);
    return Object.freeze(
      canonical
        .filter((request) => {
          if (
            (request.storageClass !== "local" && request.storageClass !== "parameter") ||
            request.binding === null ||
            request.persistent ||
            request.pageSafeIndirect ||
            (request.domain ?? "main") !== use.domain ||
            request.activationRoot !== use.activationRoot ||
            !validLocalStorageLifetime(
              facts.program,
              bindingIdentityKey(request.binding),
              request.lifetime,
            )
          )
            return true;
          return (
            request.lifetime.liveAt.some((point) => positionKey(point) === position) ||
            request.lifetime.callsCrossed.some((source) => sameSpan(source, use.source))
          );
        })
        .map((request) => request.id),
    );
  };
}

/** Compare stable identities without locale-dependent collation. */
function compareText(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left), Buffer.from(right));
}

/** Render a semantic position as a set key. */
export function positionKey(position: {
  readonly block: string;
  readonly operation: number;
}): string {
  return `${position.block}:${position.operation}`;
}

/** Check whether two spans identify the same source operation. */
function sameSpan(left: SourceSpan, right: SourceSpan): boolean {
  return left.sourceId === right.sourceId && left.start === right.start && left.end === right.end;
}

/** Check whether two requests can be live together inside one function. */
function lifetimesOverlap(left: StorageRequest, right: StorageRequest): boolean {
  if (bindingIdentityKey(left.owner) !== bindingIdentityKey(right.owner)) return false;
  if (left.domain !== right.domain) return false;
  if (left.activationRoot !== right.activationRoot) return false;
  const leftPositions = new Set(left.lifetime.liveAt.map(positionKey));
  return right.lifetime.liveAt.some((position) => leftPositions.has(positionKey(position)));
}

/** Find every proved callee at one direct or indirect call site. */
function calleesAtSpan(
  fn: Pick<SemanticFunction, "blocks">,
  span: SourceSpan,
  indirectTargets: IndirectTargetSets | undefined,
): readonly BindingId[] {
  for (const block of fn.blocks) {
    for (const operation of block.operations) {
      if (!sameSpan(operation.span, span)) continue;
      if (operation.kind === "call") return [operation.callee];
      if (operation.kind === "indirect-call") return indirectTargets?.get(operation) ?? [];
    }
  }
  return [];
}

/** Collect a callee and every function it may call. */
function reachableCallees(
  start: BindingId,
  callGraph: ReadonlyMap<string, readonly BindingId[]>,
): ReadonlySet<string> {
  const found = new Set<string>();
  const pending = [start];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined) break;
    const key = bindingIdentityKey(current);
    if (found.has(key)) continue;
    found.add(key);
    for (const callee of callGraph.get(key) ?? []) pending.push(callee);
  }
  return found;
}

/** Identify a source body's storage instance without conflating separate roots. */
function storageInstanceKey(
  owner: string,
  context: Pick<StorageRequest, "domain" | "activationRoot">,
): string {
  return JSON.stringify([owner, context.domain ?? null, context.activationRoot ?? null]);
}

/**
 * Follow the actual fixed callee ABI, not the original caller's root. A retained
 * caller may reuse an observed helper; that helper's own descriptor then governs
 * its nested calls. Emission demands select code, never certify an invocation.
 */
function selectedReachableCallees(
  start: BindingId,
  context: InterruptExecutionContext,
  program: WholeProgram,
  contexts: InterruptExecutionContexts,
  retained: InterruptExecutionContexts,
  functions: ReadonlyMap<string, SemanticFunction>,
): ReadonlySet<string> {
  // Executed-block facts apply only to NMI programs. IRQ-only analysis has no
  // reached-block proof, so its ordinary transitive calls must stay visible.
  const hasNmiRoute = program.interruptRoutes?.some(({ sink }) => sink.domain === "nmi") === true;
  const proof = hasNmiRoute ? program.interruptContextAnalysis : undefined;
  const found = new Set<string>();
  const visited = new Set<string>();
  const pending = [{ key: bindingIdentityKey(start), context }];
  while (pending.length > 0) {
    const current = pending.pop()!;
    const selected = functionEntryContext(current.key, current.context, contexts, true);
    const execution = interruptExecutionKey(current.key, selected);
    if (visited.has(execution)) continue;
    visited.add(execution);
    found.add(storageInstanceKey(current.key, selected));
    const body = functions.get(current.key);
    if (body === undefined) continue;
    const retainedBody = (retained.get(current.key) ?? []).some(
      (entry) => interruptExecutionKey(current.key, entry) === execution,
    );
    const blocks = retainedBody
      ? interruptRetainedBlocks(body, program)
      : proof === undefined
        ? body.blocks
        : interruptExecutedBlocks(
            body,
            (proof.contexts.get(current.key) ?? []).filter(
              (entry) =>
                entry.domain === selected.domain &&
                entry.activationRoot === selected.activationRoot,
            ),
            proof,
          );
    for (const block of blocks) {
      for (const operation of block.operations) {
        const targets =
          operation.kind === "call"
            ? [operation.callee]
            : operation.kind === "indirect-call"
              ? (program.indirectTargets?.get(operation) ?? [])
              : [];
        for (const target of targets) {
          pending.push({
            key: bindingIdentityKey(target),
            context: interruptDepthAt(selected, operation, program),
          });
        }
      }
    }
  }
  return found;
}

/** Add one canonical undirected edge unless it already exists. */
function addEdge(
  edges: Map<string, InterferenceEdge>,
  leftId: string,
  rightId: string,
  reason: InterferenceEdge["reason"],
): void {
  if (leftId === rightId) return;
  const [left, right] = compareText(leftId, rightId) <= 0 ? [leftId, rightId] : [rightId, leftId];
  const key = `${left}\u0000${right}`;
  const existing = edges.get(key);
  if (existing?.reason === "lifetime") return;
  edges.set(key, Object.freeze({ left, right, reason }));
}

/**
 * Build exact same-function lifetime conflicts and caller/callee overlap conflicts.
 *
 * A value which crosses a call conflicts with storage owned by the direct callee and its
 * transitive callees. This prevents a nested call from overwriting a still-live caller value.
 *
 * An inventory that asks for it also keeps every private value off the bytes a read of a
 * run-time address may find, whatever their lives, functions and interrupts are. Two exposed
 * objects may still share, and so may two private values.
 */
export function buildInterference(
  inventory: StorageInventory,
  helperCalls: readonly HelperCallDemand[] = [],
  irqOverlap?: IrqOverlapFacts,
): readonly InterferenceEdge[] {
  const edges = new Map<string, InterferenceEdge>();
  const functions = new Map(
    inventory.program.semantic.functions.map((fn) => [bindingIdentityKey(fn.id), fn]),
  );
  const executions = new Map<string, Pick<SemanticFunction, "blocks">>(functions);
  const hasNmiRoutes = inventory.program.interruptRoutes?.some(({ sink }) => sink.domain === "nmi");
  const executed =
    (inventory.program.interruptRoutes?.length ?? 0) > 0
      ? interruptExecutionContexts(inventory.program)
      : new Map();
  const retained = hasNmiRoutes ? interruptMaterializations(inventory.program).contexts : new Map();
  const contexts = interruptCodeContexts(executed, retained);
  const rootAware = hasNmiRoutes || hasHandlerSideIrqInstall(inventory.program, contexts);
  const globals = new Map(
    inventory.program.semantic.globals.map((global) => [bindingIdentityKey(global.id), global]),
  );
  for (const initializer of inventory.program.initializers ?? []) {
    const global = globals.get(bindingIdentityKey(initializer.binding));
    if (global !== undefined) executions.set(bindingIdentityKey(initializer.binding), global);
  }
  const callGraph = new Map(
    inventory.program.callGraph.map(
      (entry) => [bindingIdentityKey(entry.function), entry.callees] as const,
    ),
  );
  for (const initializer of inventory.program.initializers ?? []) {
    callGraph.set(bindingIdentityKey(initializer.binding), initializer.callees);
  }

  const formed =
    inventory.separateExposed === true ? addressFormedBindings(inventory.program.semantic) : null;
  for (let leftIndex = 0; leftIndex < inventory.requests.length; leftIndex += 1) {
    const left = inventory.requests[leftIndex]!;
    for (let rightIndex = leftIndex + 1; rightIndex < inventory.requests.length; rightIndex += 1) {
      const right = inventory.requests[rightIndex]!;
      if (formed !== null && isExposed(left, formed) !== isExposed(right, formed))
        addEdge(edges, left.id, right.id, "exposure");
      if (lifetimesOverlap(left, right)) addEdge(edges, left.id, right.id, "lifetime");
      if (left.persistent === true || right.persistent === true) {
        addEdge(edges, left.id, right.id, "lifetime");
      }
      // IRQ can interrupt any mainline instruction. Private homes from those two
      // invocations must not overlay, even when they belong to the same source helper.
      if (
        left.domain !== undefined &&
        right.domain !== undefined &&
        left.domain !== right.domain &&
        (left.domain === "main" ||
          right.domain === "main" ||
          left.domain === "nmi" ||
          right.domain === "nmi")
      ) {
        addEdge(edges, left.id, right.id, "call-overlap");
      }
    }
  }

  for (const callerRequest of inventory.requests) {
    const owner = executions.get(bindingIdentityKey(callerRequest.owner));
    if (owner === undefined) continue;
    const entries = rootAware
      ? (contexts.get(bindingIdentityKey(callerRequest.owner)) ?? []).filter(
          (entry) =>
            entry.domain === (callerRequest.domain ?? "main") &&
            entry.activationRoot === callerRequest.activationRoot,
        )
      : [];
    for (const callSpan of callerRequest.lifetime.callsCrossed) {
      const call =
        entries.length === 0
          ? undefined
          : owner.blocks
              .flatMap((block) => block.operations)
              .find(
                (operation) =>
                  (operation.kind === "call" || operation.kind === "indirect-call") &&
                  sameSpan(operation.span, callSpan),
              );
      for (const callee of calleesAtSpan(owner, callSpan, inventory.program.indirectTargets)) {
        const activeCallees =
          entries.length === 0 || call === undefined
            ? reachableCallees(callee, callGraph)
            : new Set(
                entries.flatMap((entry) => [
                  ...selectedReachableCallees(
                    callee,
                    interruptDepthAt(entry, call, inventory.program),
                    inventory.program,
                    contexts,
                    retained,
                    functions,
                  ),
                ]),
              );
        for (const calleeRequest of inventory.requests) {
          if (
            entries.length > 0 && call !== undefined
              ? activeCallees.has(
                  storageInstanceKey(bindingIdentityKey(calleeRequest.owner), calleeRequest),
                )
              : activeCallees.has(bindingIdentityKey(calleeRequest.owner)) &&
                callerRequest.domain === calleeRequest.domain &&
                callerRequest.activationRoot === calleeRequest.activationRoot
          ) {
            addEdge(edges, callerRequest.id, calleeRequest.id, "call-overlap");
          }
        }
      }
    }
  }

  const requestsById = new Set(inventory.requests.map(({ id }) => id));
  for (const helper of helperCalls) {
    for (const liveRequestId of helper.liveRequestIds) {
      if (!requestsById.has(liveRequestId)) continue;
      for (const helperRequestId of helper.helperRequestIds) {
        if (requestsById.has(helperRequestId)) {
          addEdge(edges, liveRequestId, helperRequestId, "call-overlap");
        }
      }
    }
  }

  if (irqOverlap !== undefined) {
    const requestsByRoot = new Map<string, StorageRequest[]>();
    for (const request of inventory.requests) {
      if (request.activationRoot === undefined || request.id.startsWith("interrupt-link:"))
        continue;
      const members = requestsByRoot.get(request.activationRoot) ?? [];
      members.push(request);
      requestsByRoot.set(request.activationRoot, members);
    }
    const byId = new Set(inventory.requests.map(({ id }) => id));
    for (const [left, right] of irqOverlap.rootPairs) {
      for (const first of requestsByRoot.get(left) ?? []) {
        for (const second of requestsByRoot.get(right) ?? []) {
          addEdge(edges, first.id, second.id, "call-overlap");
        }
      }
    }
    for (const [left, right] of irqOverlap.linkPairs) {
      if (byId.has(left) && byId.has(right)) addEdge(edges, left, right, "call-overlap");
    }
    for (const [link, root] of irqOverlap.linkRootPairs) {
      if (!byId.has(link)) continue;
      for (const request of requestsByRoot.get(root) ?? []) {
        addEdge(edges, link, request.id, "call-overlap");
      }
    }
  }

  return Object.freeze(
    [...edges.values()].sort(
      (left, right) => compareText(left.left, right.left) || compareText(left.right, right.right),
    ),
  );
}
