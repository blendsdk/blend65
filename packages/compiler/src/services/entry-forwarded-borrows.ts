import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "../machine/machine-types.js";
import { possiblyAsynchronous } from "./entry-storage-requests.js";
import { storedEntryBranchFree } from "./entry-stored-entry.js";
import {
  storedDirectAddress,
  storedWriterFootprints,
  storedWriters,
} from "./entry-stored-writers.js";

/** One byte of a caller's incoming pointer slot, tracked through an actual copy. */
interface PointerByte {
  /** Caller slot address whose entry value this byte carries. */
  readonly home: number;
  /** Little-endian byte of that slot. */
  readonly part: 0 | 1;
}

/** Register and memory facts of the copy walk; absence means the origin is not proved. */
interface CopyState {
  a?: PointerByte | undefined;
  x?: PointerByte | undefined;
  y?: PointerByte | undefined;
  readonly memory: Map<number, PointerByte>;
}

/** Control transfers end the walk: another body could rewrite any byte. */
const TRANSFERS = new Set(["jsr", "jmp", "rts", "rti", "brk"]);
/** Unindexed forms address exactly the byte they name. */
const DIRECT_MODES = new Set(["absolute", "zero-page"]);
/** Register copies the walk follows. */
const COPIES: Readonly<Record<string, readonly ["a" | "x" | "y", "a" | "x" | "y"]>> = {
  tax: ["a", "x"],
  tay: ["a", "y"],
  txa: ["x", "a"],
  tya: ["y", "a"],
};
/** Loads and stores, keyed by their register. */
const LOADS: Readonly<Record<string, "a" | "x" | "y">> = { lda: "a", ldx: "x", ldy: "y" };
const STORES: Readonly<Record<string, "a" | "x" | "y">> = { sta: "a", stx: "x", sty: "y" };

/** The exact byte an unindexed, non-volatile access names, if the final layout resolves it. */
function exactByte(program: MachineProgram, i: MachineInstruction): number | undefined {
  if (!DIRECT_MODES.has(i.mode) || i.memory.some((effect) => effect.volatile)) return undefined;
  const address = storedDirectAddress(program, i);
  return address !== undefined && Number.isSafeInteger(address) && address >= 0 && address < 65536
    ? address
    : undefined;
}

/**
 * Follow the caller's own incoming pointer bytes through the actual emitted copy into a
 * callee's pointer slot. A forwarded borrow is only as good as the caller's slot at the
 * copy, so the copy must run in the caller's entry block before any call, and that block
 * must not be a loop target. Any write that might hit a tracked byte forgets it.
 *
 * @param program Final placed program.
 * @param caller Body whose entry-block prefix performs the copy.
 * @param block Block holding the call or tail transfer; it must be the entry block.
 * @param count Number of instructions before the call or tail transfer.
 * @param homes Caller slot addresses that hold an authenticated incoming pointer at entry.
 * @param slot Callee slot address the call setup must fill.
 * @returns The forwarded caller slot and every byte the copy passed through, or undefined.
 * @example const copy = forwardedSlot(program, relay, relay.blocks[0], 8, [0x0c3a], 0x0c38);
 */
export function forwardedSlot(
  program: MachineProgram,
  caller: MachineFunction,
  block: MachineBlock,
  count: number,
  homes: readonly number[],
  slot: number,
): { readonly home: number; readonly bytes: ReadonlySet<number> } | undefined {
  // Only the entry block's prefix is known to run with the incoming pointers
  // intact; a call in a later block may follow arbitrary rewrites of the slots,
  // and a branch back to the entry would re-run the copy on changed slots.
  const entry = caller.blocks[0];
  if (!entry || block !== entry || !storedEntryBranchFree(caller)) return undefined;
  const state: CopyState = { memory: new Map() };
  const bytes = new Set<number>([slot, slot + 1]);
  for (const home of homes) {
    state.memory.set(home, { home, part: 0 });
    state.memory.set(home + 1, { home, part: 1 });
  }
  for (const i of entry.instructions.slice(0, count)) {
    if (TRANSFERS.has(i.opcode)) return undefined;
    const address = exactByte(program, i);
    const load = LOADS[i.opcode];
    const store = STORES[i.opcode];
    const copy = COPIES[i.opcode];
    if (load && address !== undefined) {
      state[load] = state.memory.get(address);
      if (state[load]) bytes.add(address);
    } else if (store && address !== undefined) {
      const value = state[store];
      if (value) {
        state.memory.set(address, value);
        bytes.add(address);
      } else state.memory.delete(address);
    } else if (copy) state[copy[1]] = state[copy[0]];
    else {
      for (const register of i.defines.registers)
        if (register === "a" || register === "x" || register === "y") state[register] = undefined;
      const writes =
        i.mode !== "accumulator" &&
        (i.memory.some((effect) => effect.kind === "write") ||
          ["sta", "stx", "sty", "inc", "dec", "asl", "lsr", "rol", "ror"].includes(i.opcode));
      if (writes) {
        if (address === undefined) state.memory.clear();
        else state.memory.delete(address);
      }
    }
  }
  const low = state.memory.get(slot);
  const high = state.memory.get(slot + 1);
  if (!low || !high || low.home !== high.home || low.part !== 0 || high.part !== 1)
    return undefined;
  bytes.add(low.home).add(low.home + 1);
  return { home: low.home, bytes };
}

/**
 * Whether no interrupt-capable body can write any byte a forwarded copy depends on.
 * An interrupt between the caller's entry and its call could otherwise replace the
 * incoming slot or a scratch byte in the middle of the copy. Unknown destinations
 * are treated as possible writes.
 *
 * @param program Final placed program and its complete writer inventory.
 * @param bytes Caller slot, scratch and callee slot bytes used by the copy.
 * @param charge Shared finite proof-work budget.
 * @example if (!asynchronouslyStable(program, copy.bytes, charge)) return undefined;
 */
export function asynchronouslyStable(
  program: MachineProgram,
  bytes: ReadonlySet<number>,
  charge: (amount: number) => boolean,
): boolean {
  const writers = storedWriters(program, charge);
  if (!writers) return false;
  const asynchronous = writers.filter((writer) => possiblyAsynchronous(program, writer.fn));
  const footprints = storedWriterFootprints(program, asynchronous, new Map(), charge);
  if (!footprints) return false;
  for (const writer of asynchronous) {
    if (!charge(1 + bytes.size)) return false;
    const ranges = footprints.get(writer.instruction);
    if (!ranges) return false;
    for (const byte of bytes)
      if (ranges.some((range) => byte >= range.start && byte < range.start + range.length))
        return false;
  }
  return true;
}
