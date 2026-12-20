import {
  registerRetentionWindowQuery,
  retentionByteAccess,
} from "../machine/call-register-retention.js";
import { plainEntryLabel } from "../machine/call-site-facts.js";
import type { MachineInstruction } from "../machine/machine-types.js";
import { instructionAccessEnvelope } from "../machine/nmos6510-access.js";
import type { StorageRange } from "../storage/storage-types.js";
import type { CpuFacts } from "../target/nmos6510.js";
import { itemProducerSettled, request } from "./size-observer-complement-field-layout.js";
import type { Body, Item } from "./size-observer-complement-field-layout.js";

/** Exact extra instructions on each side of an asymmetric register reload fold. */
export interface FoldProof {
  /** Reference occurrences omitted only from the unchanged-code comparison. */
  readonly reference: ReadonlyMap<string, RetainedRegisterFold>;
  /** Selected occurrences omitted only from the unchanged-code comparison. */
  readonly selected: ReadonlyMap<string, RetainedRegisterFold>;
  /** One-sided deletions; they cannot supply a runtime index home. */
  readonly deletedStages: readonly DeletedRegisterStage[];
}

/** An adjacent literal, private stage and reload replaced by the literal and a transfer. */
export interface DeletedRegisterStage {
  /** Literal reaching the reference store without crossing an instruction. */
  readonly originalProducer: Item;
  /** Equal bound literal reaching the transfer. */
  readonly selectedProducer: Item;
  /** Reference write to the now-unneeded private byte. */
  readonly store: Item;
  /** Its sole reference read, now replaced by the register transfer. */
  readonly reload: Item;
  /** Transfer of the same literal into the same index register. */
  readonly transfer: Item;
}

/** Correspondence between one physical reload and the earlier transfer replacing it. */
export interface RetainedRegisterFold {
  /** The corresponding store in the layout that reloads the byte. */
  readonly originalStore: Item;
  /** The actual reload which the transfer replaces. */
  readonly reload: Item;
  /** The store of the private byte in the layout with the transfer. */
  readonly store: Item;
  /** The exact held-register definition immediately after the store. */
  readonly transfer: Item;
  /** First instruction after the matched interval in the layout with the transfer. */
  readonly continuationIndex: number;
}

/** Match the operation and symbolic encoding, independent of physical home addresses. */
function sameInstruction(left: Item | undefined, right: Item | undefined): boolean {
  if (left === undefined || right === undefined) return left === right;
  return (
    left.source.source === right.source.source &&
    JSON.stringify([left.source.opcode, left.source.mode, left.source.operand]) ===
      JSON.stringify([right.source.opcode, right.source.mode, right.source.operand])
  );
}

/** Require exact bound accesses to a private byte whose address does not escape. */
function privateByte(body: Body, id: string, offset: number, accesses: readonly Item[]): boolean {
  const owner = body.symbolic.sourceFunction;
  const declared = body.view.requests.get(id);
  if (
    owner === undefined ||
    declared === undefined ||
    declared.persistent === true ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset >= declared.bytes
  )
    return false;
  const backing = request(body.view, id, declared.bytes, owner);
  return (
    backing !== null &&
    accesses.every(
      ({ instruction }) =>
        (instruction.mode === "absolute" || instruction.mode === "zero-page") &&
        instruction.operand?.kind === "absolute" &&
        instruction.operand.value === backing.home.address + offset,
    ) &&
    !body.symbolic.blocks.some((block) =>
      block.instructions.some(
        ({ operand }) =>
          operand?.kind === "storage" &&
          operand.requestId === id &&
          operand.addressByte !== undefined,
      ),
    )
  );
}

/** Index each occurrence once instead of rescanning whole functions per block. */
function itemsByBlock(body: Body): ReadonlyMap<string, readonly Item[]> {
  const blocks = new Map<string, Item[]>();
  for (const item of body.items) {
    const items = blocks.get(item.block.label);
    if (items === undefined) blocks.set(item.block.label, [item]);
    else items.push(item);
  }
  return blocks;
}

/** A surviving address-byte immediate is a use too, even when it does not load the home. */
function namesStage(instruction: MachineInstruction, id: string): boolean {
  const matches = (
    operand: MachineInstruction["operand"] | MachineInstruction["memory"][number]["address"],
  ) => (operand?.kind === "storage" || operand?.kind === "indirect-y") && operand.requestId === id;
  return matches(instruction.operand) || instruction.memory.some(({ address }) => matches(address));
}

/** Prove the old byte cannot be observed through an alias before or after the reload. */
function isolatedStage(
  plain: Body,
  held: Body,
  cpu: CpuFacts,
  id: string,
  store: Item,
  reload: Item,
): boolean {
  const stage = plain.view.requests.get(id);
  const home = plain.view.homes.get(id);
  const closed = plain.view.shared.certificate.inventory.program;
  if (
    stage?.storageClass !== "temporary" ||
    stage.binding !== null ||
    stage.bytes !== 1 ||
    home === undefined ||
    !privateByte(plain, id, 0, [store, reload]) ||
    (closed.interruptRoutes?.length ?? 0) !== 0 ||
    closed.roots.some(({ kind }) => kind === "interrupt" || kind === "callable") ||
    plain.items.some((item) => item !== store && item !== reload && namesStage(item.source, id)) ||
    held.items.some((item) => namesStage(item.source, id))
  )
    return false;

  for (const body of [plain, held]) {
    if (
      body.view.functions.some(
        (fn) =>
          fn !== body.symbolic &&
          fn.blocks.some((block) =>
            block.instructions.some((instruction) => namesStage(instruction, id)),
          ),
      )
    )
      return false;
  }
  // Neither structured control transfers nor ordinary stack ops access an
  // SFA byte: the closed home excludes page one and all executable intervals.
  const machine = plain.view.shared.layout.program;
  const entries = new Set(machine.functions.map(({ id }) => id));
  const aliases = (instruction: MachineInstruction, pc: number): boolean => {
    if (instruction.opcode === "jsr") {
      const entry = plainEntryLabel(instruction);
      return entry === undefined || !entries.has(entry);
    }
    if (["rts", "pha", "php", "pla", "plp"].includes(instruction.opcode)) return false;
    const accesses = instructionAccessEnvelope({ instruction, cpu, pc, labels: plain.view.labels });
    return (
      accesses === null ||
      accesses.some(
        ({ kind, role, ranges }) =>
          (kind === "write" || role !== "fetch") &&
          ranges.some(({ start, end }) => start <= home.address && end >= home.address),
      )
    );
  };
  for (const fn of [machine.startup, ...machine.functions]) {
    if (fn === plain.actual) continue;
    for (const block of fn.blocks) {
      if (block.origin === undefined) return false;
      let pc = block.origin;
      for (const instruction of block.instructions) {
        if (aliases(instruction, pc)) return false;
        pc += instruction.cost.bytes;
      }
    }
  }
  for (const items of itemsByBlock(plain).values()) {
    let pc = items[0]?.block.origin;
    if (pc === undefined) return false;
    for (const item of items) {
      if (item !== store && item !== reload && aliases(item.instruction, pc)) return false;
      pc += item.instruction.cost.bytes;
    }
  }
  return true;
}

/** Only the actual uncut literal establishes the same byte in A in both layouts. */
function immediateA(item: Item): number | undefined {
  const { instruction, source } = item;
  return instruction.opcode === "lda" &&
    source.opcode === "lda" &&
    instruction.mode === "immediate" &&
    source.mode === "immediate" &&
    instruction.operand?.kind === "immediate" &&
    source.operand?.kind === "immediate"
    ? instruction.operand.value
    : undefined;
}

/** Match only adjacent pairs, with earlier independent cuts used solely for alignment. */
function deletedStages(
  plain: Body,
  held: Body,
  cpu: CpuFacts,
  plainBlocks: ReadonlyMap<string, readonly Item[]>,
  heldBlocks: ReadonlyMap<string, readonly Item[]>,
  plainCuts?: ReadonlySet<string>,
  heldCuts?: ReadonlySet<string>,
): DeletedRegisterStage[] {
  const result: DeletedRegisterStage[] = [];
  for (const [label, before] of plainBlocks) {
    const after = heldBlocks.get(label);
    if (after === undefined) continue;
    const survivingBefore = before.filter(({ key }) => !plainCuts?.has(key));
    const survivingAfter = after.filter(({ key }) => !heldCuts?.has(key));
    for (const [slot, store] of survivingBefore.entries()) {
      if (store.source.opcode !== "sta") continue;
      const written = retentionByteAccess(store.source, "write");
      const reload = before[store.index + 1];
      const transfer = survivingAfter[slot];
      const originalProducer = before[store.index - 1];
      const selectedProducer = transfer === undefined ? undefined : after[transfer.index - 1];
      if (
        written?.offset !== 0 ||
        reload === undefined ||
        transfer === undefined ||
        originalProducer === undefined ||
        selectedProducer === undefined ||
        (reload.source.opcode !== "ldx" && reload.source.opcode !== "ldy") ||
        transfer.source.opcode !== (reload.source.opcode === "ldx" ? "tax" : "tay") ||
        transfer.instruction.opcode !== transfer.source.opcode ||
        transfer.instruction.mode !== "implied" ||
        transfer.instruction.operand !== null ||
        reload.source.noReloadFold === true ||
        [store, reload, transfer].some(
          ({ source }) => source.observerOrigins !== undefined || source.memory.length !== 0,
        ) ||
        plainCuts?.has(reload.key) ||
        plainCuts?.has(originalProducer.key) ||
        heldCuts?.has(selectedProducer.key) ||
        immediateA(originalProducer) === undefined ||
        immediateA(originalProducer) !== immediateA(selectedProducer)
      )
        continue;
      const read = retentionByteAccess(reload.source, "read");
      if (
        read?.requestId === written.requestId &&
        read.offset === 0 &&
        isolatedStage(plain, held, cpu, written.requestId, store, reload)
      )
        result.push({ originalProducer, selectedProducer, store, reload, transfer });
    }
  }
  return result;
}

/** Prove the same window against real write addresses, including aliases in nested callees. */
function physicalWindow(body: Body, cpu: CpuFacts) {
  const writes = new Map<MachineInstruction, readonly StorageRange[] | null>();
  const program = body.view.shared.layout.program;
  return registerRetentionWindowQuery(
    [program.startup, ...program.functions],
    (instruction, id, offset) => {
      const home = body.view.homes.get(id);
      if (home === undefined) return true;
      const byte = home.address + offset;
      // These transfer control or use page one, which cannot be the private home.
      if (["jsr", "jmp", "rts", "pha", "php", "pla", "plp"].includes(instruction.opcode))
        return false;
      if (!writes.has(instruction)) {
        // The observation here is only the data-write envelope; the separately
        // validated instruction position affects fetches, not these addresses.
        const envelope = instructionAccessEnvelope({
          cpu,
          instruction,
          pc: 0,
          labels: body.view.labels,
        });
        writes.set(
          instruction,
          envelope?.flatMap((access) => (access.kind === "write" ? access.ranges : [])) ?? null,
        );
      }
      const ranges = writes.get(instruction);
      return (
        ranges == null ||
        ranges.some(({ start, end }) => start < 2 || (start <= byte && end >= byte))
      );
    },
  );
}

/**
 * Match retained `STA; TAX/TAY; …` against `STA; …; LDX/LDY` in the
 * same bound block. Only the transfer and reload are accounted here.
 * The existing comparison still checks every other instruction and
 * control edge; subsequent state and access proofs see the real code.
 */
function matchDirection(
  plain: Body,
  held: Body,
  cpu: CpuFacts,
  plainBlocks: ReadonlyMap<string, readonly Item[]>,
  heldBlocks: ReadonlyMap<string, readonly Item[]>,
  reloads: Map<string, RetainedRegisterFold>,
  transfers: Map<string, RetainedRegisterFold>,
  plainCuts: ReadonlySet<string> | undefined,
  heldCuts: ReadonlySet<string> | undefined,
) {
  let plainWindow: ReturnType<typeof registerRetentionWindowQuery> | undefined;
  let heldWindow: ReturnType<typeof registerRetentionWindowQuery> | undefined;
  let plainPhysical: ReturnType<typeof physicalWindow> | undefined;
  let heldPhysical: ReturnType<typeof physicalWindow> | undefined;
  for (const [label, items] of heldBlocks) {
    const original = plainBlocks.get(label);
    if (original === undefined) continue;
    const plainSlots = plainCuts?.size
      ? original.filter((item) => !plainCuts.has(item.key))
      : original;
    let retainedSlot = -1;
    for (let at = 1; at < items.length; at += 1) {
      const transfer = items[at]!;
      const register =
        transfer.source.opcode === "tax" ? "x" : transfer.source.opcode === "tay" ? "y" : undefined;
      const store = items[at - 1]!;
      if (heldCuts?.has(store.key) === true) continue;
      retainedSlot += 1;
      const written = retentionByteAccess(store.source, "write");
      if (
        register === undefined ||
        transfer.source.mode !== "implied" ||
        transfer.source.operand !== null ||
        transfer.source.memory.length !== 0 ||
        transfer.source.observerOrigins !== undefined ||
        heldCuts?.has(transfer.key) === true ||
        transfers.has(transfer.key) ||
        store.source.opcode !== "sta" ||
        written === null
      )
        continue;
      // Earlier proved cuts can shift a repeated store. Use the surviving
      // slot only to identify the pair; prove the actual window below.
      const { requestId, offset } = written;
      const sameSlot = plainSlots[retainedSlot];
      const adjacentLoad = sameSlot === undefined ? undefined : original[sameSlot.index + 1];
      const adjacentRead =
        adjacentLoad?.source.opcode === `ld${register}`
          ? retentionByteAccess(adjacentLoad.source, "read")
          : null;
      const adjacent =
        adjacentLoad !== undefined &&
        adjacentRead?.requestId === requestId &&
        adjacentRead.offset === offset &&
        !plainCuts?.has(adjacentLoad.key) &&
        sameInstruction(sameSlot, store);
      const stores = adjacent
        ? [sameSlot]
        : store.source.source === null
          ? []
          : plainSlots.filter((item) => sameInstruction(item, store));
      const originalStore = stores[0];
      if (
        stores.length !== 1 ||
        originalStore === undefined ||
        retentionByteAccess(originalStore.source, "write") === null
      )
        continue;
      const start = originalStore.index;
      const end = original.findIndex(({ index, source }) => {
        if (index <= start || source.opcode !== `ld${register}`) return false;
        const access = retentionByteAccess(source, "read");
        return access?.requestId === requestId && access.offset === offset;
      });
      if (end < 0) continue;
      const reload = original[end]!;
      if (
        reload.source.noReloadFold === true ||
        reload.source.observerOrigins !== undefined ||
        plainCuts?.has(reload.key) === true ||
        reloads.has(reload.key) ||
        !privateByte(plain, requestId, offset, [originalStore, reload]) ||
        !privateByte(held, requestId, offset, [store])
      )
        continue;
      const between: readonly Item[] = original.slice(start + 1, end);
      const heldAfter = at + 1 + between.length;
      if (
        !between.every((item, index) => sameInstruction(item, items[at + 1 + index])) ||
        (between.length !== 0 && !sameInstruction(original[end + 1], items[heldAfter]))
      )
        continue;
      plainWindow ??= registerRetentionWindowQuery([
        plain.view.shared.layout.program.startup,
        ...plain.view.functions,
      ]);
      heldWindow ??= registerRetentionWindowQuery([
        held.view.shared.layout.program.startup,
        ...held.view.functions,
      ]);
      plainPhysical ??= physicalWindow(plain, cpu);
      heldPhysical ??= physicalWindow(held, cpu);
      if (
        plainWindow(
          itemProducerSettled(plain, original[start - 1], "a"),
          between.map((item) => item.source),
          original[end + 1]?.source,
          register,
          requestId,
        ) === null ||
        heldWindow(
          itemProducerSettled(held, items[at - 2], "a"),
          items.slice(at + 1, heldAfter).map((item) => item.source),
          items[heldAfter]?.source,
          register,
          requestId,
        ) === null ||
        plainPhysical(
          itemProducerSettled(plain, original[start - 1], "a"),
          between.map((item) => item.instruction),
          original[end + 1]?.instruction,
          register,
          requestId,
          offset,
        ) === null ||
        heldPhysical(
          itemProducerSettled(held, items[at - 2], "a"),
          items.slice(at + 1, heldAfter).map((item) => item.instruction),
          items[heldAfter]?.instruction,
          register,
          requestId,
          offset,
        ) === null
      )
        continue;
      const fold = { originalStore, reload, store, transfer, continuationIndex: heldAfter };
      reloads.set(reload.key, fold);
      transfers.set(transfer.key, fold);
    }
  }
}

/**
 * Account for exact retained-store folds in either independently bound layout.
 * @param before Original bound function and its uncut execution.
 * @param after Selected bound function and its uncut execution.
 * @param cpu Selected instruction and bus-access model.
 * @param removed Only independently proved original occurrences. These align slots
 *        for repeated stores; neither physical retention window is cut.
 * @returns Fold endpoints, whose stores must still pair in the full comparison.
 * @example const folds = foldedRegisterReloads(original, selected, cpu, removed);
 */
export function foldedRegisterReloads(
  before: Body,
  after: Body,
  cpu: CpuFacts,
  removed?: ReadonlySet<string>,
): FoldProof {
  const beforeBlocks = itemsByBlock(before);
  const afterBlocks = itemsByBlock(after);
  const reference = new Map<string, RetainedRegisterFold>();
  const selected = new Map<string, RetainedRegisterFold>();
  matchDirection(
    before,
    after,
    cpu,
    beforeBlocks,
    afterBlocks,
    reference,
    selected,
    removed,
    undefined,
  );
  matchDirection(
    after,
    before,
    cpu,
    afterBlocks,
    beforeBlocks,
    selected,
    reference,
    undefined,
    removed,
  );
  return {
    reference,
    selected,
    deletedStages: [
      ...deletedStages(before, after, cpu, beforeBlocks, afterBlocks, removed),
      ...deletedStages(after, before, cpu, afterBlocks, beforeBlocks, undefined, removed),
    ],
  };
}
