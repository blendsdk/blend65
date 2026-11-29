import {
  registerRetentionWindowQuery,
  retentionByteAccess,
} from "../machine/call-register-retention.js";
import type { MachineInstruction } from "../machine/machine-types.js";
import { instructionAccessEnvelope } from "../machine/nmos6510-access.js";
import type { StorageRange } from "../storage/storage-types.js";
import type { CpuFacts } from "../target/nmos6510.js";
import { request } from "./size-observer-complement-field-layout.js";
import type { Body, Item } from "./size-observer-complement-field-layout.js";

/** Exact extra instructions on each side of an asymmetric register reload fold. */
export interface FoldProof {
  /** Reference occurrences omitted only from the unchanged-code comparison. */
  readonly reference: ReadonlyMap<string, RetainedRegisterFold>;
  /** Selected occurrences omitted only from the unchanged-code comparison. */
  readonly selected: ReadonlyMap<string, RetainedRegisterFold>;
}

/** Correspondence between one physical reload and the earlier transfer replacing it. */
export interface RetainedRegisterFold {
  /** The corresponding store in the layout that reloads the byte. */
  readonly originalStore: Item;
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
) {
  let plainWindow: ReturnType<typeof registerRetentionWindowQuery> | undefined;
  let heldWindow: ReturnType<typeof registerRetentionWindowQuery> | undefined;
  let plainPhysical: ReturnType<typeof physicalWindow> | undefined;
  let heldPhysical: ReturnType<typeof physicalWindow> | undefined;
  for (const [label, items] of heldBlocks) {
    const original = plainBlocks.get(label);
    if (original === undefined) continue;
    for (let at = 1; at < items.length; at += 1) {
      const transfer = items[at]!;
      const register =
        transfer.source.opcode === "tax" ? "x" : transfer.source.opcode === "tay" ? "y" : undefined;
      const store = items[at - 1]!;
      const written = retentionByteAccess(store.source, "write");
      if (
        register === undefined ||
        transfer.source.mode !== "implied" ||
        transfer.source.operand !== null ||
        transfer.source.memory.length !== 0 ||
        transfer.source.observerOrigins !== undefined ||
        transfers.has(transfer.key) ||
        store.source.opcode !== "sta" ||
        written === null
      )
        continue;
      // An adjacent substitution fills the register at the old load's exact
      // slot. A store can repeat in the block (for example, two increments);
      // match this slot and let the full comparison confirm the paired stores.
      const { requestId, offset } = written;
      const adjacentLoad = original[at];
      const adjacentRead =
        adjacentLoad?.source.opcode === `ld${register}`
          ? retentionByteAccess(adjacentLoad.source, "read")
          : null;
      const adjacent =
        adjacentRead?.requestId === requestId &&
        adjacentRead.offset === offset &&
        sameInstruction(original[at - 1], store);
      const stores = adjacent
        ? [original[at - 1]]
        : store.source.source === null
          ? []
          : original.filter((item) => sameInstruction(item, store));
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
          original[start - 1]?.source,
          between.map((item) => item.source),
          original[end + 1]?.source,
          register,
          requestId,
        ) === null ||
        heldWindow(
          items[at - 2]?.source,
          items.slice(at + 1, heldAfter).map((item) => item.source),
          items[heldAfter]?.source,
          register,
          requestId,
        ) === null ||
        plainPhysical(
          original[start - 1]?.instruction,
          between.map((item) => item.instruction),
          original[end + 1]?.instruction,
          register,
          requestId,
          offset,
        ) === null ||
        heldPhysical(
          items[at - 2]?.instruction,
          items.slice(at + 1, heldAfter).map((item) => item.instruction),
          items[heldAfter]?.instruction,
          register,
          requestId,
          offset,
        ) === null
      )
        continue;
      const fold = { originalStore, store, transfer, continuationIndex: heldAfter };
      reloads.set(reload.key, fold);
      transfers.set(transfer.key, fold);
    }
  }
}

/** Account for exact retained-store folds in either independently bound layout. */
export function foldedRegisterReloads(before: Body, after: Body, cpu: CpuFacts): FoldProof {
  const beforeBlocks = itemsByBlock(before);
  const afterBlocks = itemsByBlock(after);
  const reference = new Map<string, RetainedRegisterFold>();
  const selected = new Map<string, RetainedRegisterFold>();
  matchDirection(before, after, cpu, beforeBlocks, afterBlocks, reference, selected);
  matchDirection(after, before, cpu, afterBlocks, beforeBlocks, selected, reference);
  return { reference, selected };
}
