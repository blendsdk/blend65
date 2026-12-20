import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SourceSpan } from "../project/types.js";
import { startupStateLayout } from "../layout/startup-status.js";
import {
  literalResolver,
  profileFor,
  valueDefinitions,
} from "../semantic/aggregate-place-proof.js";
import type { CallOperation, SemanticFunction, SemanticOperation } from "../semantic/operations.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import { machineStorageAccesses } from "../storage/interference.js";
import type {
  StorageBinder,
  StorageInventory,
  StorageProfile,
  StorageRequest,
} from "../storage/storage-types.js";
import { directCallSites, plainEntryLabel } from "./call-site-facts.js";
import { BYTE_WINDOW_CHANGED, byteWindowStateMask, machineSuccessors } from "./lower-control.js";
import type {
  MachineFunction,
  MachineBlock,
  MachineInstruction,
  MachineOperand,
  MachineProgram,
} from "./machine-types.js";
import type { AppliedRule, RuleSite } from "./optimization-rules.js";
import { provedProducerAt, READS_STORAGE } from "./optimization-cleanup.js";

/** Reloading the byte restores the accumulator and its sign and zero flags. */
const RELOAD_STATE = BYTE_WINDOW_CHANGED.a | BYTE_WINDOW_CHANGED.n | BYTE_WINDOW_CHANGED.z;

/**
 * The fixed caller admits only the startup and main roots. Check that the
 * domain analysis agrees, including every helper-like source leaf.
 */
function privateDuringDelivery(program: WholeProgram): boolean {
  if (
    program.interruptContextAnalysis?.diagnostics.length !== 0 ||
    !program.executionDomains ||
    (program.interruptRoutes?.length ?? 0) !== 0
  )
    return false;
  const domains = new Map(program.executionDomains.map((entry) => [entry.function, entry.domains]));
  return (
    domains.size === program.executionDomains.length &&
    program.reachableFunctions.every((id) => {
      const active = domains.get(id);
      return active?.length === 1 && active[0] === "main";
    })
  );
}

/**
 * Do not change the instruction stream or move a home across an unknown
 * address. The covered caller computes byte arguments in a single block;
 * its direct callees cannot call back or write another private home.
 */
function fixedCaller(program: WholeProgram, profile: StorageProfile | undefined) {
  const { semantic } = program;
  const main = semantic.functions.find((fn) => fn.id === semantic.main);
  if (
    !main ||
    main.blocks.length !== 1 ||
    main.placement != null ||
    main.blocks[0]!.terminator.kind !== "return" ||
    semantic.globals.length !== 0 ||
    semantic.assets.length !== 0 ||
    semantic.loadUnits?.length !== 0
  )
    return;
  const operations = main.blocks[0]!.operations;
  const calls = operations.filter((op) => op.kind === "call");
  if (calls.length === 0) return;
  if (
    operations.some(
      (op) => op.kind !== "constant" && op.kind !== "call" && op.kind !== "memory-read",
    )
  )
    return;
  const target = profileFor(profile);
  if (!target || target.machine.ownership !== "cooperative" || target.packager.id !== "cbm-prg")
    return;
  const { residentStart, residentEnd } = target.packager;
  const called = new Set(calls.map((call) => call.callee));
  // With no fixed reservation or alignment gap the code, startup save area
  // and trailing homes pack consecutively. Allow a page per scalar operation,
  // function or argument (at most a load/store, marshal, call and result,
  // their byte homes and one skipped input). A further 4 KiB covers entry,
  // restoration, the stub and all 141 possible 11-byte BASIC snapshots.
  let units = operations.length + 1;
  for (const call of calls) units += call.arguments.length;
  const leaves = new Map(semantic.functions.map((fn) => [fn.id, fn]));
  for (const id of called) units += 1 + (leaves.get(id)?.blocks[0]?.operations.length ?? 0);
  const limit = residentStart + 4096 + units * 256;
  if (
    limit > 0x8000 ||
    program.reachableFunctions.some((id) => id !== main.id && !called.has(id)) ||
    program.roots.some((root) => root.kind !== "main" && root.kind !== "startup")
  )
    return;
  const definitions = valueDefinitions(main.blocks);
  const literal = literalResolver(definitions);
  const argumentsRead = new Set(calls.flatMap((call) => call.arguments));
  const samples = operations.filter((op) => op.kind === "memory-read");
  let firstResidentRead = limit;
  const excluded = new Set<number>();
  for (const sample of samples) {
    const value = literal(sample.address);
    if (value === undefined || sample.width !== 1 || !argumentsRead.has(sample.result)) return;
    const address = Number(value);
    if (address < 2 || address > residentEnd || (address >= 0x100 && address < 0x200)) return;
    if (address >= residentStart) firstResidentRead = Math.min(firstResidentRead, address);
    if (address <= 0x8f) excluded.add(address);
  }
  let arity = 0;
  for (const call of calls) {
    const fn = leaves.get(call.callee);
    if (
      !fn ||
      fn === main ||
      fn.placement != null ||
      fn.blocks.length !== 1 ||
      fn.blocks[0]!.terminator.kind !== "return" ||
      fn.result.kind !== "scalar" ||
      (fn.result.name !== "void" &&
        (fn.result.name !== "byte" || !call.result || !argumentsRead.has(call.result))) ||
      fn.parameters.length !== call.arguments.length ||
      fn.parameters.some(({ type }) => type.kind !== "scalar" || type.name !== "byte")
    )
      return;
    arity = Math.max(arity, fn.parameters.length);
    // A computed argument must return directly in A. A second expression
    // can require a spill in the leaf, outside the caller's writer list.
    const body = fn.blocks[0]!;
    const values = valueDefinitions(fn.blocks);
    const constant = literalResolver(values);
    for (const op of body.operations) {
      if (op.kind === "constant") continue;
      if (
        op.kind === "load" &&
        op.place.path.length === 0 &&
        fn.parameters.some(({ id }) => id === op.place.root)
      )
        continue;
      if (op.kind === "cpu-control" && (op.control === "asm_php" || op.control === "asm_plp"))
        continue;
      if (
        op.kind === "binary" &&
        op.operator === "+" &&
        values.get(op.left)?.kind === "load" &&
        constant(op.right) !== undefined &&
        body.terminator.kind === "return" &&
        body.terminator.value === op.result
      )
        continue;
      if (op.kind === "memory-write" && op.width === 1) {
        const address = constant(op.address);
        if (address !== undefined && address >= limit && address <= residentEnd) continue;
      }
      // A receiver may inspect the pushed processor status on page one.
      if (op.kind === "memory-read" && op.width === 1 && (constant(op.address) ?? 0n) >> 8n === 1n)
        continue;
      return;
    }
  }
  return {
    main,
    calls,
    samples,
    literal,
    definitions,
    leaves,
    target,
    near: firstResidentRead < limit ? firstResidentRead : undefined,
    borrowed: Math.max(0, arity + excluded.size - 1),
  };
}

/**
 * An input just beyond the image must also survive the startup captures.
 * With unplaced single-block leaves and no data, layout packs main first,
 * followed by its continuation, restoration, other leaves and the save area.
 * Count the unbound instructions before delivery and the surviving ones
 * again after cleanup. The second check must see real continuation edges.
 */
function startupSeparated(
  group: NonNullable<ReturnType<typeof fixedCaller>>,
  functions: readonly MachineFunction[],
  requests: readonly StorageRequest[],
  profile: StorageProfile,
  startup: MachineFunction | undefined,
  beforeCleanup: boolean,
): boolean {
  if (group.near === undefined) return true;
  const entry = startup?.blocks[0];
  const restore = startup?.blocks[1];
  const range = profile.zeroPage[0];
  if (
    startup?.blocks.length !== 2 ||
    entry?.terminator.kind !== "fallthrough" ||
    restore?.label !== "startup.restore" ||
    restore.terminator.kind !== "return" ||
    profile.zeroPage.length !== 1 ||
    range?.start !== 2 ||
    range.end !== 0x8f ||
    functions.some((fn) => fn.placement || fn.nmiPublicationEntry || fn.blocks.length !== 1)
  )
    return false;

  // Only formals prefer zero page. Different leaves never call one another
  // and cannot interfere. First-fit needs at most one slot per parameter
  // of the largest leaf, plus any excluded inputs. $02 needs no snapshot.
  const preferred = new Set<string>();
  for (const request of requests) {
    if (request.region === "ram") continue;
    if (
      request.storageClass !== "parameter" ||
      request.bytes !== 1 ||
      request.alignment !== 1 ||
      request.persistent ||
      request.lifetime.callsCrossed.length
    )
      return false;
    preferred.add(request.id);
  }
  if (group.borrowed > 0x8d) return false;
  let end = group.target.packager.startupAddress + startupStateLayout("full").bytes;
  for (const block of [entry, restore])
    for (const instruction of block.instructions) end += instruction.cost.bytes;
  end += restore.terminator.cost?.bytes ?? 1;
  // Each borrowed byte adds two five-byte transfers and one saved byte.
  if (preferred.size) end += group.borrowed * 11;
  const main = functions.find((fn) => fn.sourceFunction === group.main.id);
  const block = main?.blocks[0];
  if (!block || block.terminator.kind !== "jump" || entry.terminator.target !== main?.id)
    return false;
  const last = block.instructions.at(-1);
  const receiver = beforeCleanup && last ? plainEntryLabel(last) : block.terminator.target;
  const leaf = functions.find((fn) => fn.id === receiver);
  const exit = leaf?.blocks[0]?.terminator;
  for (const fn of functions) {
    const body = fn.blocks[0]!;
    if (body.terminator.kind !== "jump" && body.terminator.kind !== "return") return false;
    end += body.terminator.cost?.bytes ?? 1;
    for (const instruction of body.instructions) {
      // A load feeding an ordered output carries that output's origin. It
      // still binds to the same two-byte zero-page instruction.
      const home = storageOperand(instruction);
      end +=
        instruction.mode === "storage" &&
        home &&
        (home.offset ?? 0) === 0 &&
        preferred.has(home.requestId)
          ? 2
          : instruction.cost.bytes;
    }
  }
  // With no fixed reservation, other entry or page constraint, a sole
  // closing call becomes two adjacent fall-throughs. Never credit an
  // ordinary jump, a repeated call or a missing restoration.
  if (leaf && leaf !== main && exit) {
    if (
      beforeCleanup &&
      block.terminator.target === "startup.restore" &&
      exit.kind === "return" &&
      !leaf.observerBodies &&
      !leaf.blocks[0]!.observerBodies &&
      directCallSites([startup, ...functions], leaf)?.length === 1
    )
      end -= 7; // JSR, JMP restore and RTS
    if (
      !beforeCleanup &&
      block.terminator.continuation &&
      exit.kind === "jump" &&
      exit.continuation &&
      exit.target === "startup.restore"
    )
      end -= 6; // both continuation jumps
  }
  return end <= group.near;
}

/**
 * Only a one-byte, alignment-one preferred formal can use this bound. Counting
 * every request before projection leaves at least one free byte for that formal
 * even if all other requests are live. A completed placement with it in RAM
 * could move it alone into that byte, so the ZP-first exact search cannot spill it.
 * Count the reserved profile's union, since overlapping windows add no capacity.
 */
function deliveryStorage(
  initial: StorageInventory,
  draft: MachineProgram,
  caller: NonNullable<ReturnType<typeof fixedCaller>>,
) {
  const profile = draft.storageProfile;
  if (
    !profile ||
    (draft.storageSelection && draft.storageSelection.originalInventory !== initial) ||
    !privateDuringDelivery(initial.program)
  )
    return null;
  const zeroPage = new Set<number>();
  for (const { start, end } of profile.zeroPage) {
    if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
    for (let i = Math.max(0, start); i <= Math.min(255, end); i++) zeroPage.add(i);
  }
  // The allocator treats the two regions as independent address spaces.
  if (profile.ram.some(({ start, end }) => start <= 255 && end >= 0)) return null;
  const requests = new Map<string, StorageRequest>();
  let demand = 0;
  for (const request of [...initial.requests, ...draft.requiredStorage]) {
    if (requests.has(request.id) || !Number.isSafeInteger(request.bytes) || request.bytes < 1)
      return null;
    requests.set(request.id, request);
    if (request.region !== "ram") demand += request.bytes;
  }
  const forbidden = new Set<number>();
  for (const read of caller.samples) {
    const address = Number(caller.literal(read.address));
    if (zeroPage.has(address)) forbidden.add(address);
  }
  return demand + forbidden.size <= zeroPage.size ? { requests } : null;
}

/** Match a private, direct machine home, never an address byte or an indexed access. */
function plainHome(instruction: MachineInstruction) {
  return instruction.mode === "storage" &&
    instruction.memory.length === 0 &&
    instruction.observerOrigins === undefined
    ? storageOperand(instruction)
    : undefined;
}

/** Bind a call-time write to a parameter that is live at receiver entry in both lifetime models. */
function formalIndex(
  request: StorageRequest,
  receiver: SemanticFunction,
  draft: MachineProgram,
): number {
  const binding = request.binding;
  if (
    request.storageClass !== "parameter" ||
    !binding ||
    request.owner !== receiver.id ||
    request.lifetime.function !== receiver.id ||
    request.persistent ||
    request.activationRoot !== undefined ||
    (request.domain !== undefined && request.domain !== "main")
  )
    return -1;
  const facts = draft.storageSelection?.sourceFacts;
  const lifetimes = [request.lifetime];
  if (facts?.nonLoopBundle === "closed") {
    const narrowed = facts.functions.get(receiver)?.lifetimes.get(bindingIdentityKey(binding));
    if (narrowed) lifetimes.push(narrowed);
  }
  if (
    lifetimes.some(
      (life) =>
        !life.liveAt.some((point) => point.block === receiver.entry && point.operation === 0),
    )
  )
    return -1;
  return receiver.parameters.findIndex(({ id }) => id === binding);
}

/** Bind the one effective bus byte to both the source literal and its emitted load. */
function fixedSample(
  instruction: MachineInstruction,
  operation: SemanticOperation,
  literal: ReturnType<typeof literalResolver>,
  requireOrigin = true,
): number | undefined {
  const { opcode, mode, operand, memory, observerOrigins } = instruction;
  const origin = observerOrigins?.[0];
  const access = memory[0];
  if (
    operation.kind !== "memory-read" ||
    operation.width !== 1 ||
    operation.span !== instruction.source ||
    opcode !== "lda" ||
    (mode !== "absolute" && mode !== "zero-page") ||
    operand?.kind !== "absolute" ||
    !Number.isInteger(operand.value) ||
    operand.value < 0 ||
    operand.value > (mode === "zero-page" ? 255 : 65535) ||
    literal(operation.address) !== BigInt(operand.value) ||
    ((requireOrigin || observerOrigins !== undefined) &&
      (observerOrigins?.length !== 1 ||
        origin?.operation !== operation ||
        origin.kind !== "raw" ||
        origin.recipe !== "raw-fixed" ||
        origin.addressInput?.kind !== "constant" ||
        origin.addressInput.value !== operand.value ||
        origin.byte !== 0 ||
        origin.position !== 0 ||
        origin.length !== 1)) ||
    memory.length !== 1 ||
    access?.kind !== "read" ||
    !access.volatile ||
    access.width !== 1 ||
    access.order !== 0 ||
    access.address.kind !== "absolute" ||
    access.address.value !== operand.value
  )
    return undefined;
  return operand.value;
}

/**
 * Match each actual argument writer after cleanup and projection, including
 * retained call results and formal stores made for nested calls. Work back
 * from the last read: an address can be reused after its final sample, but
 * every earlier writer must avoid it, even across uses of a shared formal.
 * @param inventory Projected requests, including all surviving late demands.
 * @param functions Final symbolic bodies before physical placement.
 * @param profile Reserved zero-page and RAM windows.
 * @param requireOrigin Optimized forms carry additional raw-access evidence.
 * @param startup Unbound platform code for checking inputs near the save area.
 * @param reliedOnSeparation Whether cleanup depended on the tight placement bound.
 * @returns Immutable per-request exclusions, undefined outside this domain,
 * or null for a covered call whose final instructions contradict the proof.
 */
export function pendingArgumentReads(
  inventory: StorageInventory,
  functions: readonly MachineFunction[],
  profile: StorageProfile,
  requireOrigin: boolean,
  startup?: MachineFunction,
  reliedOnSeparation = false,
): StorageBinder["pendingReads"] {
  const caller = fixedCaller(inventory.program, profile);
  if (
    !caller?.samples.length ||
    !privateDuringDelivery(inventory.program) ||
    !startupSeparated(caller, functions, inventory.requests, profile, startup, false)
  )
    return reliedOnSeparation ? null : undefined;
  const { main, calls, samples, literal, definitions, leaves } = caller;
  const bodies = functions.filter((fn) => fn.sourceFunction === main.id);
  const block = bodies[0]?.blocks[0];
  if (bodies.length !== 1 || bodies[0]?.blocks.length !== 1 || !block) return null;
  const requests = new Map(inventory.requests.map((request) => [request.id, request]));
  const assigned = new Map(calls.map((call) => [call.span, call]));
  if (assigned.size !== calls.length || requests.size !== inventory.requests.length) return null;
  const inputs = new Set(calls.flatMap((call) => call.arguments));
  const pending = new Set<number>();
  const exclusions = new Map<string, Set<number>>();
  let sample = samples.length;
  for (let index = block.instructions.length - 1; index >= 0; index--) {
    const instruction = block.instructions[index]!;
    if (instruction.memory.length !== 0) {
      const read = samples[--sample];
      if (!read) return null;
      const address = fixedSample(instruction, read, literal, requireOrigin);
      if (address === undefined) return null;
      pending.add(address);
      continue;
    }
    if (!pending.size) continue;
    // A nested leaf may publish source outputs, but must not introduce
    // another private writer before the caller finishes sampling.
    if (instruction.opcode === "jsr") {
      const call = instruction.source && assigned.get(instruction.source);
      const label = plainEntryLabel(instruction);
      const target = functions.find((fn) => fn.id === label);
      if (
        !call ||
        !target ||
        target.sourceFunction !== call.callee ||
        target.blocks.length !== 1 ||
        target.blocks[0]!.instructions.some(
          (op) => op.opcode === "jsr" || (op.operand?.kind === "storage" && op.opcode !== "lda"),
        )
      )
        return null;
      continue;
    }
    if (
      instruction.opcode === "lda" &&
      (plainHome(instruction) || instruction.mode === "immediate")
    )
      continue;
    if (instruction.opcode !== "sta") return null;
    const operand = plainHome(instruction);
    const request = operand && requests.get(operand.requestId);
    if (
      !operand ||
      !request ||
      request.bytes !== 1 ||
      (operand.offset ?? 0) !== 0 ||
      request.persistent ||
      request.activationRoot !== undefined ||
      (request.domain !== undefined && request.domain !== "main")
    )
      return null;
    if (request.storageClass === "parameter") {
      const call = instruction.source && assigned.get(instruction.source);
      if (
        !call ||
        call.callee !== request.owner ||
        !leaves.get(call.callee)?.parameters.some((p) => p.id === request.binding)
      )
        return null;
    } else {
      // Saving the result in A uses either the existing planned home (when
      // another call follows) or a lowering temporary. Authenticate the
      // planned form against the very call that produced this saved byte.
      const plannedResult = request.storageClass === "return-stage";
      const value =
        request.storageClass === "argument-stage" || plannedResult
          ? request.value
          : request.storageClass === "temporary" && request.value?.startsWith("retained-value:")
            ? request.value.slice("retained-value:".length)
            : null;
      if (
        !value ||
        request.owner !== main.id ||
        !inputs.has(value) ||
        request.source !== instruction.source ||
        definitions.get(value)?.span !== request.source ||
        (plannedResult &&
          (!request.source ||
            assigned.get(request.source)?.result !== value ||
            request.lifetime.function !== main.id ||
            request.lifetime.value !== value ||
            !request.lifetime.callsCrossed.length))
      )
        return null;
    }
    const group = exclusions.get(request.id) ?? new Set<number>();
    for (const address of pending) group.add(address);
    exclusions.set(request.id, group);
  }
  if (sample !== 0) return null;
  if (!exclusions.size) return;
  return Object.freeze(
    [...exclusions].map(([requestId, bytes]) =>
      Object.freeze({
        requestId,
        addresses: Object.freeze([...bytes].sort((a, b) => a - b)),
      }),
    ),
  );
}

/**
 * Distinct names alone do not separate symbolic homes. The allocator
 * needs either a crossed call or overlapping entry lives.
 */
function disjointHome(
  instruction: MachineInstruction,
  caller: SemanticFunction,
  receiver: SemanticFunction,
  call: CallOperation,
  formal: StorageRequest,
  storage: NonNullable<ReturnType<typeof deliveryStorage>>,
  draft: MachineProgram,
): boolean {
  const { opcode } = instruction;
  const home = plainHome(instruction);
  if (!home || (opcode !== "lda" && opcode !== "sta")) return false;
  const other = storage.requests.get(home.requestId);
  const offset = home.offset ?? 0;
  if (
    !other ||
    other === formal ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset >= other.bytes ||
    other.activationRoot !== undefined ||
    other.domain !== formal.domain ||
    other.persistent
  )
    return false;
  if (other.owner === receiver.id)
    return (
      opcode === "sta" &&
      instruction.source === call.span &&
      other.binding !== formal.binding &&
      formalIndex(other, receiver, draft) >= 0
    );
  if (
    other.owner !== caller.id ||
    other.lifetime.function !== caller.id ||
    !other.lifetime.callsCrossed.includes(call.span)
  )
    return false;
  const facts = draft.storageSelection?.sourceFacts;
  if (other.binding && facts?.nonLoopBundle === "closed") {
    const narrowed = facts.functions.get(caller)?.lifetimes.get(bindingIdentityKey(other.binding));
    if (narrowed && !narrowed.callsCrossed.includes(call.span)) return false;
  }
  return true;
}

/**
 * An internal branch can forward a load into the first block, but a fresh
 * call never followed that edge. Even a later load can become the first
 * instruction if a parameter copy ahead of it disappears.
 */
function hasEntryPredecessor(fn: MachineFunction): boolean {
  const entry = fn.blocks[0];
  return (
    entry !== undefined && fn.blocks.some((block) => machineSuccessors(block).includes(entry.label))
  );
}

/**
 * A parameter copy at entry may disappear during cleanup. Look past it and
 * an independent index initialization for a load that must survive: either
 * an ordered output consumes it, or it supplies the accumulator to an add.
 * Never infer a flag contract from the call itself.
 */
function receiverOverwritesState(receiver: MachineFunction): boolean {
  const first = receiver.blocks[0];
  if (!first || hasEntryPredecessor(receiver)) return false;
  const entry = first.instructions;
  let at = 0;
  if (
    entry[0]?.opcode === "lda" &&
    entry[1]?.opcode === "sta" &&
    storageOperand(entry[1]) !== undefined
  )
    at += 2;
  if (entry[at]?.opcode === "ldy" && entry[at]?.mode === "immediate") at++;
  const load = entry[at];
  const next = entry[at + 1];
  if (
    load?.opcode !== "lda" ||
    !provedProducerAt(entry, at, receiver, "a") ||
    (byteWindowStateMask(load.uses) & RELOAD_STATE) !== 0
  )
    return false;
  return (
    (next?.opcode === "sta" &&
      next.mode === "absolute" &&
      next.memory.some((effect) => effect.kind === "write" && effect.volatile)) ||
    (next?.opcode === "clc" && entry[at + 2]?.opcode === "adc")
  );
}

/**
 * Keep the existing delivery decision outside complete fixed argument groups.
 * In particular, staging an indirect load instead can move a store onto the
 * address selected at run time. Neither form proves that address disjoint.
 */
function ordinaryProducer(
  fn: MachineFunction,
  block: MachineBlock,
  pair: { load: number; store: number },
  pairs: readonly { load: number; store: number }[],
) {
  const load = block.instructions[pair.load]!;
  const store = block.instructions[pair.store]!;
  const source = storageOperand(load)!;
  const target = storageOperand(store)!;
  if (
    load.observerOrigins !== undefined ||
    store.observerOrigins !== undefined ||
    !(
      source.requestId.includes(":argument-stage:") || source.requestId.includes(":retained-value:")
    ) ||
    pairs.some(
      (other) =>
        other !== pair &&
        storageOperand(block.instructions[other.load]!)?.requestId === source.requestId &&
        storageOperand(block.instructions[other.store]!)?.requestId === target.requestId,
    )
  )
    return;
  const reads = fn.blocks.flatMap((item) =>
    item.instructions.filter((op) => {
      const home = storageOperand(op);
      return (
        home?.requestId === source.requestId &&
        READS_STORAGE.has(op.opcode) &&
        (home.offset ?? 0) === (source.offset ?? 0)
      );
    }),
  );
  if (reads.length !== 1) return;
  const producer = block.instructions.findLastIndex(
    (op, at) =>
      at < pair.load && storageOperand(op)?.requestId === source.requestId && op.opcode === "sta",
  );
  const saved = block.instructions[producer];
  if (
    !saved ||
    saved.observerOrigins !== undefined ||
    (storageOperand(saved)?.offset ?? 0) !== (source.offset ?? 0) ||
    !provedProducerAt(block.instructions, producer - 1, fn, "a")
  )
    return;
  for (let at = producer + 1; at < pair.store; at++) {
    const op = block.instructions[at]!;
    const home = storageOperand(op);
    if (
      op.opcode === "jsr" ||
      (op.opcode === "sta" &&
        home?.requestId === target.requestId &&
        (home.offset ?? 0) === (target.offset ?? 0))
    )
      return;
  }
  return producer;
}

/**
 * Deliver a byte argument directly from its private stage into the callee's
 * parameter home. The producer store is retargeted and the later
 * `lda stage; sta parameter` pair disappears. Only a one-byte argument whose
 * stage has this single read and does not cross a call qualifies. The retargeted
 * store keeps the delivery store's call span so the preserved-guard proof sees
 * a call-time parameter write; the pointer-delivery windows locate their chain
 * by identity. Missing pre-projection evidence keeps the staged form.
 * @param items Mainline bodies after register folding.
 * @param semanticFor Original source owner of each machine body.
 * @param draft Reserved storage profile and late demands of this lowering.
 * @param initial Original storage inventory before removing unused stages.
 * @returns Rewritten functions and the exact removed instruction pairs.
 */
export function argumentDelivery(
  items: readonly MachineFunction[],
  semanticFor: (fn: MachineFunction) => SemanticFunction | undefined,
  draft: MachineProgram,
  initial?: StorageInventory,
): {
  readonly functions: readonly MachineFunction[];
  readonly applied: readonly AppliedRule[];
  /** Recheck a close input against the real surviving continuation and code size. */
  readonly reliedOnSeparation?: true;
} {
  const applied: AppliedRule[] = [];
  if (
    !initial ||
    !items.some((fn) => fn.blocks.some((b) => b.instructions.some((i) => i.opcode === "jsr")))
  )
    return { functions: items, applied };
  // An inconsistent root is not an ordinary, unsupported source shape:
  // neither delivery rule can use the incomplete domain information.
  if (
    initial.program.roots.some(
      (root) =>
        root.kind === "interrupt" &&
        !initial.program.executionDomains?.some(
          (entry) => entry.function === root.function && entry.domains.includes(root.domain),
        ),
    )
  )
    return { functions: items, applied };
  // An empty receiver has no entry instruction to prove an overwrite.
  // Preserve its ordinary call sequence; placement still checks the
  // surviving stores independently.
  const candidate = items.some((fn) => fn.blocks.length === 1 && !fn.blocks[0]!.instructions.length)
    ? undefined
    : fixedCaller(initial.program, draft.storageProfile);
  const group =
    candidate &&
    draft.storageProfile &&
    (candidate.near === undefined ||
      startupSeparated(
        candidate,
        items,
        [...initial.requests, ...draft.requiredStorage],
        draft.storageProfile,
        draft.startup,
        true,
      ))
      ? candidate
      : undefined;
  const storage = group && deliveryStorage(initial, draft, group);
  if (storage === null) return { functions: items, applied };
  const active = new Map(items.map((fn) => [fn.id, fn]));
  if (active.size !== items.length) return { functions: items, applied };
  const reached = new Set(initial.program.reachableFunctions);
  const accesses =
    storage &&
    machineStorageAccesses([
      draft.startup,
      ...draft.functions.map((fn) => active.get(fn.id) ?? fn),
    ]);
  const functions = items.map((fn) => {
    const semantic = semanticFor(fn);
    if (
      !semantic ||
      fn.sourceFunction !== semantic.id ||
      (group && !reached.has(semantic.id)) ||
      !fn.blocks.some((b) => b.instructions.some((i) => i.opcode === "jsr"))
    )
      return fn;
    const definitions = valueDefinitions(semantic.blocks);
    const literal = literalResolver(definitions);
    const calls = new Map<SourceSpan, CallOperation | null>();
    for (const body of semantic.blocks)
      for (const op of body.operations)
        if (op.kind === "call") calls.set(op.span, calls.has(op.span) ? null : op);
    const sites: RuleSite[] = [];
    const spans: SourceSpan[] = [];
    let savedBytes = 0;
    const blocks = fn.blocks.map((block) => {
      const remove = new Set<number>();
      const retarget = new Map<
        number,
        { readonly operand: MachineOperand; readonly source: SourceSpan | null }
      >();
      for (let index = 0; index < block.instructions.length; index += 1) {
        const jsr = block.instructions[index]!;
        const label = plainEntryLabel(jsr);
        if (jsr.opcode !== "jsr") continue;
        const target = label && active.get(label);
        const receiver = target && semanticFor(target);
        const call = jsr.source && calls.get(jsr.source);
        const pairs: { load: number; store: number }[] = [];
        for (let cursor = index - 1; cursor >= 1; cursor -= 2) {
          const load = block.instructions[cursor - 1]!,
            store = block.instructions[cursor]!;
          const source = storageOperand(load),
            destination = storageOperand(store);
          if (
            source === undefined ||
            destination === undefined ||
            load.opcode !== "lda" ||
            store.opcode !== "sta" ||
            (storage
              ? storage.requests.get(destination.requestId)?.storageClass !== "parameter"
              : !destination.requestId.includes(":parameter:"))
          )
            break;
          pairs.push({ load: cursor - 1, store: cursor });
        }
        /** Use a bound source and receiver for the entire fixed group, including nested calls. */
        const producerFor = (pair: { load: number; store: number }) => {
          if (!storage || !accesses) return ordinaryProducer(fn, block, pair, pairs);
          if (
            !call ||
            !target ||
            !receiver ||
            target.sourceFunction !== receiver.id ||
            !reached.has(receiver.id) ||
            call.callee !== receiver.id ||
            receiver === semantic ||
            call.arguments.length !== receiver.parameters.length
          )
            return;
          // The binder will exclude each later fixed sample from the writer's
          // final home. Indexed, indirect and implicit accesses lack that proof.
          const canCross = (instruction: MachineInstruction, formal: StorageRequest): boolean => {
            const { mode, operand, memory, observerOrigins } = instruction;
            if (mode === "immediate")
              return (
                memory.length === 0 &&
                observerOrigins === undefined &&
                (operand?.kind === "immediate" ||
                  (operand?.kind === "label" && operand.addressByte !== undefined))
              );
            const read = observerOrigins?.[0]?.operation;
            if (read?.kind !== "memory-read")
              return disjointHome(instruction, semantic, receiver, call, formal, storage, draft);
            const address = fixedSample(instruction, read, literal);
            return (
              definitions.get(read.result) === read &&
              call.arguments.includes(read.result) &&
              address !== undefined
            );
          };
          const load = block.instructions[pair.load]!,
            store = block.instructions[pair.store]!;
          const source = plainHome(load);
          const destination = plainHome(store);
          if (!source || !destination) return;
          const saved = storage.requests.get(source.requestId);
          const formal = storage.requests.get(destination.requestId);
          if (!saved || !formal) return;
          const parameter = formalIndex(formal, receiver, draft);
          const value = call.arguments[parameter];
          const definition = value === undefined ? undefined : definitions.get(value);
          const references = accesses.get(saved.id);
          if (
            !definition ||
            saved.source !== definition.span ||
            saved.owner !== semantic.id ||
            saved.binding !== null ||
            saved.persistent ||
            saved.activationRoot !== undefined ||
            saved.domain !== formal.domain ||
            saved.bytes !== 1 ||
            saved.region !== "ram" ||
            saved.lifetime.function !== semantic.id ||
            !(
              (saved.storageClass === "argument-stage" && saved.value === value) ||
              (saved.storageClass === "temporary" && saved.value === `retained-value:${value}`)
            ) ||
            formal.bytes !== 1 ||
            formal.alignment !== 1 ||
            formal.pageSafeIndirect ||
            formal.region === "ram" ||
            (source.offset ?? 0) !== 0 ||
            (destination.offset ?? 0) !== 0 ||
            load.source !== call.span ||
            store.source !== call.span ||
            references?.length !== 2 ||
            references[1]?.instruction !== load ||
            references.some((entry) => entry.function !== fn)
          )
            return;
          const producer = block.instructions.indexOf(references[0]!.instruction);
          if (producer < 1 || producer >= pair.load) return;
          const producerInstruction = block.instructions[producer]!;
          const produced = plainHome(producerInstruction);
          const sample = block.instructions[producer - 1];
          if (
            produced?.requestId !== saved.id ||
            (produced.offset ?? 0) !== 0 ||
            producerInstruction.opcode !== "sta" ||
            producerInstruction.source !== saved.source ||
            !provedProducerAt(block.instructions, producer - 1, fn, "a") ||
            sample.source !== saved.source ||
            (definition.kind === "memory-read" &&
              fixedSample(sample, definition, literal) === undefined) ||
            (block === fn.blocks[0] &&
              sample.opcode === "lda" &&
              storageOperand(sample) !== undefined &&
              hasEntryPredecessor(fn)) ||
            remove.has(producer) ||
            remove.has(pair.load) ||
            remove.has(pair.store) ||
            retarget.has(producer)
          )
            return;
          let changesState = false;
          for (let at = producer + 1; at < pair.load; at++) {
            if (remove.has(at)) continue;
            const instruction = block.instructions[at]!;
            const changed = retarget.get(at);
            const surviving = changed ? { ...instruction, ...changed } : instruction;
            if (!canCross(surviving, formal)) return;
            if ((byteWindowStateMask(surviving.defines) & RELOAD_STATE) !== 0) changesState = true;
          }
          if (pair.store === index - 1 && changesState && !receiverOverwritesState(target)) return;
          return producer;
        };
        // Decide fixed groups in execution order. By the final reload we know
        // which earlier pairs survive to overwrite the sampled byte or flags.
        for (const pair of storage ? pairs.reverse() : pairs) {
          const producer = producerFor(pair);
          if (
            producer === undefined ||
            remove.has(producer) ||
            remove.has(pair.load) ||
            remove.has(pair.store) ||
            retarget.has(producer)
          )
            continue;
          const producerInstruction = block.instructions[producer]!;
          const load = block.instructions[pair.load]!;
          const store = block.instructions[pair.store]!;
          const destination = storageOperand(store)!;
          retarget.set(
            producer,
            Object.freeze({
              operand: Object.freeze({
                kind: "storage",
                requestId: destination.requestId,
                offset: destination.offset ?? 0,
              }),
              // The write to the callee parameter home is part of the call
              // delivery, so it carries the call's source span.
              source: store.source,
            }),
          );
          remove.add(pair.load);
          remove.add(pair.store);
          sites.push(
            Object.freeze({ block: block.label, index: pair.load }),
            Object.freeze({ block: block.label, index: pair.store }),
          );
          spans.push(producerInstruction.source ?? load.source!, load.source!, store.source!);
          savedBytes += load.cost.bytes + store.cost.bytes;
        }
      }
      if (remove.size === 0) return block;
      return Object.freeze({
        ...block,
        instructions: Object.freeze(
          block.instructions.flatMap((instruction, at) => {
            if (remove.has(at)) return [];
            const change = retarget.get(at);
            return [
              change === undefined
                ? instruction
                : Object.freeze({
                    ...instruction,
                    operand: change.operand,
                    ...(change.source === null ? {} : { source: change.source }),
                  }),
            ];
          }),
        ),
      });
    });
    if (sites.length === 0) return fn;
    applied.push(
      Object.freeze({
        ruleId: "cleanup.argument-delivery",
        functions: Object.freeze([semantic]),
        changed: Object.freeze(sites),
        obligations: Object.freeze([
          Object.freeze({
            kind: "source-equivalence",
            sites: Object.freeze(spans),
          }),
          Object.freeze({
            kind: "cost",
            before: Object.freeze({
              component: "B",
              value: String(savedBytes),
            }),
            after: Object.freeze({ component: "B", value: "0" }),
          }),
        ]),
      }),
    );
    return Object.freeze({ ...fn, blocks: Object.freeze(blocks) });
  });
  return {
    functions,
    applied,
    ...(group?.near === undefined ? {} : { reliedOnSeparation: true as const }),
  };
}

/** One direct storage operand, ignoring byte-split address forms. */
function storageOperand(
  instruction: MachineInstruction,
): Extract<MachineOperand, { readonly kind: "storage" }> | undefined {
  return instruction.operand?.kind === "storage" && instruction.operand.addressByte === undefined
    ? instruction.operand
    : undefined;
}
