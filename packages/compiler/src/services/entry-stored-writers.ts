import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "../machine/machine-types.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";
import { cycleWriteAddress } from "./entry-write-address.js";

/** One actual emitted writer at its physical position. */
export interface StoredWriter {
  /** Body owning this occurrence, including an interrupt variant. */
  readonly fn: MachineFunction;
  /** Actual block, not a reconstruction from a source name. */
  readonly block: MachineBlock;
  /** Zero-based physical instruction index. */
  readonly index: number;
  /** Identity consumed by the final envelope map. */
  readonly instruction: MachineInstruction;
}

/** Keep disjoint backing alternatives separate. */
export function storedAlternatives(range: LoopWriteRange): readonly LoopWriteRange[] {
  return [range, ...(range.alternatives ?? [])];
}

/** Resolve only a complete direct address in the selected final layout. */
export function storedDirectAddress(
  program: MachineProgram,
  i: MachineInstruction,
): number | undefined {
  const operand = i.operand;
  if (operand?.kind === "absolute") return operand.value;
  if (
    operand?.kind !== "label" ||
    operand.addressByte !== undefined ||
    operand.transform !== undefined ||
    operand.addressTransform !== undefined
  )
    return undefined;
  const start = program.cycleData?.find(([id]) => id === operand.label)?.[1];
  return start === undefined ? undefined : start + (operand.offset ?? 0);
}

/** Index only real callable entries, not arbitrary labels in another body. */
export function storedFunctionEntries(
  program: MachineProgram,
): ReadonlyMap<string, MachineFunction> {
  return new Map(
    [program.startup, ...program.functions].flatMap(
      (fn) => [[fn.id, fn], ...(fn.blocks[0] ? [[fn.blocks[0].label, fn] as const] : [])] as const,
    ),
  );
}

/** A physical direct call or tail must name the complete entry, not a byte or offset. */
export function storedTransferLabel(instruction: MachineInstruction): string | undefined {
  const operand = instruction.operand;
  return (instruction.opcode === "jsr" || instruction.opcode === "jmp") &&
    instruction.mode === "absolute" &&
    operand?.kind === "label" &&
    operand.addressByte === undefined &&
    operand.transform === undefined &&
    operand.addressTransform === undefined &&
    (operand.offset ?? 0) === 0
    ? operand.label
    : undefined;
}

/** Opcodes that write memory whenever they are not in accumulator mode. */
const WRITING_OPCODES: ReadonlySet<string> = new Set([
  "sta",
  "stx",
  "sty",
  "inc",
  "dec",
  "asl",
  "lsr",
  "rol",
  "ror",
  "pha",
  "php",
]);

/**
 * Whether an instruction may write memory. Lowered stores do not always list
 * their write effect, so the opcode counts alongside every recorded effect.
 *
 * @param instruction Emitted instruction.
 * @returns True when the writer inventory must account for the instruction.
 * @example storedWritesMemory(store); // true for `sta grid+1`
 */
export function storedWritesMemory(instruction: MachineInstruction): boolean {
  return (
    instruction.mode !== "accumulator" &&
    (WRITING_OPCODES.has(instruction.opcode) ||
      instruction.memory.some((effect) => effect.kind === "write"))
  );
}

/** Enumerate every explicit startup, ordinary and interrupt memory writer. */
export function storedWriters(
  program: MachineProgram,
  charge: (n: number) => boolean,
): readonly StoredWriter[] | undefined {
  const result: StoredWriter[] = [];
  for (const fn of [program.startup, ...program.functions])
    for (const block of fn.blocks) {
      if (!charge(1 + block.instructions.length)) return undefined;
      for (const [index, instruction] of block.instructions.entries())
        if (storedWritesMemory(instruction)) result.push({ fn, block, index, instruction });
    }
  return result;
}

/** Inventory actual or conditional destinations; an unknown destination remains unknown. */
export function storedWriterFootprints(
  program: MachineProgram,
  writers: readonly StoredWriter[],
  ranges: ReadonlyMap<MachineInstruction, LoopWriteRange>,
  charge: (n: number) => boolean,
): ReadonlyMap<MachineInstruction, readonly LoopWriteRange[] | undefined> | undefined {
  const result = new Map<MachineInstruction, readonly LoopWriteRange[] | undefined>();
  for (const { instruction: i } of writers) {
    if (!charge(1)) return undefined;
    const known = ranges.get(i);
    if (known) {
      result.set(i, storedAlternatives(known));
      continue;
    }
    const direct = storedDirectAddress(program, i);
    const recovered = cycleWriteAddress(program, i);
    let footprint: readonly LoopWriteRange[] | undefined;
    if (i.opcode === "pha" || i.opcode === "php") footprint = [{ start: 0x100, length: 256 }];
    else if (recovered.kind === "bounded")
      footprint = recovered.ranges.map((r) => ({ start: r.start, length: r.end - r.start + 1 }));
    else if (direct !== undefined) {
      if (i.mode === "absolute" || i.mode === "zero-page")
        footprint = [{ start: direct, length: 1 }];
      else if (i.mode === "absolute-x" || i.mode === "absolute-y")
        footprint = direct + 256 <= 65536 ? [{ start: direct, length: 256 }] : undefined;
      else if (i.mode === "zero-page-x" || i.mode === "zero-page-y")
        footprint = [{ start: 0, length: 256 }];
    }
    result.set(i, footprint);
  }
  return result;
}

/** A physical byte must belong to declared data or a valid certified SFA home. */
export function storedOwnedByte(program: MachineProgram, byte: number): boolean {
  if (
    program.data.some((d) => {
      const start = program.cycleData?.find(([id]) => id === d.id)?.[1];
      return start !== undefined && byte >= start && byte < start + d.bytes.length;
    })
  )
    return true;
  const certificate = program.cycleStorage;
  return (
    certificate?.closed === true &&
    certificate.inventoryHash === program.storageInventoryHash &&
    certificate.profileId === program.storageProfileId &&
    certificate.homes.some(
      (h) =>
        byte >= h.address &&
        byte < h.address + h.bytes &&
        program.certifiedStorage?.some((r) => r.id === h.requestId && r.bytes === h.bytes),
    )
  );
}
