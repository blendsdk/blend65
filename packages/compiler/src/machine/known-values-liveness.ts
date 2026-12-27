import { machineSuccessors } from "./lower-control.js";
import { READ_OPCODES } from "./nmos6510-access.js";
import type { MachineBlock, MachineFunction, MachineInstruction } from "./machine-types.js";

const STORES = new Set(["sta", "stx", "sty"]);
const RMW = new Set(["inc", "dec", "asl", "lsr", "rol", "ror"]);

/**
 * Independently recompute backwards byte liveness on the final function.
 * The optimizer searches forwards from a store; this check instead solves
 * live-in/live-out equations for all blocks. Calls and unknown accesses make
 * a byte live. Only an actual direct overwrite kills its old value.
 * @example const unread = temporaryLiveness(finalFunction);
 */
export function temporaryLiveness(
  fn: MachineFunction,
): (block: MachineBlock, index: number, byte: number) => boolean {
  const cache = new Map<number, ReadonlyMap<string, boolean>>();
  const transfer = (i: MachineInstruction, byte: number, live: boolean): boolean => {
    if (["jsr", "brk", "rti", "plp", "jmp", "rts"].includes(i.opcode)) return true;
    const direct =
      ["absolute", "zero-page"].includes(i.mode) && i.operand?.kind === "absolute"
        ? i.operand.value
        : undefined;
    if (
      (READ_OPCODES.has(i.opcode) || RMW.has(i.opcode)) &&
      !["immediate", "accumulator"].includes(i.mode) &&
      (direct === undefined || direct === byte)
    )
      return true;
    for (const effect of i.memory)
      if (
        effect.kind === "read" &&
        (effect.address.kind !== "absolute" ||
          (effect.address.value <= byte && byte < effect.address.value + effect.width))
      )
        return true;
    if (STORES.has(i.opcode)) return direct === undefined ? true : direct === byte ? false : live;
    if (i.memory.some((m) => m.kind === "write" && m.address.kind !== "absolute")) return true;
    return live;
  };
  const liveOut = (block: MachineBlock, incoming: ReadonlyMap<string, boolean>): boolean => {
    if (block.terminator.kind === "return") return false;
    const successors = machineSuccessors(block);
    return successors.length === 0 || successors.some((label) => incoming.get(label) !== false);
  };
  return (block, index, byte) => {
    let incoming = cache.get(byte);
    if (incoming === undefined) {
      const current = new Map(fn.blocks.map((b) => [b.label, false]));
      let changed = true;
      while (changed) {
        changed = false;
        for (const b of [...fn.blocks].reverse()) {
          let live = liveOut(b, current);
          for (let at = b.instructions.length - 1; at >= 0; at--)
            live = transfer(b.instructions[at]!, byte, live);
          if (current.get(b.label) !== live) {
            current.set(b.label, live);
            changed = true;
          }
        }
      }
      incoming = current;
      cache.set(byte, current);
    }
    let live = liveOut(block, incoming);
    for (let at = block.instructions.length - 1; at >= index; at--)
      live = transfer(block.instructions[at]!, byte, live);
    return !live;
  };
}
