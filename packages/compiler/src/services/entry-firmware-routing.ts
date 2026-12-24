import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import type { C64FirmwareEffect } from "../target/c64-firmware-effects.js";
import { c64MmioRangeOverlaps } from "../target/c64-mmio-mirrors.js";
import { loadedRoutingIntact } from "../target/c64-loaded-firmware-routing.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";
import type { StoredWriter } from "./entry-stored-writers.js";
import { cycleWriteAddress } from "./entry-write-address.js";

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
