import type { MachineBlock, MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { directByte, loopRamVisible } from "./entry-loop-state.js";
import type { LoopBorrow } from "./entry-loop-borrows.js";
import { cycleWriteAddress } from "./entry-write-address.js";

/** A closed physical object envelope for one authenticated indirect store. */
export interface LoopWriteRange {
  /** First occupied object byte after placement. */
  readonly start: number;
  /** Complete object size, conservatively including bytes not written on this path. */
  readonly length: number;
  /** Other complete objects supplied by different callers; gaps between them are not writable. */
  readonly alternatives?: readonly LoopWriteRange[];
}

/**
 * Whether the SED at `index` is closed by CLD later in the same block.
 * A block is straight-line, so nothing between the two can branch away.
 * Calls or saved status can carry decimal state beyond this local region,
 * so a call, status operation or another SED leaves it unproved.
 * @param instructions One block's instructions.
 * @param index Position of a SED instruction.
 * @returns True when decimal mode provably ends inside this block.
 * @example closedDecimal([sed, clc, adc, cld], 0) // true
 */
export function closedDecimal(instructions: readonly MachineInstruction[], index: number): boolean {
  for (const i of instructions.slice(index + 1)) {
    if (i.opcode === "cld") return true;
    if (["jsr", "php", "plp", "rti", "brk", "sed"].includes(i.opcode)) return false;
  }
  return false;
}

const WRITES = new Set(["sta", "stx", "sty", "inc", "dec", "asl", "lsr", "rol", "ror"]);
/**
 * Whether an instruction writes memory through its operand.
 * @example if (!writesMemory(instruction)) continue;
 */
export const writesMemory = ({ opcode, mode }: MachineInstruction): boolean =>
  mode !== "accumulator" && WRITES.has(opcode);

/** Indexed absolute accesses wrap in sixteen bits; zero-page indexing wraps in eight. */
export function disjointWrite(
  i: MachineInstruction,
  low: number,
  bytes: number,
  yLimit: number | undefined,
  program: MachineProgram,
): boolean {
  if (bytes === 0 || !writesMemory(i)) return true;
  const operand = i.operand;
  if (i.mode === "indirect-indexed-y" || i.mode === "indexed-indirect-x") {
    const address = cycleWriteAddress(program, i);
    return (
      address.kind === "unbounded" ||
      (address.kind === "bounded" &&
        address.ranges.every((range) => range.end < low || range.start >= low + bytes))
    );
  }
  if (operand?.kind === "label") {
    // Closed data objects are disjoint from code and function storage. The
    // label proves separation only while the entire access stays in its object.
    const data = program.data.find((d) => d.id === operand.label);
    const offset = operand.offset ?? 0;
    if (!data || offset < 0) return false;
    if (i.mode === "absolute") return offset < data.bytes.length;
    return i.mode === "absolute-y" && yLimit !== undefined && offset + yLimit <= data.bytes.length;
  }
  if (operand?.kind !== "absolute") return false;
  const base = operand.value;
  if (i.mode === "absolute" || i.mode === "zero-page") return base < low || base >= low + bytes;
  if (i.mode === "zero-page-x" || i.mode === "zero-page-y") return low >= 256;
  if (i.mode !== "absolute-x" && i.mode !== "absolute-y") return false;
  for (let address = low; address < low + bytes; address++)
    if (((address - base) & 0xffff) <= 255) return false;
  return true;
}

type DataAddresses = NonNullable<MachineProgram["cycleData"]>;
/** Data addresses by name. Every write in every counted loop asks for one, so they are kept. */
const placedData = new WeakMap<DataAddresses, ReadonlyMap<string, number>>();

/** Address of one data object; a name that occurs twice keeps its first address. */
function dataAddress(data: DataAddresses, label: string): number | undefined {
  let addresses = placedData.get(data);
  if (addresses === undefined) {
    addresses = new Map([...data].reverse());
    placedData.set(data, addresses);
  }
  return addresses.get(label);
}

/**
 * Check the complete physical write envelope after label placement. The shared
 * address query distinguishes an unbounded raw destination from a missing typed
 * or bounded proof; the zero-page pointer slot is never the destination itself.
 */
export function placedWriteDisjoint(
  i: MachineInstruction,
  start: number,
  bytes: number,
  program: MachineProgram,
  objectWrites?: ReadonlyMap<MachineInstruction, LoopWriteRange>,
): boolean {
  if (bytes === 0) return true;
  const object = objectWrites?.get(i);
  if (object)
    return [object, ...(object.alternatives ?? [])].every(
      (range) => range.start + range.length <= start || range.start >= start + bytes,
    );
  if (!writesMemory(i)) return true;
  if (i.operand?.kind !== "label") return disjointWrite(i, start, bytes, undefined, program);
  const operand = i.operand;
  const address = program.cycleData && dataAddress(program.cycleData, operand.label);
  if (address === undefined) return disjointWrite(i, start, bytes, 256, program);
  return disjointWrite(
    {
      ...i,
      operand: {
        kind: "absolute",
        value: (address + (operand.offset ?? 0)) & 0xffff,
      },
    },
    start,
    bytes,
    undefined,
    program,
  );
}

/** A locally authenticated pointer retains the width of its counter contribution. */
interface CounterPointerBase {
  readonly zeroPage: number;
  readonly offset: number;
  readonly formedAt: number;
  readonly wide: boolean;
}

/** Source-independent alternatives for a physically authenticated pointer base. */
type CounterPointer = CounterPointerBase &
  (
    | { readonly kind: "data"; readonly label: string }
    | { readonly kind: "borrow"; readonly borrow: LoopBorrow }
  );

/** Match direct bound homes without accepting indexed aliases. */
function home(i: MachineInstruction | undefined, opcode: string): number | undefined {
  return i?.opcode === opcode ? directByte(i) : undefined;
}

/**
 * Every memory read in the matched pointer forms is LDA or ADC. Stores can
 * reach RAM under ROM while the later arithmetic reads ROM, so matching the
 * same numeric homes is not enough to establish the pointer's value.
 */
function pointerReadsVisible(
  instructions: readonly MachineInstruction[],
  mapping: number | undefined,
): boolean {
  return instructions.every((i) => {
    if ((i.opcode !== "lda" && i.opcode !== "adc") || i.mode === "immediate") return true;
    const address = directByte(i);
    return address !== undefined && loopRamVisible(address, mapping);
  });
}

/** Recognize low/high additions with one uninterrupted carry chain into a data symbol. */
function counterPointer(
  instructions: readonly MachineInstruction[],
  index: number,
  low: number,
  mapping: number | undefined,
  borrows?: ReadonlyMap<number, LoopBorrow>,
): CounterPointer | undefined {
  const borrowed = borrowedCounterPointer(instructions, index, low, mapping, borrows);
  if (borrowed) return borrowed;
  const staged = stagedCounterPointer(instructions, index, low, mapping);
  if (staged) return staged;
  const [load, clear, addLow, storeLow, loadHigh, addHigh, storeHigh] = instructions.slice(
    index,
    index + 7,
  );
  const lowByte = addLow?.operand;
  const highByte =
    loadHigh?.mode === "immediate"
      ? loadHigh.operand
      : addHigh?.mode === "immediate"
        ? addHigh.operand
        : undefined;
  const zeroPage = home(storeLow, "sta");
  const wide = home(loadHigh, "lda") === low + 1 || home(addHigh, "adc") === low + 1;
  if (
    home(load, "lda") !== low ||
    clear?.opcode !== "clc" ||
    addLow?.opcode !== "adc" ||
    addLow.mode !== "immediate" ||
    lowByte?.kind !== "label" ||
    lowByte.addressByte !== "low" ||
    lowByte.transform !== undefined ||
    zeroPage === undefined ||
    zeroPage > 0xfe ||
    storeLow?.mode !== "zero-page" ||
    loadHigh?.opcode !== "lda" ||
    addHigh?.opcode !== "adc" ||
    highByte?.kind !== "label" ||
    highByte.addressByte !== "high" ||
    highByte.transform !== undefined ||
    highByte.label !== lowByte.label ||
    (highByte.offset ?? 0) !== (lowByte.offset ?? 0) ||
    (!wide && !(addHigh.operand?.kind === "immediate" && addHigh.operand.value === 0)) ||
    home(storeHigh, "sta") !== zeroPage + 1 ||
    !pointerReadsVisible(instructions.slice(index, index + 7), mapping)
  )
    return undefined;
  return {
    kind: "data",
    zeroPage,
    label: lowByte.label,
    offset: lowByte.offset ?? 0,
    formedAt: index + 6,
    wide,
  };
}

/** Authenticate the complete low/high carry chain from the actual incoming address slot. */
function borrowedCounterPointer(
  instructions: readonly MachineInstruction[],
  index: number,
  low: number,
  mapping: number | undefined,
  borrows?: ReadonlyMap<number, LoopBorrow>,
): CounterPointer | undefined {
  const s = instructions.slice(index, index + 7);
  const base = home(s[0], "lda");
  const borrow = base === undefined ? undefined : borrows?.get(base);
  const zeroPage = home(s[3], "sta");
  if (
    !borrow ||
    zeroPage === undefined ||
    zeroPage > 254 ||
    s[1]?.opcode !== "clc" ||
    home(s[2], "adc") !== low ||
    s[3]?.mode !== "zero-page" ||
    home(s[4], "lda") !== borrow.home + 1 ||
    home(s[5], "adc") !== low + 1 ||
    home(s[6], "sta") !== zeroPage + 1 ||
    Math.abs(borrow.home - low) < 2 ||
    Math.abs(zeroPage - low) < 2 ||
    Math.abs(zeroPage - borrow.home) < 2 ||
    !pointerReadsVisible(s, mapping)
  )
    return undefined;
  return { kind: "borrow", borrow, zeroPage, offset: 0, formedAt: index + 6, wide: true };
}

/** Direct lowering materializes the object pointer and both counter bytes first. */
function stagedCounterPointer(
  instructions: readonly MachineInstruction[],
  index: number,
  low: number,
  mapping: number | undefined,
): CounterPointer | undefined {
  const s = instructions.slice(index, index + 15);
  const lowByte = s[0]?.operand;
  const highByte = s[2]?.operand;
  const zp = home(s[1], "sta");
  const temp = home(s[5], "sta");
  if (
    s.length !== 15 ||
    s[0]?.opcode !== "lda" ||
    s[0].mode !== "immediate" ||
    lowByte?.kind !== "label" ||
    lowByte.addressByte !== "low" ||
    lowByte.transform !== undefined ||
    s[2]?.opcode !== "lda" ||
    s[2].mode !== "immediate" ||
    highByte?.kind !== "label" ||
    highByte.addressByte !== "high" ||
    highByte.transform !== undefined ||
    highByte.label !== lowByte.label ||
    (highByte.offset ?? 0) !== (lowByte.offset ?? 0) ||
    zp === undefined ||
    zp > 254 ||
    s[1]?.mode !== "zero-page" ||
    home(s[3], "sta") !== zp + 1 ||
    home(s[4], "lda") !== low ||
    temp === undefined ||
    home(s[6], "lda") !== low + 1 ||
    home(s[7], "sta") !== temp + 1 ||
    home(s[8], "lda") !== zp ||
    s[9]?.opcode !== "clc" ||
    home(s[10], "adc") !== temp ||
    home(s[11], "sta") !== zp ||
    home(s[12], "lda") !== zp + 1 ||
    home(s[13], "adc") !== temp + 1 ||
    home(s[14], "sta") !== zp + 1 ||
    Math.abs(temp - low) < 2 ||
    Math.abs(temp - zp) < 2 ||
    Math.abs(zp - low) < 2 ||
    !pointerReadsVisible(s, mapping)
  )
    return undefined;
  return {
    kind: "data",
    zeroPage: zp,
    label: lowByte.label,
    offset: lowByte.offset ?? 0,
    formedAt: index + 14,
    wide: true,
  };
}

/**
 * Check every omitted body instruction against the carried counter and control
 * code. Registers, flags and temporaries are not carried across the omitted body.
 * Calls and unsupported typed/bounded pointers still need independent closure.
 * Unbounded raw stores use the private-state cost contract, not an assumed index.
 * @param mapping Proved stable CPU-port pins; absence permits only unbanked proof reads.
 */
export function loopBodyDisjoint(
  labels: ReadonlySet<string>,
  blocks: ReadonlyMap<string, MachineBlock>,
  program: MachineProgram,
  low: number,
  bytes: number,
  bound: number,
  code: readonly { readonly start: number; readonly length: number }[] = [],
  objectWrites?: Map<MachineInstruction, LoopWriteRange>,
  mapping?: number,
  borrows?: ReadonlyMap<number, LoopBorrow>,
  labelledWrites?: ReadonlyMap<MachineInstruction, LoopWriteRange>,
  callPreserves?: (instruction: MachineInstruction) => boolean,
): boolean {
  for (const label of labels) {
    const block = blocks.get(label);
    if (!block) return false;
    let yLimit: number | undefined;
    let yConstant: number | undefined;
    let pointer: CounterPointer | undefined;
    let decimal = false;
    for (const [index, i] of block.instructions.entries()) {
      if (i.opcode === "jsr") {
        if (callPreserves?.(i) !== true) return false;
        // The memory counter survives, but a callee may replace every ordinary
        // register and arithmetic flag. Never carry a local pointer/Y fact across it.
        yLimit = undefined;
        yConstant = undefined;
        pointer = undefined;
        continue;
      }
      if (["plp", "rti", "brk"].includes(i.opcode)) return false;
      if (i.opcode === "sed" && !closedDecimal(block.instructions, index)) return false;
      if (i.opcode === "sed") decimal = true;
      if (i.opcode === "cld") decimal = false;
      const formed = counterPointer(block.instructions, index, low, mapping, borrows);
      if (formed && !decimal && (formed.wide ? bytes === 2 : bound <= 256)) pointer = formed;
      const throughPointer =
        pointer !== undefined &&
        index > pointer.formedAt &&
        yConstant !== undefined &&
        i.opcode === "sta" &&
        i.mode === "indirect-indexed-y" &&
        i.operand?.kind === "absolute" &&
        i.operand.value === pointer.zeroPage;
      if (labelledWrites?.has(i)) {
        if (
          !placedWriteDisjoint(i, 0, 2, program, labelledWrites) ||
          !placedWriteDisjoint(i, low, bytes, program, labelledWrites) ||
          code.some(
            ({ start, length }) => !placedWriteDisjoint(i, start, length, program, labelledWrites),
          )
        )
          return false;
        objectWrites?.set(i, labelledWrites.get(i)!);
      } else if (throughPointer && pointer) {
        if (pointer.kind === "borrow") {
          const borrowed = pointer.borrow;
          if (pointer.offset < 0 || pointer.offset + yConstant! + bound > borrowed.length)
            return false;
          const ranges = [borrowed.range, ...(borrowed.range.alternatives ?? [])];
          if (
            ranges.some(
              (range) =>
                (range.start < low + bytes && range.start + range.length > low) ||
                code.some(
                  ({ start, length }) =>
                    range.start < start + length && range.start + range.length > start,
                ),
            )
          )
            return false;
          objectWrites?.set(i, borrowed.range);
        } else {
          const label = pointer.label;
          const data = program.data.find((d) => d.id === label);
          if (
            !data ||
            pointer.offset < 0 ||
            pointer.offset + yConstant! + bound > data.bytes.length
          )
            return false;
          const base = program.cycleData?.find(([id]) => id === label)?.[1];
          if (
            base !== undefined &&
            (!Number.isSafeInteger(base) ||
              base < 2 ||
              base + data.bytes.length > 65536 ||
              code.some(
                ({ start, length }) => base < start + length && base + data.bytes.length > start,
              ))
          )
            return false;
          if (base !== undefined) objectWrites?.set(i, { start: base, length: data.bytes.length });
        }
      } else {
        // Processor-port writes can change the visibility of both control code
        // and counter RAM, even when their numeric destinations are disjoint.
        if (!disjointWrite(i, 0, 2, yLimit, program)) return false;
        if (!disjointWrite(i, low, bytes, yLimit, program)) return false;
        if (code.some(({ start, length }) => !disjointWrite(i, start, length, yLimit, program)))
          return false;
      }
      if (
        pointer &&
        !throughPointer &&
        index > pointer.formedAt &&
        !disjointWrite(i, pointer.zeroPage, 2, undefined, program)
      )
        pointer = undefined;
      if (i.defines.registers.includes("y")) {
        yConstant =
          i.opcode === "ldy" && i.operand?.kind === "immediate"
            ? Number(i.operand.value)
            : undefined;
        const fromCounter =
          loopRamVisible(low, mapping) &&
          (home(i, "ldy") === low ||
            (i.opcode === "tay" && home(block.instructions[index - 1], "lda") === low));
        // A word's low byte need not be below its word bound, but never exceeds 255.
        yLimit = fromCounter ? Math.min(bound, 256) : undefined;
      }
    }
  }
  return true;
}
