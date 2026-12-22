import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import type { C64FirmwareEffect, FirmwareWriteRange } from "../target/c64-firmware-effects.js";
import { C64_AUTOSTART_SIGNATURE } from "../target/c64-firmware-effects.js";
import { c64MmioRangeOverlaps } from "../target/c64-mmio-mirrors.js";
import { NMOS_6510, nmosInstructionForm } from "../target/nmos6510.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";
import type { StoredWriter } from "./entry-stored-writers.js";
import { cycleWriteAddress } from "./entry-write-address.js";

/** Whether this dependency is the exact marker comparison rather than arbitrary mutable state. */
function signatureRange(range: FirmwareWriteRange): boolean {
  return range.start === C64_AUTOSTART_SIGNATURE.start && range.end === C64_AUTOSTART_SIGNATURE.end;
}

/**
 * Only three official opcode forms can match any byte of the cartridge marker.
 * Its first two bytes are undocumented opcodes, which this target never emits.
 * Operand bytes are deliberately not decoded: an unexcluded marker remains unknown.
 */
function opcodeExcludesSignature(address: number, opcode: string, mode: string): boolean {
  switch (address - C64_AUTOSTART_SIGNATURE.start) {
    case 0:
    case 1:
      return true;
    case 2:
      return opcode !== "cmp" || mode !== "absolute";
    case 3:
      return opcode !== "sec" || mode !== "implied";
    case 4:
      return opcode !== "bmi" || mode !== "relative";
    default:
      return false;
  }
}

/**
 * Loaded code and initialized data can replace a firmware premise before entry.
 * A marker overlap is safe only when a final loaded byte proves it cannot match.
 * Multiple covering fragments must all disagree at the chosen witness byte.
 */
function loadedRoutingIntact(
  program: MachineProgram,
  states: readonly FirmwareWriteRange[],
  charge: (amount: number) => boolean,
): boolean {
  if (!states.length) return true;
  const loaded: LoopWriteRange[] = [];
  const covered = C64_AUTOSTART_SIGNATURE.bytes.map(() => false);
  const couldMatch = C64_AUTOSTART_SIGNATURE.bytes.map(() => false);
  /** Record only the five relevant bytes, retaining uncertainty at instruction operands. */
  const observe = (start: number, length: number, differs: (address: number) => boolean): void => {
    for (
      let address = Math.max(start, C64_AUTOSTART_SIGNATURE.start);
      address < Math.min(start + length, C64_AUTOSTART_SIGNATURE.end + 1);
      address++
    ) {
      const offset = address - C64_AUTOSTART_SIGNATURE.start;
      covered[offset] = true;
      couldMatch[offset] ||= !differs(address);
    }
  };
  for (const fn of [program.startup, ...program.functions])
    for (const block of fn.blocks) {
      if (!charge(1 + block.instructions.length)) return false;
      const end = block.terminator;
      if (!block.instructions.length && (end.kind === "fallthrough" || end.kind === "unreachable"))
        continue;
      const start = block.origin;
      if (start === undefined || !Number.isSafeInteger(start) || start < 0) return false;
      let cursor = start;
      for (const i of block.instructions) {
        const form = nmosInstructionForm(NMOS_6510, i.opcode, i.mode);
        if (!form || form.bytes !== i.cost.bytes) return false;
        const opcodeAddress = cursor;
        observe(
          cursor,
          form.bytes,
          (address) =>
            address === opcodeAddress && opcodeExcludesSignature(address, i.opcode, i.mode),
        );
        cursor += form.bytes;
      }
      if (end.kind === "long-branch") {
        // The relaxed prefix is a branch; admitting possible BMI avoids depending
        // on its inversion convention. Its following JMP is always an opcode.
        const prefix = cursor;
        observe(
          cursor,
          2,
          (address) => address === prefix && opcodeExcludesSignature(address, "bmi", "relative"),
        );
        cursor += 2;
        const jump = cursor;
        observe(
          cursor,
          3,
          (address) => address === jump && opcodeExcludesSignature(address, "jmp", "absolute"),
        );
        cursor += 3;
      } else {
        const length = end.kind === "return" ? 1 : "cost" in end ? end.cost.bytes : 0;
        const opcode =
          end.kind === "return" ? (end.opcode ?? "rts") : "opcode" in end ? end.opcode : "";
        const mode =
          end.kind === "branch" ? "relative" : end.kind === "return" ? "implied" : "absolute";
        const opcodeAddress = cursor;
        observe(
          cursor,
          length,
          (address) => address === opcodeAddress && opcodeExcludesSignature(address, opcode, mode),
        );
        cursor += length;
      }
      if (!Number.isSafeInteger(cursor) || cursor > 65536) return false;
      if (cursor > start) loaded.push({ start, length: cursor - start });
    }
  if (!charge((program.cycleData?.length ?? 0) + program.data.length)) return false;
  const addresses = new Map(program.cycleData);
  for (const data of program.data) {
    if (data.kind === "bss" || !data.bytes.length) continue;
    const start = addresses.get(data.id);
    if (
      start === undefined ||
      !Number.isSafeInteger(start) ||
      start < 0 ||
      start + data.bytes.length > 65536
    )
      return false;
    loaded.push({ start, length: data.bytes.length });
    observe(start, data.bytes.length, (address) => {
      const byte = data.bytes[address - start];
      return (
        byte !== undefined &&
        Number.isInteger(byte) &&
        byte >= 0 &&
        byte <= 255 &&
        byte !== C64_AUTOSTART_SIGNATURE.bytes[address - C64_AUTOSTART_SIGNATURE.start]
      );
    });
  }
  const signatureExcluded = covered.some((present, offset) => present && !couldMatch[offset]);
  return loaded.every((range) =>
    states.every(
      (state) =>
        (signatureRange(state) && signatureExcluded) ||
        !c64MmioRangeOverlaps(range.start, range.length, state.start, state.end),
    ),
  );
}

/**
 * Share final-image and physical-writer authentication for selected stock firmware routes.
 * A route set scans the loaded image once against the union of its dependencies.
 * The caller supplies its existing authenticated vector transaction check, not an
 * address-only exemption. Runtime writes never receive the loaded-marker exception.
 * @param portPinsProved The timing caller separately proved the required driven pins;
 * otherwise retain the RAM observer's refusal of later source port changes.
 * @param assumeUnboundedRoutingWrites Only timing may assume an authenticated
 * unbounded runtime write preserves stock interrupt-routing configuration.
 * Known/bounded destinations and missing address evidence never receive this
 * exception. The stored-value caller omits it and remains strict.
 * @returns Whether this service still has every routing premise in its effect table.
 * @example const intact = firmwareRoutingIntact(program, effect, writers, ranges, charge, qualified);
 */
export function firmwareRoutingIntact(
  program: MachineProgram,
  effect: C64FirmwareEffect | readonly C64FirmwareEffect[],
  writers: readonly StoredWriter[],
  footprints: ReadonlyMap<MachineInstruction, readonly LoopWriteRange[] | undefined>,
  charge: (amount: number) => boolean,
  qualifiedVectorWrite: (writer: StoredWriter) => boolean,
  portPinsProved = false,
  assumeUnboundedRoutingWrites = false,
): boolean {
  const states =
    "routingState" in effect ? effect.routingState : effect.flatMap((route) => route.routingState);
  if (!loadedRoutingIntact(program, states, charge)) return false;
  for (const writer of writers) {
    if (!charge(1)) return false;
    if (
      assumeUnboundedRoutingWrites &&
      cycleWriteAddress(program, writer.instruction).kind === "unbounded"
    )
      continue;
    const ranges = footprints.get(writer.instruction);
    if (
      !ranges ||
      ranges.some(
        (range) =>
          (states.some((state) =>
            c64MmioRangeOverlaps(range.start, range.length, state.start, state.end),
          ) &&
            !qualifiedVectorWrite(writer)) ||
          (!portPinsProved && range.start < 2 && writer.instruction.source !== null),
      )
    )
      return false;
  }
  return true;
}
