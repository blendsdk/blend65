import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SourceSpan } from "../project/types.js";
import { shorterObjectLifetimes } from "../semantic/local-storage-lifetimes.js";
import type { SemanticFunction } from "../semantic/operations.js";
import type { SemanticPosition, ValueLifetime, WholeProgram } from "../semantic/whole-program.js";
import { machineStorageAccesses, sourceAccessPositions } from "../storage/interference.js";
import type { StorageRequest } from "../storage/storage-types.js";
import { nmosInstructionForm, type CpuFacts } from "../target/nmos6510.js";
import { asynchronousWritersPossible } from "./fixed-loop-selection.js";
import { bindingLabel } from "./lower-control.js";
import type { MachineFunction, MachineInstruction, MachineProgram } from "./machine-types.js";
import type { AppliedRule, RuleSite } from "./optimization-rules.js";
import { semanticBlockOwner } from "./semantic-block-owner.js";

/**
 * Read a value where it lives instead of through a private temporary.
 *
 * Lowering emits one operation at a time, so a value it cannot hand straight to
 * its consumer is parked: `LDA p; STA t; ...; AND t`. When the parked value is a
 * plain read of an immediate, a frame variable or a module variable that stays
 * unchanged until the consumer runs, the expert writes `...; AND p` and keeps no
 * temporary. This rewrite does exactly that: the consumer reads the source again
 * and the store into the temporary disappears. The producer load goes too when
 * the next instruction replaces everything it wrote; otherwise it stays, with
 * any typed source association it carries.
 *
 * No write moves, so no storage occupancy fact is invented. What does move is a
 * read of the source, later by the length of the window. Three things could make
 * that later read see a different byte, and each is refused unless proved absent:
 *
 * - **A write in the window.** Any write that names the source. Any call, unless
 *   the source is a frame home of this body that no other body touches and no
 *   pointer can reach. And, for a module variable or a frame home whose address
 *   is formed, any write whose target the rule cannot place elsewhere, such as
 *   one through a pointer or at a raw address.
 * - **An asynchronous writer.** A source that is not private to this mainline
 *   body is only admitted when no interrupt route or externally callable root
 *   can exist, because interrupt code may write it directly, through a called
 *   function or through a pointer.
 * - **A reused home.** Storage may give the source's home to another value once
 *   the source's own occupancy ends. A frame home of this body is admitted only
 *   when its sealed occupancy covers the semantic position of every instruction
 *   in the window, up to and including the delayed read. Projection narrows a
 *   binding to that same occupancy (or keeps it whole), so any request accessed
 *   in the window then overlaps the source and cannot share its address. A home
 *   owned by another body keeps its declared, whole-function occupancy: storage
 *   narrows a binding only when every access belongs to its owner, apart from a
 *   caller's parameter stores, and the delayed read is not one of those.
 *
 * A temporary qualifies only when its byte has exactly one store and one read in
 * the whole program, both in the same block, and every instruction naming any
 * byte of it is a plain one-byte read or write. Pointer temporaries and
 * whole-object snapshots never qualify; see `privateTemporary`. A source whose load is a
 * volatile access, a placed or exported variable, or a load carrying raw
 * observation origins is never read again.
 */

/** Read-only instructions whose storage operand can name the source instead. */
const READS_ONLY = new Set([
  "lda",
  "ldx",
  "ldy",
  "adc",
  "sbc",
  "and",
  "ora",
  "eor",
  "cmp",
  "cpx",
  "cpy",
  "bit",
]);

/** Instructions that write their memory operand. */
const WRITES_OPERAND = new Set(["sta", "stx", "sty", "inc", "dec", "asl", "lsr", "rol", "ror"]);

/**
 * Instructions whose plain `storage` operand touches exactly the byte it names.
 *
 * A byte count is only exact for these. Other forms name one byte but may touch
 * more: `JMP (t)` and `LDA (t),Y` also read the byte after it, and an indexed
 * form may reach any byte. Rather than list every such form, a temporary any
 * other instruction names is never removable, so a form added later is refused
 * until someone shows its exact footprint.
 */
const SINGLE_BYTE_USES = new Set([...READS_ONLY, ...WRITES_OPERAND]);

/** Whether one instruction touches exactly the single temporary byte its operand names. */
function singleByteUse(instruction: MachineInstruction): boolean {
  const operand = instruction.operand;
  return (
    operand?.kind === "storage" &&
    operand.addressByte === undefined &&
    instruction.mode === "storage" &&
    instruction.memory.length === 0 &&
    SINGLE_BYTE_USES.has(instruction.opcode)
  );
}

/** The load that fills the register each store spells. */
export const LOAD_FOR_STORE: Readonly<Record<string, string>> = Object.freeze({
  sta: "lda",
  stx: "ldx",
  sty: "ldy",
});

/** Where a parked value came from, judged by the producer load alone. */
type Source =
  | { readonly kind: "immediate" }
  | {
      readonly kind: "frame";
      readonly request: StorageRequest;
      /** The home belongs to the body holding the window. */
      readonly owned: boolean;
      /** Some instruction forms the home's address, so a pointer may reach it. */
      readonly addressed: boolean;
      /** Owned, never addressed, and touched by no other body while this one runs. */
      readonly private: boolean;
    }
  | { readonly kind: "module"; readonly label: string };

/** Program-wide reference facts gathered once per pass. */
export interface ReferenceIndex {
  /** Instructions naming each `request:offset` byte, by operand or memory effect. */
  readonly bytes: ReadonlyMap<string, number>;
  /** Requests named by any memory effect, which a byte count cannot see exactly. */
  readonly effectRequests: ReadonlySet<string>;
  /** Requests and labels whose address some instruction forms. */
  readonly addressed: ReadonlySet<string>;
  /**
   * Requests some instruction names other than by a plain one-byte read or
   * write: through a memory effect, by forming its address, as a pointer or
   * jump vector, indexed, or in any other form. A per-byte count cannot see
   * what such an instruction touches, so the request is never a removable
   * temporary.
   */
  readonly irregular: ReadonlySet<string>;
  /** Bodies naming each request, by body identity. */
  readonly requestBodies: ReadonlyMap<string, ReadonlySet<string>>;
  /** `request\0body` pairs where that body names the request by anything but a mainline store. */
  readonly foreignReads: ReadonlySet<string>;
}

/** Inputs every candidate check shares. */
export interface SourceReadContext {
  readonly cpu: CpuFacts;
  readonly program: MachineProgram;
  readonly source: WholeProgram;
  /** Declared and machine-discovered requests; a missing declaration refuses its source. */
  readonly requests: readonly StorageRequest[];
  /** Sealed binding occupancy of each source function. */
  readonly lifetimes: (fn: SemanticFunction) => ReadonlyMap<string, ValueLifetime> | undefined;
  readonly semanticFor: (fn: MachineFunction) => SemanticFunction | undefined;
}

/** Whether a body is ordinary mainline code rather than an interrupt context. */
function mainlineBody(fn: MachineFunction): boolean {
  const context = fn.executionContext;
  return (
    context === undefined || (context.domain === "main" && context.irq === 0 && context.nmi === 0)
  );
}

/** Index every program-wide fact a candidate needs, in one scan. */
export function referenceIndex(bodies: readonly MachineFunction[]): ReferenceIndex {
  const bytes = new Map<string, number>();
  const effectRequests = new Set<string>();
  const addressed = new Set<string>();
  const irregular = new Set<string>();
  const requestBodies = new Map<string, Set<string>>();
  const touches = new Map<string, { body: MachineFunction; instruction: MachineInstruction }[]>();
  const note = (requestId: string, body: MachineFunction, instruction: MachineInstruction) => {
    const owners = requestBodies.get(requestId) ?? new Set<string>();
    owners.add(body.id);
    requestBodies.set(requestId, owners);
    const list = touches.get(requestId) ?? [];
    list.push({ body, instruction });
    touches.set(requestId, list);
  };
  for (const body of bodies)
    for (const block of body.blocks)
      for (const instruction of block.instructions) {
        const operand = instruction.operand;
        if (operand?.kind === "storage" || operand?.kind === "indirect-y") {
          note(operand.requestId, body, instruction);
          if (operand.kind === "storage" && operand.addressByte !== undefined)
            addressed.add(operand.requestId);
          if (!singleByteUse(instruction)) irregular.add(operand.requestId);
          const key = `${operand.requestId}:${operand.offset ?? 0}`;
          bytes.set(key, (bytes.get(key) ?? 0) + 1);
        }
        if (operand?.kind === "label" && operand.addressByte !== undefined)
          addressed.add(operand.label);
        for (const effect of instruction.memory)
          if (effect.address.kind === "storage" || effect.address.kind === "indirect-y") {
            irregular.add(effect.address.requestId);
            effectRequests.add(effect.address.requestId);
            note(effect.address.requestId, body, instruction);
          }
      }
  const foreignReads = new Set<string>();
  for (const [requestId, list] of touches)
    for (const { body, instruction } of list)
      if (
        !mainlineBody(body) ||
        !["sta", "stx", "sty"].includes(instruction.opcode) ||
        instruction.operand?.kind !== "storage"
      )
        foreignReads.add(`${requestId}\0${body.id}`);
  return { bytes, effectRequests, addressed, irregular, requestBodies, foreignReads };
}

/**
 * Whether no other body can touch a frame home while its owner runs.
 *
 * Another body naming the home rules this out, with one exception: a caller
 * storing a parameter of this body. That delivery finishes before the call, and
 * no body this one calls can call it again, because recursion is rejected. A
 * callee that addresses its caller's record directly is not excused: its write
 * lands while the caller is suspended at the call.
 */
export function privateHome(index: ReferenceIndex, request: StorageRequest, self: string): boolean {
  for (const body of index.requestBodies.get(request.id) ?? []) {
    if (body === self) continue;
    if (request.storageClass !== "parameter") return false;
    if (index.foreignReads.has(`${request.id}\0${body}`)) return false;
  }
  return true;
}

/** Classify the producer load, or refuse it. */
function sourceOf(
  context: SourceReadContext,
  index: ReferenceIndex,
  fn: MachineFunction,
  producer: MachineInstruction,
): Source | null {
  if (
    producer.observerOrigins?.some((origin) => origin.kind !== "typed") === true ||
    producer.memory.some((effect) => effect.volatile)
  )
    return null;
  const operand = producer.operand;
  if (producer.mode === "immediate" && operand?.kind === "immediate")
    return producer.foldedIdentity || producer.foldedVicField || producer.foldedBlockIndex
      ? null
      : { kind: "immediate" };
  if (producer.mode === "storage" && operand?.kind === "storage") {
    if (operand.addressByte !== undefined || producer.memory.length !== 0) return null;
    const request = context.requests.find(({ id }) => id === operand.requestId);
    if (
      request === undefined ||
      request.binding === null ||
      (request.storageClass !== "local" && request.storageClass !== "parameter") ||
      request.persistent === true ||
      request.activationRoot !== undefined ||
      (request.domain !== undefined && request.domain !== "main") ||
      index.effectRequests.has(request.id) ||
      fn.sourceFunction === undefined
    )
      return null;
    const owned = bindingIdentityKey(request.owner) === bindingIdentityKey(fn.sourceFunction);
    const addressed = index.addressed.has(request.id);
    return {
      kind: "frame",
      request,
      owned,
      addressed,
      private: owned && !addressed && privateHome(index, request, fn.id),
    };
  }
  if (producer.mode === "absolute" && operand?.kind === "label") {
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
    return { kind: "module", label: operand.label };
  }
  return null;
}

/** Whether one window instruction could change the source byte the delayed read takes. */
function windowWrites(instruction: MachineInstruction, source: Source): boolean {
  if (source.kind === "immediate") return false;
  const operand = instruction.operand;
  const named =
    source.kind === "frame"
      ? (operand?.kind === "storage" && operand.requestId === source.request.id) ||
        instruction.memory.some(
          (effect) =>
            effect.address.kind === "storage" && effect.address.requestId === source.request.id,
        )
      : operand?.kind === "label" && operand.label === source.label;
  const writes =
    (WRITES_OPERAND.has(instruction.opcode) && instruction.mode !== "accumulator") ||
    instruction.memory.some((effect) => effect.kind === "write");
  if (named) return writes;
  // A call can reach anything another body can reach. A frame home whose
  // address is never formed and which no other body reads is out of every
  // callee's reach, so only a private source may cross one.
  if (instruction.opcode === "jsr" || instruction.opcode === "jmp" || instruction.opcode === "brk")
    return !(source.kind === "frame" && source.private);
  if (!writes) return false;
  // A frame home whose address is never formed is reached only by its own
  // request identity, so no pointer or raw address can name it. Any other
  // source may sit where a pointer or raw write lands, so a pointer or raw
  // write is refused. A write that names another object directly or by label
  // is admitted, including an indexed one: an index inside that object's
  // bounds cannot reach the source. Only an index past the bounds could, and
  // that happens only with bounds checks off, where a program that writes out
  // of range is not guaranteed what it then reads.
  if (source.kind === "frame" && !source.addressed) return false;
  if (operand?.kind === "storage" && operand.addressByte === undefined) return false;
  if (operand?.kind === "label" && operand.addressByte === undefined) return false;
  return true;
}

/** One key per semantic boundary, independent of the module that rendered it. */
function boundary(position: SemanticPosition): string {
  return `${position.block}\0${position.operation}`;
}

/**
 * Whether a source's sealed occupancy covers every instruction of a window.
 *
 * Each instruction must be attributed to exactly one semantic position, must
 * execute in that position's source block, and the source must be occupied
 * there. Anything less and the home could be reused before the delayed read.
 * @param instructions The window, from the producer through the delayed read.
 * @param label The machine block holding the window.
 * @param fn The source function owning the window and the source binding.
 * @param lifetime The source binding's sealed occupancy.
 * @returns True only when every instruction is covered.
 * @example windowCovered(block.instructions.slice(at, read + 1), block.label, fn, life)
 */
export function windowCovered(
  instructions: readonly MachineInstruction[],
  label: string,
  fn: SemanticFunction,
  lifetime: ValueLifetime,
): boolean {
  const owner = semanticBlockOwner(label, fn.blocks)?.id;
  if (owner === undefined) return false;
  const occupied = new Set(lifetime.liveAt.map(boundary));
  const sites = sourceAccessPositions(fn);
  return instructions.every((instruction) => {
    const source = instruction.source;
    if (source === null) return false;
    const matches = sites.get(JSON.stringify([source.sourceId, source.start, source.end]));
    if (matches?.length !== 1) return false;
    const position = matches[0]!.position;
    return position.block === owner && occupied.has(boundary(position));
  });
}

/**
 * The delayed read rewritten to take the source's operand.
 *
 * When the producer load disappears, the reread is the instruction that now
 * performs the typed load the producer stood for, so it inherits the producer's
 * typed source associations; final-code checks then find that load where it
 * actually happens.
 */
function rereadSource(
  cpu: CpuFacts,
  read: MachineInstruction,
  producer: MachineInstruction,
  inherits: boolean,
): MachineInstruction | null {
  const physical = producer.mode === "storage" ? "absolute" : producer.mode;
  const form = nmosInstructionForm(cpu, read.opcode, physical);
  if (form === null) return null;
  return Object.freeze({
    ...read,
    ...(inherits && producer.observerOrigins !== undefined
      ? { observerOrigins: producer.observerOrigins }
      : {}),
    mode: producer.mode,
    operand: producer.operand,
    memory: producer.memory,
    cost: Object.freeze({
      bytes: form.bytes,
      minCycles: form.minCycles,
      maxCycles: form.maxCycles,
    }),
  });
}

/**
 * Whether the producer load is dead once its store is gone: the instruction
 * that now follows it replaces every register and flag it writes without
 * reading any of them. Only a non-volatile load reaches this check, so
 * dropping it removes no observable access.
 */
function producerDead(producer: MachineInstruction, next: MachineInstruction | undefined): boolean {
  if (next === undefined || producer.source === null || next.source === null) return false;
  const written = [...producer.defines.registers, ...producer.defines.flags];
  const replaced = new Set<string>([...next.defines.registers, ...next.defines.flags]);
  const read = new Set<string>([...next.uses.registers, ...next.uses.flags]);
  return written.every((entry) => replaced.has(entry)) && !written.some((entry) => read.has(entry));
}

/**
 * Rewrite every qualifying parked value in one pass over the given bodies.
 * @param context Shared program, target and occupancy facts.
 * @param items Mainline bodies the cleanup may change.
 * @returns The rewritten bodies, one copy-forward record per changed body, and
 * each temporary that lost a store, with the body that held it.
 * @example const reads = sourceReads(context, items);
 */
export function sourceReads(
  context: SourceReadContext,
  items: readonly MachineFunction[],
): {
  readonly functions: readonly MachineFunction[];
  readonly applied: readonly AppliedRule[];
  readonly parked: ReadonlyMap<string, string>;
} {
  const current = new Map(items.map((fn) => [fn.id, fn] as const));
  const bodies = [
    context.program.startup,
    ...context.program.functions.map((fn) => current.get(fn.id) ?? fn),
  ];
  const index = referenceIndex(bodies);
  const asynchronous = asynchronousWritersPossible(context.source);
  const applied: AppliedRule[] = [];
  const parked = new Map<string, string>();
  const functions = items.map((fn) => {
    const semantic = context.semanticFor(fn);
    if (semantic === undefined) return fn;
    const lifetimes = context.lifetimes(semantic);
    const sites: RuleSite[] = [];
    const spans: SourceSpan[] = [];
    let before = 0;
    let after = 0;
    const blocks = fn.blocks.map((block) => {
      const code = [...block.instructions];
      let changed = false;
      for (let at = 1; at < code.length; at += 1) {
        const store = code[at]!;
        const producer = code[at - 1]!;
        const target = store.operand;
        if (
          LOAD_FOR_STORE[store.opcode] !== producer.opcode ||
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
        if (
          read.operand?.kind !== "storage" ||
          read.operand.addressByte !== undefined ||
          read.mode !== "storage" ||
          !READS_ONLY.has(read.opcode) ||
          read.observerOrigins !== undefined ||
          read.memory.length !== 0 ||
          read.source === null
        )
          continue;
        const source = sourceOf(context, index, fn, producer);
        if (source === null) continue;
        if (source.kind !== "immediate" && !(source.kind === "frame" && source.private)) {
          if (asynchronous) continue;
        }
        if (code.slice(at + 1, readAt).some((instruction) => windowWrites(instruction, source)))
          continue;
        if (source.kind === "frame" && source.owned) {
          const lifetime = lifetimes?.get(bindingIdentityKey(source.request.binding!));
          // Storage may prefer the shorter occupancy of a record or array that is
          // built anew, and is not told of a read that moved. So both must cover it.
          const shorter = shorterObjectLifetimes(context.source).get(
            bindingIdentityKey(source.request.binding!),
          );
          const covers = (life: ValueLifetime) =>
            windowCovered(code.slice(at - 1, readAt + 1), block.label, semantic, life);
          if (lifetime === undefined || !covers(lifetime)) continue;
          if (shorter !== undefined && !covers(shorter)) continue;
        }
        // The instruction after the store decides whether the producer goes too.
        // A typed load's associations move only with the load itself; a
        // producer that stays keeps them, and the reread is a plain extra read.
        const dead = producerDead(producer, code[at + 1]);
        const reread = rereadSource(context.cpu, read, producer, dead);
        if (reread === null) continue;
        sites.push(Object.freeze({ block: block.label, index: at }));
        spans.push(store.source, read.source);
        parked.set(target.requestId, fn.id);
        before += store.cost.bytes + read.cost.bytes + (dead ? producer.cost.bytes : 0);
        after += reread.cost.bytes;
        code[readAt] = reread;
        if (dead) {
          if (producer.source !== null) spans.push(producer.source);
          code.splice(at - 1, 2);
          at = Math.max(at - 2, 0);
        } else {
          code.splice(at, 1);
          at -= 1;
        }
        changed = true;
      }
      return changed ? Object.freeze({ ...block, instructions: Object.freeze(code) }) : block;
    });
    if (sites.length === 0) return fn;
    applied.push(
      Object.freeze({
        ruleId: "cleanup.copy-forward",
        functions: Object.freeze([semantic]),
        changed: Object.freeze(sites),
        obligations: Object.freeze([
          Object.freeze({ kind: "source-equivalence", sites: Object.freeze(spans) }),
          Object.freeze({
            kind: "cost",
            before: Object.freeze({ component: "B", value: String(before) }),
            after: Object.freeze({ component: "B", value: String(after) }),
          }),
        ]),
      }),
    );
    return Object.freeze({ ...fn, blocks: Object.freeze(blocks) });
  });
  return { functions, applied, parked };
}

/**
 * Temporary bytes that exactly one store and one read touch in the whole
 * program, where every instruction naming any byte of the temporary is a plain
 * one-byte read or write.
 * Removing that store and read together leaves no other instruction that could
 * have seen the byte.
 * @param requests Declared and machine-discovered requests.
 * @param bodies Every body as it currently stands, startup included.
 * @returns Keys `requestId:offset` of the qualifying bytes.
 * @example if (soleTemporaryBytes(requests, bodies).has(`${id}:0`)) ...
 */
export function soleTemporaryBytes(
  requests: readonly StorageRequest[],
  bodies: readonly MachineFunction[],
): ReadonlySet<string> {
  const index = referenceIndex(bodies);
  const sole = new Set<string>();
  for (const [key, count] of index.bytes) {
    const requestId = key.slice(0, key.lastIndexOf(":"));
    if (count === 2 && !index.irregular.has(requestId) && privateTemporary(requests, requestId))
      sole.add(key);
  }
  return sole;
}

/**
 * A lowering temporary holding a parked scalar byte: no binding, mainline, not
 * persistent.
 *
 * Pointer temporaries and whole-object snapshots (a record or array copied
 * aside) are left alone. Later checks
 * prove where a pointer points and that an overlapping copy reads its snapshot
 * by recognising the exact copy into these temporaries, so removing one would
 * cost those proofs, and with them whole optimized candidates or known cycle
 * counts, for the few bytes the copy takes.
 */
export function privateTemporary(requests: readonly StorageRequest[], requestId: string): boolean {
  const request = requests.find(({ id }) => id === requestId);
  return (
    request !== undefined &&
    request.binding === null &&
    request.storageClass !== "pointer" &&
    request.type?.kind !== "struct" &&
    request.type?.kind !== "array" &&
    request.persistent !== true &&
    request.activationRoot === undefined &&
    (request.domain === undefined || request.domain === "main")
  );
}

/**
 * Record each temporary a cleanup emptied as unmaterialized in the body that
 * held it.
 *
 * Removing a temporary's last store and read leaves its reserved home in the
 * storage inventory, and debug information would otherwise still describe that
 * home as holding the value. A temporary is marked only when no instruction in
 * the whole program names any of its bytes any more, directly or through a
 * memory effect, and only in the body whose own function owns it, which is
 * where the debug records look. The storage itself stays reserved.
 * @param requests Declared and machine-discovered requests.
 * @param emptied Temporaries that lost a store, each with the body that held it.
 * @param bodies Every body as it will be emitted, startup included.
 * @param items The bodies the cleanup may change.
 * @returns `items`, with marks added where they apply.
 * @example const marked = markEmptiedTemporaries(requests, emptied, bodies, items);
 */
export function markEmptiedTemporaries(
  requests: readonly StorageRequest[],
  emptied: ReadonlyMap<string, string>,
  bodies: readonly MachineFunction[],
  items: readonly MachineFunction[],
): readonly MachineFunction[] {
  if (emptied.size === 0) return items;
  const accessed = machineStorageAccesses(bodies);
  const marks = new Map<string, string[]>();
  for (const [requestId, bodyId] of emptied) {
    const request = requests.find(({ id }) => id === requestId);
    const holder = items.find(({ id }) => id === bodyId);
    if (
      request === undefined ||
      holder?.sourceFunction === undefined ||
      bindingIdentityKey(request.owner) !== bindingIdentityKey(holder.sourceFunction) ||
      accessed.has(requestId) ||
      holder.unmaterializedHomes?.includes(requestId) === true
    )
      continue;
    marks.set(bodyId, [...(marks.get(bodyId) ?? []), requestId]);
  }
  return items.map((fn) => {
    const ids = marks.get(fn.id);
    if (ids === undefined) return fn;
    return Object.freeze({
      ...fn,
      unmaterializedHomes: Object.freeze([...(fn.unmaterializedHomes ?? []), ...ids.sort()]),
    });
  });
}
