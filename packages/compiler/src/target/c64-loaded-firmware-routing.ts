import type { MachineProgram } from "../machine/machine-types.js";
import type { FirmwareWriteRange } from "./c64-firmware-effects.js";
import { C64_AUTOSTART_SIGNATURE } from "./c64-firmware-effects.js";
import { c64MmioRangeOverlaps } from "./c64-mmio-mirrors.js";
import { NMOS_6510, nmosInstructionForm } from "./nmos6510.js";

/** Whether this dependency is the exact marker comparison rather than arbitrary mutable state. */
function signatureRange(range: FirmwareWriteRange): boolean {
  return range.start === C64_AUTOSTART_SIGNATURE.start && range.end === C64_AUTOSTART_SIGNATURE.end;
}

/**
 * Only three official opcode forms can match any byte of the cartridge marker.
 * Its first two bytes are undocumented opcodes, which this target never emits.
 * Unresolved operand bytes remain unknown.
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
 * Literal operands use their exact selected-width, little-endian encoding.
 * Symbolic and relative operands stay conservative until resolved independently.
 * @param program Final placed machine image.
 * @param states Firmware premises which loaded bytes must preserve.
 * @param charge Caller-owned work allowance.
 * @returns Whether loaded fragments preserve these routing premises.
 * @example loadedRoutingIntact(program, [C64_AUTOSTART_SIGNATURE], () => true);
 */
export function loadedRoutingIntact(
  program: MachineProgram,
  states: readonly FirmwareWriteRange[],
  charge: (amount: number) => boolean,
): boolean {
  if (!states.length) return true;
  const loaded: { readonly start: number; readonly length: number }[] = [];
  const covered = C64_AUTOSTART_SIGNATURE.bytes.map(() => false);
  const couldMatch = C64_AUTOSTART_SIGNATURE.bytes.map(() => false);
  /** Record only the five relevant bytes, retaining any unresolved encoding uncertainty. */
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
        observe(cursor, form.bytes, (address) => {
          if (address === opcodeAddress) return opcodeExcludesSignature(address, i.opcode, i.mode);
          const operand = i.operand;
          if (
            i.mode === "relative" ||
            (operand?.kind !== "absolute" && operand?.kind !== "immediate")
          )
            return false;
          const value = operand.value;
          if (!Number.isSafeInteger(value) || value < 0 || value >= 2 ** (8 * (form.bytes - 1)))
            return false;
          const byte = (value >>> (8 * (address - opcodeAddress - 1))) & 0xff;
          return byte !== C64_AUTOSTART_SIGNATURE.bytes[address - C64_AUTOSTART_SIGNATURE.start];
        });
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
