import { reachableFrom } from "./control-walk.js";
import { machineSuccessors } from "./lower-control.js";
import { instructionAccessEnvelope } from "./nmos6510-access.js";
import type { MachineBlock, MachineFunction, MachineInstruction } from "./machine-types.js";
import { NMOS_6510 } from "../target/nmos6510.js";

const STORES = new Set(["sta", "stx", "sty"]);

/**
 * Independently recompute backwards byte liveness on the final function.
 * The optimizer searches forwards from a store; this check instead solves
 * live-in/live-out equations for all blocks, also for those outside the function
 * that it ends by jumping to. Calls and unknown accesses make a byte live. Only an
 * actual direct overwrite kills its old value.
 * @param fn The function that owns the bytes.
 * @param outside Blocks of the program by name; a jump to any other place keeps a byte live.
 * @param labels Addresses of the program's data.
 * @example const unread = temporaryLiveness(finalFunction);
 */
export function temporaryLiveness(
  fn: MachineFunction,
  outside: ReadonlyMap<string, MachineBlock> = new Map(),
  labels: ReadonlyMap<string, number> = new Map(),
): (block: MachineBlock, index: number, byte: number) => boolean {
  const cache = new Map<number, ReadonlyMap<MachineBlock, boolean>>();
  const own = new Map(fn.blocks.map((b) => [b.label, b]));
  const named = (label: string) => own.get(label) ?? outside.get(label);
  const blocks = reachableFrom(fn.blocks, (b) =>
    machineSuccessors(b).flatMap((label) => named(label) ?? []),
  );
  const transfer = (i: MachineInstruction, byte: number, live: boolean): boolean => {
    if (["jsr", "brk", "rti", "jmp", "rts"].includes(i.opcode) || i.mode === "relative")
      return true;
    if (["immediate", "implied", "accumulator"].includes(i.mode))
      return live || i.memory.length > 0;
    const accesses = instructionAccessEnvelope({ instruction: i, cpu: NMOS_6510, pc: 0, labels });
    if (accesses === null || (i.operand?.kind === "label" && i.operand.addressTransform))
      return true;
    const at = (kind: "read" | "write") =>
      accesses.some(
        (one) =>
          one.kind === kind &&
          (one.role === "data" || one.role === "pointer") &&
          one.ranges.some(({ start, end }) => start <= byte && byte <= end),
      );
    if (at("read")) return true;
    const direct = i.mode === "absolute" || i.mode === "zero-page";
    return live && !(STORES.has(i.opcode) && direct && at("write"));
  };
  /** Whether a byte is still wanted at one place, when that is known for the starts of blocks. */
  const liveAt = (
    block: MachineBlock,
    index: number,
    byte: number,
    incoming: ReadonlyMap<MachineBlock | undefined, boolean>,
  ): boolean => {
    const successors = machineSuccessors(block);
    let live =
      block.terminator.kind !== "return" &&
      (successors.length === 0 || successors.some((label) => incoming.get(named(label)) !== false));
    for (const i of block.instructions.slice(index).reverse())
      // Only the exit code gives the flags back; in the function itself that can let a handler in.
      live = (i.opcode === "plp" && own.has(block.label)) || transfer(i, byte, live);
    return live;
  };
  return (block, index, byte) => {
    let incoming = cache.get(byte);
    if (incoming === undefined) {
      const current = new Map([...blocks].map((b) => [b, false]));
      let changed = true;
      while (changed) {
        changed = false;
        for (const b of [...blocks].reverse()) {
          const live = liveAt(b, 0, byte, current);
          if (current.get(b) !== live) {
            current.set(b, live);
            changed = true;
          }
        }
      }
      incoming = current;
      cache.set(byte, current);
    }
    return !liveAt(block, index, byte, incoming);
  };
}
