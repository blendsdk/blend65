import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SourceSpan } from "../project/types.js";
import { shorterObjectLifetimes } from "../semantic/local-storage-lifetimes.js";
import type { SemanticPlace } from "../semantic/operations.js";
import type { ValueLifetime } from "../semantic/whole-program.js";
import type { StorageRequest } from "../storage/storage-types.js";
import { earlyWriteOccupancy } from "../storage/early-write-occupancy.js";
import {
  CONTROL_OPCODES,
  isExposed,
  isProtectedPlace,
  STORE_OPCODES,
} from "../storage/run-time-read-protection.js";
import type { EarlyWriteObligation } from "../storage/early-write-occupancy.js";
import { nmosInstructionForm } from "../target/nmos6510.js";
import {
  LOAD_FOR_STORE,
  privateHome,
  privateTemporary,
  windowCovered,
  type ReferenceIndex,
  type SourceReadContext,
} from "./copy-forward-source-reads.js";
import { calleeRewritesRegister } from "./call-site-facts.js";
import { bindingLabel } from "./lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineObserverOrigin,
  MachineRegister,
} from "./machine-types.js";
import type { RuleSite } from "./optimization-rules.js";

/**
 * Compute a value straight into the variable that receives it.
 *
 * Lowering parks a computed value before it knows where the value goes:
 * `ADC #1; STA t; ...; LDA t; STA d`. When `t` is a private temporary read
 * exactly once and that read only copies it into `d`, the expert writes
 * `ADC #1; STA d; ...` and keeps no temporary. This rewrite does that: the store
 * into the temporary is retargeted to the destination, and the reload with the
 * old store disappears.
 *
 * The destination is now written earlier, by the length of the window, so the
 * rewrite is refused unless that cannot be observed:
 *
 * - **No access to the destination byte in the window**, by its own name, by
 *   a memory effect, through a pointer, at a raw address or from a called body.
 *   A frame home whose address is never formed can only be named directly, and
 *   one no other body touches cannot be reached by a call either. Any other
 *   destination refuses every call and every pointer or raw access in the window.
 * - **No asynchronous observer.** A destination that is not private to this
 *   mainline body is only admitted when no interrupt route or externally
 *   callable root can exist.
 * - **The destination's home stays its own.** Storage may share a frame home
 *   with a value whose occupancy ends before the destination's begins. When the
 *   destination's sealed occupancy already covers the semantic position of
 *   every instruction from the early write through the old store, nothing more
 *   is needed. Otherwise the moved store is marked with the old store's span,
 *   the rewrite also returns a separate record of it, and storage extends the
 *   home's occupancy back to the early write only while the record still finds
 *   its marked store; the rewrite is taken only when that extension already
 *   checks out on the rewritten block. A record or array that is built anew also
 *   has a shorter occupancy, which storage prefers. A store that only this one
 *   does not cover always moves, and is always marked and recorded.
 *   Store and reload are always paired
 *   inside one machine block, so the moved store never leaves it. The moved
 *   store takes the temporary store's source span, so every later narrowing
 *   that checks accesses against occupancy sees the write where it now
 *   executes.
 * - **Nothing used the reload.** The register the reload filled and the N and Z
 *   flags it set must be dead after the old store, because both instructions go.
 *   A following call proves the register dead only when the called body opens
 *   by overwriting it.
 *
 * Volatile accesses do not move: the producer stays where it is, and a
 * destination store carrying a volatile effect is never moved.
 *
 * The counter of a recognized counted loop is never a destination. The loop's
 * facts, and every check that proves a rewrite of that loop, find the counter's
 * first value by the store that wrote it in the source; a value computed
 * straight into the counter would hide that store and cost the whole rewrite.
 *
 * **Order at a read of a run-time address.** Such a read may find any byte the
 * program declared or exposed, so the build check compares, block by block, the
 * order of every store to those bytes and every access that marks a point in
 * time. A store into a protected destination that moves past such an access
 * changes that order. The rewrite counts those moves; when it is asked to keep
 * the order, it leaves those stores where they are and still takes every other
 * site. Only the finished candidate knows whether the check runs, and the check
 * compares the candidate with a reference that makes moves of its own, so the
 * build asks for the order only after the check refused a pair in which one
 * side made such a move; it then builds the reference and the candidate again,
 * both keeping the order.
 */

/** What the build check compares at a read of a run-time address. */
export interface ComparedOrder {
  /** Binding identity keys of every root whose address the program forms. */
  readonly formed: ReadonlySet<string>;
  /** Binding identity keys of every module variable. */
  readonly globals: ReadonlySet<string>;
  /** Leave a protected store in place rather than move it past a compared access. */
  readonly keep: boolean;
}

/** Program and proof facts one body's rewrite needs. */
export interface DestinationProofs {
  /** Shared program, target and occupancy facts. */
  readonly context: SourceReadContext;
  /** Reference facts gathered over every body before this rewrite. */
  readonly index: ReferenceIndex;
  /** Whether interrupt code or an external caller may run while mainline code does. */
  readonly asynchronous: boolean;
  /** Every body in the program, indexed by the entry label a call names. */
  readonly bodies: ReadonlyMap<string, MachineFunction>;
  /** Whether N and Z are dead from one position of one block of the body. */
  readonly flagsDeadAt: (block: MachineBlock, start: number) => boolean;
  /**
   * Binding identities of every counter a recognized counted loop owns. Loop
   * facts and the checks that prove loop rewrites read a counter's start and
   * step as the source wrote them, so a counter is never a destination.
   */
  readonly loopCounters: ReadonlySet<string>;
  /** What a read of a run-time address compares, and whether to keep that order. */
  readonly order: ComparedOrder;
}

/** Where the reloaded value is finally stored. */
type Destination =
  | {
      readonly kind: "frame";
      readonly request: StorageRequest;
      readonly offset: number;
      /** Some instruction forms the home's address, so a pointer may reach it. */
      readonly addressed: boolean;
      /** Never addressed and touched by no other body while this one runs. */
      readonly private: boolean;
    }
  | { readonly kind: "module"; readonly label: string; readonly offset: number };

/** Classify the old destination store, or refuse it. */
function destinationOf(
  proofs: DestinationProofs,
  fn: MachineFunction,
  store: MachineInstruction,
): Destination | null {
  const { context, index } = proofs;
  const operand = store.operand;
  if (store.memory.some((effect) => effect.volatile || effect.address.kind !== "symbolic"))
    return null;
  if (store.mode === "storage" && operand?.kind === "storage") {
    if (operand.addressByte !== undefined || store.memory.length !== 0) return null;
    const request = context.requests.find(({ id }) => id === operand.requestId);
    if (
      request === undefined ||
      request.binding === null ||
      (request.storageClass !== "local" && request.storageClass !== "parameter") ||
      request.persistent === true ||
      request.activationRoot !== undefined ||
      (request.domain !== undefined && request.domain !== "main") ||
      index.effectRequests.has(request.id) ||
      proofs.loopCounters.has(bindingIdentityKey(request.binding)) ||
      fn.sourceFunction === undefined ||
      bindingIdentityKey(request.owner) !== bindingIdentityKey(fn.sourceFunction)
    )
      return null;
    const addressed = index.addressed.has(request.id);
    return {
      kind: "frame",
      request,
      offset: operand.offset ?? 0,
      addressed,
      private: !addressed && privateHome(index, request, fn.id),
    };
  }
  if (store.mode === "absolute" && operand?.kind === "label") {
    if (
      operand.addressByte !== undefined ||
      operand.transform !== undefined ||
      operand.addressTransform !== undefined ||
      index.addressed.has(operand.label)
    )
      return null;
    const global = context.source.semantic.globals.find(
      (candidate) => bindingLabel("global", candidate.id) === operand.label,
    );
    if (
      global === undefined ||
      global.storage !== "module" ||
      global.exported === true ||
      (global.placement !== undefined && global.placement !== null) ||
      (global.vicFetch !== undefined && global.vicFetch !== null)
    )
      return null;
    return { kind: "module", label: operand.label, offset: operand.offset ?? 0 };
  }
  return null;
}

/** Whether one window instruction could observe or change the destination byte. */
function windowTouches(instruction: MachineInstruction, destination: Destination): boolean {
  const operand = instruction.operand;
  if (destination.kind === "frame") {
    // A frame home named by any memory effect was refused as a destination, so
    // only operands can name it here.
    const id = destination.request.id;
    // Another byte of the destination, named plainly, is a different cell.
    if ((operand?.kind === "storage" || operand?.kind === "indirect-y") && operand.requestId === id)
      return !(
        operand.kind === "storage" &&
        instruction.mode === "storage" &&
        operand.addressByte === undefined &&
        (operand.offset ?? 0) !== destination.offset
      );
  } else if (
    instruction.memory.some(
      (effect) => effect.address.kind === "symbolic" && effect.address.label === destination.label,
    )
  )
    return true;
  else if (operand?.kind === "label" && operand.label === destination.label)
    return !(
      instruction.mode === "absolute" &&
      operand.addressByte === undefined &&
      (operand.offset ?? 0) !== destination.offset
    );
  // A call can reach anything another body can reach; only a frame home whose
  // address is never formed and which no other body touches is out of reach.
  if (["jsr", "jmp", "brk", "rts", "rti"].includes(instruction.opcode))
    return !(destination.kind === "frame" && destination.private);
  // A frame home whose address is never formed is reached only by its own
  // request identity. Any other destination may sit where a pointer, a raw
  // address or a memory effect lands, so only plain accesses to other named
  // storage are admitted. An indexed access to another object stays inside
  // that object while its index is in bounds; only an out-of-range index with
  // bounds checks off could land on the destination, and such a program is not
  // guaranteed what it then reads or writes.
  if (destination.kind === "frame" && !destination.addressed) return false;
  // An effect on another named object, such as a volatile read of a placed
  // array, stays in that object; the destination's own name was refused above.
  if (
    instruction.memory.some(
      (effect) => effect.address.kind !== "symbolic" && effect.address.kind !== "storage",
    )
  )
    return true;
  return !(
    operand === null ||
    operand.kind === "immediate" ||
    operand.kind === "register" ||
    operand.kind === "storage" ||
    operand.kind === "label"
  );
}

/**
 * Whether a store certainly writes only a home that a read of a run-time address
 * cannot find: a plain store into the home of a request that is not exposed.
 */
function privateWrite(
  instruction: MachineInstruction,
  requests: ReadonlyMap<string, StorageRequest>,
  order: ComparedOrder,
): boolean {
  const operand = instruction.operand;
  if (instruction.mode !== "storage" || operand?.kind !== "storage") return false;
  const request = requests.get(operand.requestId);
  return request !== undefined && !isExposed(request, order.formed);
}

/**
 * Whether an access may be one whose index is not proved inside its object. Only
 * an element selection can leave the object; a path of fields never does.
 */
function mayLeaveObject(origin: MachineObserverOrigin): boolean {
  return origin.operation.kind === "load" || origin.operation.kind === "store"
    ? origin.operation.place.path.some((step) => step.kind !== "field")
    : false;
}

/**
 * Whether the build check lists this instruction as an event at a read of a
 * run-time address. This follows the check's own order: a store its lowering
 * identified, then a compared typed access, a raw access, a CPU-state change or
 * timing barrier, a call, and any other store whose bytes may be protected.
 * Where the answer depends on the final layout or on proofs only the finished
 * candidate has, it answers yes.
 */
function comparedAccess(
  instruction: MachineInstruction,
  requests: ReadonlyMap<string, StorageRequest>,
  order: ComparedOrder,
): boolean {
  const origin = (instruction.observerOrigins ?? []).find(
    (candidate) =>
      (candidate.kind === "raw" || candidate.kind === "typed") && candidate.byte !== null,
  );
  const label = instruction.storeLabel;
  const protectedPlace = (place: SemanticPlace | null) =>
    place !== null && isProtectedPlace(place, order.globals, order.formed);
  if (origin?.kind === "typed" && origin.operation.kind === "store")
    return (
      protectedPlace(origin.place ?? origin.operation.place) ||
      !privateWrite(instruction, requests, order) ||
      mayLeaveObject(origin)
    );
  if (origin === undefined && label !== undefined)
    return protectedPlace(label.place) || !privateWrite(instruction, requests, order);
  if (origin !== undefined && (origin.kind === "raw" || mayLeaveObject(origin))) return true;
  const opcode = instruction.opcode;
  if (CONTROL_OPCODES.has(opcode) || (opcode === "nop" && instruction.source !== null)) return true;
  if (opcode === "jsr" || opcode === "jmp") return true;
  return (
    STORE_OPCODES.has(opcode) &&
    instruction.mode !== "accumulator" &&
    !privateWrite(instruction, requests, order)
  );
}

/**
 * Whether the build check compares the position of the store that writes this
 * destination: any module variable, an exposed home, or a protected place named
 * by the store's own record.
 */
function comparedDestination(
  destination: Destination,
  store: MachineInstruction,
  order: ComparedOrder,
): boolean {
  if (destination.kind === "module" || isExposed(destination.request, order.formed)) return true;
  const typed = store.observerOrigins?.find(
    (origin) => origin.kind === "typed" && origin.operation.kind === "store",
  );
  const place =
    typed !== undefined && typed.operation.kind === "store"
      ? (typed.place ?? typed.operation.place)
      : (store.storeLabel?.place ?? null);
  return place !== null && isProtectedPlace(place, order.globals, order.formed);
}

/**
 * Whether a register is dead from one position: some instruction replaces it
 * before anything reads it, on every path inside the body. A call counts as
 * replacing it when the called body opens by writing the register without
 * reading it. Leaving the body, any other call or transfer, and reaching a
 * block that cannot be resolved refuse.
 */
function registerDead(
  bodies: ReadonlyMap<string, MachineFunction>,
  blocks: ReadonlyMap<string, MachineBlock>,
  block: MachineBlock,
  start: number,
  register: MachineRegister,
  visited: ReadonlySet<string> = new Set(),
): boolean {
  if (visited.has(block.label)) return false;
  for (let at = start; at < block.instructions.length; at += 1) {
    const instruction = block.instructions[at]!;
    if (instruction.uses.registers.includes(register)) return false;
    if (instruction.opcode === "jsr") return calleeRewritesRegister(bodies, instruction, register);
    if (["jmp", "brk", "rts", "rti"].includes(instruction.opcode)) return false;
    if (instruction.defines.registers.includes(register)) return true;
  }
  const edge = block.terminator;
  const successors =
    edge.kind === "branch"
      ? [edge.target, edge.fallthrough]
      : edge.kind === "long-branch"
        ? [edge.jump.target, edge.fallthrough]
        : edge.kind === "jump" || edge.kind === "fallthrough"
          ? [edge.target]
          : null;
  if (successors === null) return false;
  const walked = new Set(visited).add(block.label);
  return successors.every((label) => {
    const next = blocks.get(label);
    return next !== undefined && registerDead(bodies, blocks, next, 0, register, walked);
  });
}

/** The register a load fills or a store writes, by mnemonic. */
function registerOf(opcode: string): MachineRegister {
  return opcode === "ldx" ? "x" : opcode === "ldy" ? "y" : "a";
}

/** How many values one lowering computed straight into their variable. */
export interface DestinationMoves {
  /** Every value computed straight into its variable. */
  readonly moved: number;
  /** Those that took a protected store past an access a run-time-address read compares. */
  readonly crossings: number;
}

/** Result of rewriting one body. */
export interface DestinationRewrite {
  readonly fn: MachineFunction;
  readonly sites: readonly RuleSite[];
  readonly spans: readonly SourceSpan[];
  /** Bytes the removed instructions took. */
  readonly saved: number;
  /** Temporaries that lost their store, with the body that held it. */
  readonly emptied: ReadonlyMap<string, string>;
  /** One record per store moved beyond its home's sealed occupancy. */
  readonly obligations: readonly EarlyWriteObligation[];
  /** Moves that took a protected store past an access a run-time-address read compares. */
  readonly crossings: number;
}

/**
 * Retarget every qualifying parked value of one body to its destination.
 * @param proofs Shared program, reference, interrupt and flag facts.
 * @param fn One mainline body the cleanup may change.
 * @returns The rewritten body with its sites, spans, saved bytes and emptied temporaries.
 * @example const delivered = destinationWrites(proofs, fn);
 */
export function destinationWrites(
  proofs: DestinationProofs,
  fn: MachineFunction,
): DestinationRewrite {
  const { context, index, asynchronous } = proofs;
  const semantic = context.semanticFor(fn);
  const lifetimes = semantic === undefined ? undefined : context.lifetimes(semantic);
  const sites: RuleSite[] = [];
  const spans: SourceSpan[] = [];
  const emptied = new Map<string, string>();
  const obligations: EarlyWriteObligation[] = [];
  let saved = 0;
  let crossings = 0;
  const byLabel = new Map(fn.blocks.map((block) => [block.label, block] as const));
  const requests = new Map(context.requests.map((request) => [request.id, request] as const));
  if (semantic === undefined) return { fn, sites, spans, saved, emptied, obligations, crossings };
  const blocks = fn.blocks.map((original) => {
    let block = original;
    let changed = false;
    for (let at = 0; at < block.instructions.length; at += 1) {
      const code = block.instructions;
      const store = code[at]!;
      const target = store.operand;
      if (
        !["sta", "stx", "sty"].includes(store.opcode) ||
        store.mode !== "storage" ||
        target?.kind !== "storage" ||
        target.addressByte !== undefined ||
        store.observerOrigins !== undefined ||
        store.memory.length !== 0 ||
        store.source === null ||
        index.irregular.has(target.requestId) ||
        index.bytes.get(`${target.requestId}:${target.offset ?? 0}`) !== 2 ||
        !privateTemporary(context.requests, target.requestId)
      )
        continue;
      const offset = target.offset ?? 0;
      const readAt = code.findIndex(
        (instruction, position) =>
          position > at &&
          instruction.operand?.kind === "storage" &&
          instruction.operand.requestId === target.requestId &&
          (instruction.operand.offset ?? 0) === offset,
      );
      if (readAt < 0) continue;
      const read = code[readAt]!;
      const old = code[readAt + 1];
      if (
        old === undefined ||
        !["lda", "ldx", "ldy"].includes(read.opcode) ||
        read.mode !== "storage" ||
        read.observerOrigins !== undefined ||
        read.memory.length !== 0 ||
        read.source === null ||
        LOAD_FOR_STORE[old.opcode] !== read.opcode ||
        old.source === null ||
        old.sourceIteration !== store.sourceIteration
      )
        continue;
      const destination = destinationOf(proofs, fn, old);
      if (destination === null) continue;
      if (!(destination.kind === "frame" && destination.private) && asynchronous) continue;
      const window = code.slice(at + 1, readAt);
      if (window.some((instruction) => windowTouches(instruction, destination))) continue;
      const crossing =
        comparedDestination(destination, old, proofs.order) &&
        window.some((instruction) => comparedAccess(instruction, requests, proofs.order));
      if (crossing && proofs.order.keep) continue;
      const lifetime =
        destination.kind === "frame"
          ? lifetimes?.get(bindingIdentityKey(destination.request.binding!))
          : undefined;
      if (destination.kind === "frame" && lifetime === undefined) continue;
      const covers = (life: ValueLifetime) =>
        windowCovered(code.slice(at, readAt + 2), block.label, semantic, life);
      const covered = lifetime === undefined || covers(lifetime);
      // Storage prefers the shorter occupancy of a record or array that is
      // built anew. It never decides whether the value moves, but storage has
      // to hear of every store whose wait it does not cover: the store itself
      // may lie inside it while a call between store and read does not.
      const shorter =
        covered && destination.kind === "frame"
          ? shorterObjectLifetimes(context.source).get(
              bindingIdentityKey(destination.request.binding!),
            )
          : undefined;
      const early = !covered || (shorter !== undefined && !covers(shorter));
      if (
        !registerDead(proofs.bodies, byLabel, block, readAt + 2, registerOf(read.opcode)) ||
        !proofs.flagsDeadAt(block, readAt + 2)
      )
        continue;
      // The store writes the producer's register, as the temporary store did,
      // at the temporary store's position and under its source span.
      const physical = old.mode === "storage" ? "absolute" : old.mode;
      const form = nmosInstructionForm(context.cpu, store.opcode, physical);
      if (form === null) continue;
      const mark = Object.freeze({
        through: old.source,
        ...(covered && { shorterOnly: true as const }),
      });
      const moved: MachineInstruction = Object.freeze({
        ...old,
        opcode: store.opcode,
        uses: store.uses,
        defines: store.defines,
        source: store.source,
        cost: Object.freeze({
          bytes: form.bytes,
          minCycles: form.minCycles,
          maxCycles: form.maxCycles,
        }),
        ...(early ? { earlyWrite: mark } : {}),
      });
      const next = [...code];
      next.splice(readAt, 2);
      next[at] = moved;
      const rewritten: MachineBlock = Object.freeze({
        ...block,
        instructions: Object.freeze(next),
      });
      // A home whose sealed occupancy does not reach back to the early write is
      // taken only when storage can extend it: the same check storage repeats
      // on the final code, record included, must already hold here. When only
      // the shorter occupancy cannot be extended, that check fails in storage,
      // which then takes the sealed one.
      const obligation: EarlyWriteObligation | undefined =
        !early || destination.kind !== "frame"
          ? undefined
          : Object.freeze({
              body: fn.id,
              requestId: destination.request.id,
              offset: destination.offset,
              store: store.source,
              ...mark,
            });
      if (
        !covered &&
        (obligation === undefined ||
          destination.kind !== "frame" ||
          lifetime === undefined ||
          earlyWriteOccupancy(
            destination.request,
            semantic,
            [{ fn, block: rewritten, index: at }],
            lifetime,
            [obligation],
          ) === null)
      )
        continue;
      if (obligation !== undefined) obligations.push(obligation);
      if (crossing) crossings += 1;
      sites.push(Object.freeze({ block: block.label, index: at }));
      spans.push(store.source, read.source, old.source);
      saved += store.cost.bytes + read.cost.bytes + old.cost.bytes - moved.cost.bytes;
      emptied.set(target.requestId, fn.id);
      block = rewritten;
      byLabel.set(block.label, block);
      changed = true;
      // A retarget can make an earlier pair of the same block adjacent or
      // shorten its window, so the scan resumes from the block's start.
      at = -1;
    }
    return changed ? block : original;
  });
  if (sites.length === 0) return { fn, sites, spans, saved, emptied, obligations, crossings };
  return {
    fn: Object.freeze({ ...fn, blocks: Object.freeze(blocks) }),
    sites,
    spans,
    saved,
    emptied,
    obligations,
    crossings,
  };
}
