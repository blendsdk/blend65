import { reachableFrom } from "./control-walk.js";
import { machineSuccessors } from "./lower-control.js";
import { instructionAccessEnvelope } from "./nmos6510-access.js";
import type { MachineBlock, MachineFunction, MachineInstruction } from "./machine-types.js";
import { NMOS_6510 } from "../target/nmos6510.js";

const STORES = new Set(["sta", "stx", "sty"]);

/**
 * Solve backwards over all blocks whether something is still read before it is overwritten. Both
 * checks of a finished rewrite ask this, one for a byte at its address and one for a home that has
 * no address yet. The rewrites themselves search on their own, so no mistake is made twice.
 * @param fn Final function.
 * @param use What one instruction in a block does with it: true reads it, false overwrites it.
 * @param outside Blocks of the program by name; a jump to any other place counts as a read.
 * @returns Whether some route from a place in a block reads it first.
 * @example const later = readLater(fn, (i) => (reads(i) ? true : writes(i) ? false : undefined));
 */
export function readLater(
  fn: MachineFunction,
  use: (instruction: MachineInstruction, block: MachineBlock) => boolean | undefined,
  outside: ReadonlyMap<string, MachineBlock> = new Map(),
): (block: MachineBlock, index: number) => boolean {
  const own = new Map(fn.blocks.map((block) => [block.label, block]));
  const next = (block: MachineBlock) =>
    machineSuccessors(block).map((label) => own.get(label) ?? outside.get(label));
  const blocks = [...reachableFrom(fn.blocks, (b) => next(b).flatMap((one) => one ?? []))];
  const incoming = new Map<MachineBlock | undefined, boolean>(blocks.map((b) => [b, false]));
  const later = (block: MachineBlock, index: number): boolean => {
    const after = next(block);
    let live =
      block.terminator.kind !== "return" &&
      (after.length === 0 || after.some((one) => incoming.get(one) !== false));
    for (const one of block.instructions.slice(index).reverse()) live = use(one, block) ?? live;
    return live;
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (const block of [...blocks].reverse()) {
      const live = later(block, 0);
      changed ||= incoming.get(block) !== live;
      incoming.set(block, live);
    }
  }
  return later;
}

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
  const cache = new Map<number, ReturnType<typeof readLater>>();
  const own = new Set(fn.blocks);
  const use = (i: MachineInstruction, block: MachineBlock, byte: number): boolean | undefined => {
    // Only the exit code gives the flags back; in the function itself that can let a handler in.
    if (i.opcode === "plp" && own.has(block)) return true;
    if (["jsr", "brk", "rti", "jmp", "rts"].includes(i.opcode) || i.mode === "relative")
      return true;
    if (["immediate", "implied", "accumulator"].includes(i.mode))
      return i.memory.length > 0 || undefined;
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
    return STORES.has(i.opcode) && direct && at("write") ? false : undefined;
  };
  return (block, index, byte) => {
    const later = cache.get(byte) ?? readLater(fn, (i, b) => use(i, b, byte), outside);
    cache.set(byte, later);
    return !later(block, index);
  };
}
