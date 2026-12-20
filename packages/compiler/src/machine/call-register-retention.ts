import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SourceSpan } from "../project/types.js";
import type { SemanticFunction } from "../semantic/operations.js";
import type { CpuFacts } from "../target/nmos6510.js";
import { calleeRewritesFlags, plainEntryLabel } from "./call-site-facts.js";
import { machineInstruction } from "./lower-control.js";
import type { MachineFunction, MachineInstruction, MachineProgram } from "./machine-types.js";
import {
  privateMainTemporary,
  provedProducerAt,
  READS_STORAGE,
  readHomes,
  storageAccess,
} from "./optimization-cleanup.js";
import type { AppliedRule, RuleSite } from "./optimization-rules.js";
import { RAW_TRANSFERS } from "./raw-transfers.js";
import { retainedIndexSource } from "./retained-index-local.js";
import type { RetainedIndexLocal } from "./retained-index-local.js";
import { bodiesByLabel, controlTargets } from "./tail-transfer.js";

/** An index register a stored byte can be kept in instead of being reloaded. */
type IndexRegister = "x" | "y";

/** The reload each register replaces and the transfer that fills it from A. */
const LOAD_FOR: Readonly<Record<IndexRegister, string>> = Object.freeze({ x: "ldx", y: "ldy" });
const TRANSFER_FOR: Readonly<Record<IndexRegister, string>> = Object.freeze({
  x: "tax",
  y: "tay",
});

/** Read-modify-write opcodes: their storage operand is written as well as read. */
const READ_MODIFY_WRITE = new Set(["inc", "dec", "asl", "lsr", "rol", "ror"]);

/** Instructions that enter code through a vector or return through the stack. */
const VECTORED = new Set(["rti", "brk"]);

/**
 * Every register one instruction reads or writes, counting the index register an
 * operand form implies.
 *
 * The declared state is the primary answer. The operand form is counted as well
 * because an instruction built before its home is bound can carry an indexed
 * operand while its mode still reads as plain absolute, and an index use missed
 * here would be a register this proof wrongly calls untouched.
 */
function registersTouched(instruction: MachineInstruction): ReadonlySet<string> {
  const touched = new Set<string>([
    ...instruction.uses.registers,
    ...instruction.defines.registers,
  ]);
  const mode = instruction.mode;
  if (
    instruction.operand?.kind === "indirect-y" ||
    mode.endsWith("-y") ||
    mode === "indirect-indexed-y"
  )
    touched.add("y");
  if (mode.endsWith("-x") || mode === "indexed-indirect-x") touched.add("x");
  return touched;
}

/** Every home an instruction names, through its operand or a declared memory effect. */
function homesNamed(instruction: MachineInstruction): readonly string[] {
  const homes: string[] = [];
  const operand = instruction.operand;
  if (operand?.kind === "storage" || operand?.kind === "indirect-y") homes.push(operand.requestId);
  for (const effect of instruction.memory)
    if (effect.address.kind === "storage" || effect.address.kind === "indirect-y")
      homes.push(effect.address.requestId);
  return homes;
}

/** What everything reachable from one call can touch. */
interface CalleeFootprint {
  /** Registers any reachable instruction reads or writes. */
  readonly registers: ReadonlySet<string>;
  /** Homes any reachable instruction names. */
  readonly homes: ReadonlySet<string>;
  /** Walked bodies, for checking actual write addresses when homes have been bound. */
  readonly bodies: ReadonlySet<MachineFunction>;
}

/**
 * The registers and homes everything reachable from a label can touch, or
 * nothing when part of what it reaches cannot be read.
 *
 * The walk is over whole bodies, like the stack-pointer walk for tail
 * transfers: entering any part of a body counts all of it, and every body it
 * calls, jumps or branches into, or dispatches to, is walked in turn. A call or
 * jump to a numeric address, a target owned by no body, and an instruction that
 * enters code through a vector all leave the answer unknown.
 */
function calleeFootprint(
  owners: ReadonlyMap<string, MachineFunction>,
  label: string,
): CalleeFootprint | null {
  const registers = new Set<string>();
  const homes = new Set<string>();
  const pending = [label];
  const walked = new Set<MachineFunction>();
  while (pending.length > 0) {
    const body = owners.get(pending.pop()!);
    if (body === undefined) return null;
    if (walked.has(body)) continue;
    walked.add(body);
    for (const block of body.blocks)
      for (const instruction of block.instructions) {
        if (VECTORED.has(instruction.opcode)) return null;
        if (instruction.opcode === "jsr" && plainEntryLabel(instruction) === undefined) return null;
        if (instruction.opcode === "jmp") {
          const operand = instruction.operand;
          if (
            instruction.mode !== "absolute" ||
            operand?.kind !== "label" ||
            operand.addressByte !== undefined ||
            operand.transform !== undefined ||
            operand.addressTransform !== undefined ||
            (operand.offset ?? 0) !== 0
          )
            return null;
        }
        for (const register of registersTouched(instruction)) registers.add(register);
        for (const home of homesNamed(instruction)) homes.add(home);
      }
    pending.push(...controlTargets(body));
  }
  return Object.freeze({ registers, homes, bodies: walked });
}

/**
 * Check that a selected direct callee neither reads nor writes the register.
 * @param bodies All final symbolic machine bodies, including transfer targets.
 * @param call Actual plain direct call occurrence.
 * @param register Register whose incoming value must remain private and available.
 * @returns False for an unresolved target or any direct or transitive use.
 * @example const keepsX = untouchedCallRegister(bodies, call, "x");
 */
export function untouchedCallRegister(
  bodies: readonly MachineFunction[],
  call: MachineInstruction,
  register: IndexRegister,
): boolean {
  const target = plainEntryLabel(call);
  if (target === undefined || call.loadUnitRole !== undefined) return false;
  const footprint = calleeFootprint(bodiesByLabel(bodies), target);
  return footprint !== null && !footprint.registers.has(register);
}

/** One accepted store, reload and the register that carries the byte between them. */
interface Retention {
  readonly store: number;
  readonly load: number;
  readonly register: IndexRegister;
}

/** Resolve an unindexed storage byte; an indexed mode may access a different byte at run time. */
export function retentionByteAccess(
  instruction: MachineInstruction,
  direction: "read" | "write",
): ReturnType<typeof storageAccess> {
  return (instruction.mode === "storage" ||
    instruction.mode === "absolute" ||
    instruction.mode === "zero-page") &&
    instruction.operand?.kind === "storage" &&
    instruction.operand.addressByte === undefined
    ? storageAccess(instruction, direction)
    : null;
}

/**
 * Check an exact store-to-reload interval against one machine construction.
 * Returns whether the interval crosses a call, or null if moving the byte
 * transfer would change a register, home or N/Z observation. The caller
 * separately proves the store and reload name the same private byte, and says
 * whether the instruction before the store already left N and Z describing A:
 * that needs the producer's position, because a decimal add or subtract leaves
 * flags that describe its binary result instead (see `provedProducerAt`).
 */
export function registerRetentionWindowQuery(
  bodies: readonly MachineFunction[],
  mayOverwrite?: (instruction: MachineInstruction, requestId: string, offset: number) => boolean,
) {
  const owners = bodiesByLabel(bodies);
  const footprints = new Map<string, CalleeFootprint | null>();
  const overwrites = new Map<CalleeFootprint, Map<string, boolean>>();
  /** A bound layout may reuse an address under a different request identity. */
  const aliases = (footprint: CalleeFootprint, requestId: string, offset: number): boolean => {
    if (mayOverwrite === undefined) return false;
    let writes = overwrites.get(footprint);
    if (writes === undefined) {
      writes = new Map();
      overwrites.set(footprint, writes);
    }
    const byte = JSON.stringify([requestId, offset]);
    let overlaps = writes.get(byte);
    if (overlaps === undefined) {
      overlaps = [...footprint.bodies].some((body) =>
        body.blocks.some((block) =>
          block.instructions.some((instruction) => mayOverwrite(instruction, requestId, offset)),
        ),
      );
      writes.set(byte, overlaps);
    }
    return overlaps;
  };
  return (
    producerSettled: boolean,
    intervening: readonly MachineInstruction[],
    successor: MachineInstruction | undefined,
    register: IndexRegister,
    requestId: string,
    offset = 0,
  ): boolean | null => {
    let transferFlagsSettled = producerSettled;
    let reloadFlagsChanged = false;
    let crossesCall = false;
    for (const instruction of intervening) {
      if (instruction.opcode === "jsr") {
        const label = plainEntryLabel(instruction);
        if (label === undefined || instruction.loadUnitRole !== undefined) return null;
        if (!footprints.has(label)) footprints.set(label, calleeFootprint(owners, label));
        const footprint = footprints.get(label);
        if (
          footprint == null ||
          footprint.registers.has(register) ||
          footprint.homes.has(requestId) ||
          aliases(footprint, requestId, offset) ||
          (!transferFlagsSettled && !calleeRewritesFlags(owners, instruction))
        )
          return null;
        crossesCall = true;
        reloadFlagsChanged = true;
        transferFlagsSettled = true;
        continue;
      }
      if (
        RAW_TRANSFERS.has(instruction.opcode) ||
        registersTouched(instruction).has(register) ||
        mayOverwrite?.(instruction, requestId, offset) === true ||
        (homesNamed(instruction).includes(requestId) &&
          (!READS_STORAGE.has(instruction.opcode) || READ_MODIFY_WRITE.has(instruction.opcode)))
      )
        return null;
      const definesN = instruction.defines.flags.includes("n");
      const definesZ = instruction.defines.flags.includes("z");
      if (!transferFlagsSettled) {
        if (instruction.uses.flags.includes("n") || instruction.uses.flags.includes("z"))
          return null;
        transferFlagsSettled = definesN && definesZ;
      }
      reloadFlagsChanged ||= definesN || definesZ;
    }
    if (
      reloadFlagsChanged &&
      (successor === undefined ||
        !successor.defines.flags.includes("n") ||
        !successor.defines.flags.includes("z") ||
        successor.uses.flags.includes("n") ||
        successor.uses.flags.includes("z"))
    )
      return null;
    return crossesCall;
  };
}

/**
 * Keep a stored byte in X or Y across the code up to its reload, calls included,
 * when nothing in between can touch that register or the home.
 *
 * The shape is `sta home … ldy home` (or `ldx`) in one block. The byte is still
 * in A at the store, so a transfer placed right after it fills the register
 * with exactly the value the reload would have read, and the reload goes. That
 * holds when every instruction in between leaves the register alone, and every
 * call in between reaches only code that neither reads nor writes it, nor
 * names the home. Reading the register counts as well as writing it: the
 * transfer changes the value a callee would see.
 *
 * The home must be the calling function's own, not persistent, never named by
 * another body and never address-taken, so no callee can legitimately change it;
 * static allocation already keeps a callee's storage apart from a home that is
 * live across its call. The store stays, so the variable remains readable where
 * it lives. An unread compiler temporary or a declared local with an exact
 * selected register location can lose its store. The latter remains pending
 * until the final layout and debugger ranges are proved.
 *
 * N and Z need two checks. The transfer sets them from A, which is harmless when
 * the producer before the store already did, and otherwise must be overwritten
 * before anything reads them; a call counts only when its callee's first
 * instruction rewrites them. The removed reload set them from the byte too, so
 * when anything between could have changed them, the instruction after the
 * reload must overwrite them without reading them.
 *
 * The footprints are read from the bodies as they stand before this rule.
 * Applying it only inserts a transfer where the same register was already
 * loaded and only removes loads and stores, so no footprint can grow.
 * @param program Draft program whose storage requests describe each home.
 * @param cpu Selected CPU, for the inserted transfer's encoding and cost.
 * @param bodies Every body in the program at its current state, startup included.
 * @param items The bodies this rule may change.
 * @param mainline Whether a body runs only in the ordinary main context.
 * @param semanticFor The source function a body belongs to.
 * @returns The changed bodies and one record per changed function.
 * @example
 * // sta col; jsr touch; ldy col  ->  sta col; tay; jsr touch
 * const { functions } = callRegisterRetention(program, cpu, bodies, items, mainline, semanticFor);
 */
export function callRegisterRetention(
  program: MachineProgram,
  cpu: CpuFacts,
  bodies: readonly MachineFunction[],
  items: readonly MachineFunction[],
  mainline: (fn: MachineFunction) => boolean,
  semanticFor: (fn: MachineFunction) => SemanticFunction | undefined,
): { readonly functions: readonly MachineFunction[]; readonly applied: readonly AppliedRule[] } {
  const current = new Map(bodies.map((body) => [body.id, body] as const));
  for (const item of items) current.set(item.id, item);
  const all = [...current.values()];
  const window = registerRetentionWindowQuery(all);
  const namedElsewhere = (requestId: string, owner: MachineFunction): boolean =>
    all.some(
      (body) =>
        body.id !== owner.id &&
        body.blocks.some((block) =>
          block.instructions.some((instruction) => homesNamed(instruction).includes(requestId)),
        ),
    );
  // Declared locals are part of the original inventory; lowering adds its own
  // temporaries to the program's discovered demand.
  const requests = new Map(
    [
      ...(program.storageSelection?.originalInventory.requests ?? []),
      ...program.requiredStorage,
    ].map((request) => [request.id, request] as const),
  );
  const ownHome = (fn: MachineFunction, requestId: string): boolean => {
    const request = requests.get(requestId);
    return (
      request !== undefined &&
      fn.sourceFunction !== undefined &&
      request.persistent !== true &&
      (request.domain === undefined || request.domain === "main") &&
      bindingIdentityKey(request.owner) === bindingIdentityKey(fn.sourceFunction) &&
      !fn.blocks.some((block) =>
        block.instructions.some(
          ({ operand }) =>
            operand?.kind === "storage" &&
            operand.requestId === requestId &&
            operand.addressByte !== undefined,
        ),
      ) &&
      !namedElsewhere(requestId, fn)
    );
  };

  /** The accepted retention starting at one store, if there is one. */
  const retentionAt = (
    fn: MachineFunction,
    instructions: readonly MachineInstruction[],
    at: number,
  ): Retention | undefined => {
    const store = instructions[at]!;
    const written = store.opcode === "sta" ? retentionByteAccess(store, "write") : null;
    if (written === null) return undefined;
    let load = -1;
    let register: IndexRegister | undefined;
    for (let cursor = at + 1; cursor < instructions.length; cursor += 1) {
      const instruction = instructions[cursor]!;
      const read = retentionByteAccess(instruction, "read");
      const candidate = (Object.keys(LOAD_FOR) as IndexRegister[]).find(
        (name) => LOAD_FOR[name] === instruction.opcode,
      );
      if (
        candidate !== undefined &&
        read !== null &&
        read.requestId === written.requestId &&
        read.offset === written.offset
      ) {
        load = cursor;
        register = candidate;
        break;
      }
      if (RAW_TRANSFERS.has(instruction.opcode)) return undefined;
      if (
        homesNamed(instruction).includes(written.requestId) &&
        (!READS_STORAGE.has(instruction.opcode) || READ_MODIFY_WRITE.has(instruction.opcode))
      )
        return undefined;
    }
    if (register === undefined) return undefined;
    const reload = instructions[load]!;
    if (reload.noReloadFold === true || reload.observerOrigins !== undefined) return undefined;
    if (!ownHome(fn, written.requestId)) return undefined;
    const crossesCall = window(
      provedProducerAt(instructions, at - 1, fn, "a"),
      instructions.slice(at + 1, load),
      instructions[load + 1],
      register,
      written.requestId,
    );
    if (crossesCall === null) return undefined;
    // An adjacent reload can be replaced at its own position, even when another
    // construction narrows the following instruction. A wider no-call window
    // for a declared local still needs a separate layout correspondence.
    if (!crossesCall && load !== at + 1 && !privateMainTemporary(program, written.requestId))
      return undefined;
    return Object.freeze({ store: at, load, register });
  };

  const changed = new Map<
    string,
    {
      readonly fn: MachineFunction;
      readonly blocks: MachineFunction["blocks"];
      readonly transfers: { readonly block: string; readonly instruction: MachineInstruction }[];
      readonly spans: SourceSpan[];
      readonly stores: {
        readonly block: string;
        readonly instruction: MachineInstruction;
        readonly transfer: MachineInstruction;
      }[];
      saved: number;
    }
  >();
  for (const fn of items) {
    if (!mainline(fn) || semanticFor(fn) === undefined) continue;
    const transfers: { block: string; instruction: MachineInstruction }[] = [];
    const spans: SourceSpan[] = [];
    const stores: {
      block: string;
      instruction: MachineInstruction;
      transfer: MachineInstruction;
    }[] = [];
    let saved = 0;
    const blocks = fn.blocks.map((block) => {
      const instructions = [...block.instructions];
      let touched = false;
      for (let at = 0; at < instructions.length; at += 1) {
        const found = retentionAt(fn, instructions, at);
        if (found === undefined) continue;
        const store = instructions[found.store]!;
        const reload = instructions[found.load]!;
        const transfer = machineInstruction(
          cpu,
          TRANSFER_FOR[found.register],
          "implied",
          null,
          [],
          store.source ?? reload.source ?? null,
        );
        instructions.splice(found.load, 1);
        instructions.splice(found.store + 1, 0, transfer);
        transfers.push({ block: block.label, instruction: transfer });
        for (const span of [store.source, reload.source]) if (span !== null) spans.push(span);
        stores.push({ block: block.label, instruction: store, transfer });
        saved += reload.cost.bytes - transfer.cost.bytes;
        touched = true;
        at += 1;
      }
      return touched
        ? Object.freeze({ ...block, instructions: Object.freeze(instructions) })
        : block;
    });
    if (transfers.length > 0) changed.set(fn.id, { fn, blocks, transfers, spans, stores, saved });
  }

  // A compiler temporary whose every reload became a transfer is no longer read
  // anywhere; its store only writes a home no instruction looks at.
  const reads = readHomes(
    all.map((body) => {
      const entry = changed.get(body.id);
      return entry === undefined ? body : Object.freeze({ ...body, blocks: entry.blocks });
    }),
  );
  const applied: AppliedRule[] = [];
  const functions = items.map((fn) => {
    const entry = changed.get(fn.id);
    if (entry === undefined) return fn;
    const dead = new Set(
      entry.stores
        .filter(({ instruction }) => {
          const home = instruction.operand?.kind === "storage" ? instruction.operand.requestId : "";
          return (
            instruction.observerOrigins === undefined &&
            instruction.source !== null &&
            privateMainTemporary(program, home) &&
            !reads.has(home)
          );
        })
        .map(({ instruction }) => instruction),
    );
    let retainedIndexLocal: RetainedIndexLocal | undefined;
    const facts = program.storageSelection?.sourceFacts;
    const source = semanticFor(fn);
    // The reference keeps the spill. Only an independently allocated recipe
    // can use the selected witness to close storage without that declared home.
    if (
      facts?.nonLoopBundle === "closed" &&
      facts.loopPolicy === "original" &&
      source !== undefined &&
      source.id === facts.program.semantic.main &&
      (facts.program.interruptRoutes?.length ?? 0) === 0 &&
      !facts.program.roots.some(({ kind }) => kind === "interrupt" || kind === "callable")
    ) {
      for (const { block, instruction, transfer } of entry.stores) {
        const access = retentionByteAccess(instruction, "write");
        const request = access === null ? undefined : requests.get(access.requestId);
        if (
          request === undefined ||
          access?.offset !== 0 ||
          reads.has(request.id) ||
          transfer.opcode !== "tay" ||
          instruction.observerOrigins !== undefined ||
          instruction.memory.length !== 0
        )
          continue;
        const shape = retainedIndexSource(source, request);
        const selected = entry.blocks.find(({ label }) => label === block);
        const at = selected?.instructions.indexOf(transfer) ?? -1;
        if (
          shape === null ||
          shape.store.span !== instruction.source ||
          at < 1 ||
          selected?.instructions[at + 1]?.source !== shape.call.span ||
          selected.instructions[at + 1]?.opcode !== "jsr" ||
          selected.instructions[at + 2]?.opcode !== "lda" ||
          selected.instructions[at + 3]?.source !== shape.consumer.span ||
          selected.instructions[at + 3]?.mode !== "absolute-y" ||
          selected.instructions[at + 3]?.opcode !== "sta" ||
          entry.blocks.some((part) =>
            part.instructions.some(
              (other) => other !== instruction && homesNamed(other).includes(request.id),
            ),
          )
        )
          continue;
        dead.add(instruction);
        retainedIndexLocal = Object.freeze({ requestId: request.id, block, transfer });
        break;
      }
    }
    const blocks = entry.blocks.map((block) => {
      const kept = block.instructions.filter((instruction) => !dead.has(instruction));
      if (kept.length === block.instructions.length) return block;
      return Object.freeze({ ...block, instructions: Object.freeze(kept) });
    });
    // Like every cleanup record, the figure is measured before homes are bound,
    // when a storage operand is still costed in its absolute form. A home that
    // lands in zero page saves one byte less per removed access; the published
    // artifact's own sizes are the measurement, this record is the claim.
    for (const store of dead) entry.saved += store.cost.bytes;
    const sites: RuleSite[] = entry.transfers.map(({ block, instruction }) =>
      Object.freeze({
        block,
        index: blocks.find(({ label }) => label === block)!.instructions.indexOf(instruction),
      }),
    );
    applied.push(
      Object.freeze({
        ruleId: "cleanup.call-register-retention",
        functions: Object.freeze([semanticFor(fn)!]),
        changed: Object.freeze(sites),
        obligations: Object.freeze([
          Object.freeze({ kind: "source-equivalence" as const, sites: Object.freeze(entry.spans) }),
          Object.freeze({
            kind: "cost" as const,
            before: Object.freeze({ component: "B", value: String(entry.saved) }),
            after: Object.freeze({ component: "B", value: "0" }),
          }),
        ]),
      }),
    );
    return Object.freeze({
      ...fn,
      blocks: Object.freeze(blocks),
      ...(retainedIndexLocal === undefined ? {} : { retainedIndexLocal }),
    });
  });
  return { functions, applied };
}
