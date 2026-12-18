import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { loopCodeVisible, loopMemoryMapping } from "./entry-loop-environment.js";
import { placedWriteDisjoint } from "./entry-loop-memory.js";
import type { CycleWriteAddress } from "./entry-write-address.js";

/**
 * Admit only ordinary CPU-visible RAM under proved stock-machine selection pins.
 * Fetch and read banking select the same RAM here. Ports and the hardware stack
 * are not ordinary input storage, even when their numeric addresses are low.
 *
 * @param byte One physical input address after sixteen-bit wrapping.
 * @param pins Proved effective processor-port pins, not a profile default.
 * @returns Whether this byte can supply ordinary runtime data.
 * @example plainRamSource(0xc110, 6) // true
 */
export function plainRamSource(byte: number, pins: number | undefined): boolean {
  return (
    pins !== undefined &&
    Number.isInteger(pins) &&
    pins >= 0 &&
    pins <= 7 &&
    Number.isInteger(byte) &&
    ((byte >= 2 && byte < 0x100) || (byte >= 0x200 && byte <= 0xffff)) &&
    loopCodeVisible(byte, 1, pins)
  );
}

/**
 * Reuse the port proof without recursively querying the write classifier.
 * With no address facts this supplies only provisional startup pins. The caller
 * must confirm them against every writer before retaining any read-based proof.
 *
 * @param program Actual immutable placed program.
 * @param charge Shared finite proof budget.
 * @param addresses Current machine-write facts; omission requests startup only.
 * @returns Startup pins, or a confirmed whole-program mapping, otherwise undefined.
 * @example const confirmed = readSourceMapping(program, charge, addresses);
 */
export function readSourceMapping(
  program: MachineProgram,
  charge: (amount: number) => boolean,
  addresses?: ReadonlyMap<MachineInstruction, CycleWriteAddress>,
): number | undefined {
  const bodies = [program.startup, ...program.functions];
  if (!charge(bodies.reduce((sum, fn) => sum + 1 + fn.blocks.length, 0))) return undefined;
  const entries = new Set(program.functions.flatMap((fn) => [fn.id, fn.blocks[0]?.label]));
  const omitted = new Set(addresses ? [] : bodies.flatMap((fn) => fn.blocks.map((b) => b.label)));
  /** Only supplied instruction identities can discharge an indirect writer's port obligation. */
  const portDisjoint = (i: MachineInstruction): boolean => {
    if (i.opcode === "jsr")
      return i.operand?.kind === "label" && !i.operand.offset && entries.has(i.operand.label);
    if (
      i.mode === "accumulator" ||
      !["sta", "stx", "sty", "inc", "dec", "asl", "lsr", "rol", "ror"].includes(i.opcode)
    )
      return true;
    if (i.mode !== "indirect-indexed-y" && i.mode !== "indexed-indirect-x")
      return placedWriteDisjoint(i, 0, 2, program);
    const address = addresses?.get(i);
    return (
      address?.kind === "unbounded" ||
      (address?.kind === "bounded" && address.ranges.every((range) => range.start >= 2))
    );
  };
  return loopMemoryMapping(program, omitted, charge, undefined, portDisjoint);
}
