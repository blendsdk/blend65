import { nmosInstructionForm } from "../target/nmos6510.js";
import type { CpuFacts } from "../target/nmos6510.js";
import { continuationStateCheck } from "./byte-update-continuations.js";
import { BYTE_WINDOW_CHANGED, byteWindowStateMask, machineInstruction } from "./lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "./machine-types.js";

type Register = "a" | "x" | "y";
type Code = readonly MachineInstruction[];

const STORES = new Set(["sta", "stx", "sty"]);
/** Operations whose two operands can change places, also in decimal mode. */
const COMMUTING = new Set(["adc", "and", "ora", "eor"]);
/** Control leaves the instruction list here, for a while or for good. */
const TRANSFERS = new Set(["jsr", "jmp", "rts", "rti", "brk"]);

/** The byte of a home that an instruction names directly. */
export function directHome({ mode, operand }: MachineInstruction): string | undefined {
  return mode === "storage" && operand?.kind === "storage" && operand.addressByte === undefined
    ? `${operand.requestId}\0${operand.offset ?? 0}`
    : undefined;
}

/** The request behind a byte of a home. */
const requestOf = (home: string) => home.slice(0, home.indexOf("\0"));

/**
 * Homes that one function alone uses, and only by their name. An interrupt entry for the NMI saves
 * the registers its handler was lowered with, so nothing in that domain takes part.
 */
function privateHomes(program: MachineProgram, kept: ReadonlySet<string>): ReadonlySet<string> {
  const users = new Map<string, string>();
  const shared = new Set(kept);
  for (const fn of [program.startup, ...program.functions])
    for (const one of fn.blocks.flatMap(({ instructions }) => instructions)) {
      const named = [one.operand, ...one.memory.map(({ address }) => address)];
      for (const place of named) {
        if (place === null || !("requestId" in place)) continue;
        const id = place.requestId;
        const direct = directHome(one) !== undefined && !one.memory.some((m) => m.volatile);
        if (!direct || (users.get(id) ?? fn.id) !== fn.id || fn.executionContext?.domain === "nmi")
          shared.add(id);
        users.set(id, fn.id);
      }
    }
  return new Set([...users.keys()].filter((id) => !shared.has(id)));
}

/**
 * Bytes and cycles of some code. A home may end up in zero page or not, so an access to one counts
 * as the shorter form: a register is then never chosen for a gain that may not be there.
 */
function costOf(code: Code): { readonly bytes: number; readonly cycles: number } {
  let [bytes, cycles] = [0, 0];
  for (const one of code) {
    const short = directHome(one) === undefined ? 0 : 1;
    bytes += one.cost.bytes - short;
    cycles += one.cost.maxCycles - short;
  }
  return { bytes, cycles };
}

/** One value of a home: the place of its store and those that use it, up to the next store. */
interface Value {
  readonly from: number;
  readonly reads: readonly number[];
}

/**
 * The values that may leave their home: read in this block only, and before anything it calls. What
 * the last store leaves behind may be read by another block that names the home, or by this one when
 * it comes back here and starts with a read.
 * @param open Homes that take part.
 * @param elsewhere Whether another block names a home too.
 */
function valuesIn(
  code: Code,
  open: ReadonlySet<string>,
  elsewhere: (home: string) => boolean,
): readonly Value[] {
  const places = new Map<string, number[]>();
  for (const [index, one] of code.entries()) {
    const home = directHome(one);
    if (home === undefined || !open.has(requestOf(home))) continue;
    places.set(home, [...(places.get(home) ?? []), index]);
  }
  const isStore = (index: number) => STORES.has(code[index]!.opcode);
  return [...places].flatMap(([home, all]) => {
    const lasting = elsewhere(home) || !isStore(all[0]!);
    return all.flatMap((from, which): Value[] => {
      if (!isStore(from)) return [];
      const rest = all.slice(which + 1);
      const end = rest.findIndex(isStore);
      const reads = end < 0 ? rest : rest.slice(0, end);
      const called = code.slice(from, reads.at(-1) ?? from).some((i) => TRANSFERS.has(i.opcode));
      return called || (end < 0 && lasting) ? [] : [{ from, reads }];
    });
  });
}

/**
 * One value of one home in a register from its store to its last read, or nothing when the
 * register is not free for all that time or an instruction on the way has no form for it.
 * @param needed Whether registers or flags are still needed behind an instruction.
 */
function keepIn(
  register: Register,
  code: Code,
  { from, reads }: Value,
  needed: (index: number, mask: number) => boolean,
  cpu: CpuFacts,
): Code | undefined {
  const bits = BYTE_WINDOW_CHANGED;
  const out: (Code | undefined)[] = code.map((one) => [one]);
  const implied = (like: MachineInstruction, opcode: string): Code => [
    machineInstruction(cpu, opcode, "implied", null, [], like.source),
  ];
  /** The same access by another instruction, when the processor has it in that form. */
  const other = (like: MachineInstruction, opcode: string): Code | undefined => {
    const mode = like.mode === "storage" ? "absolute" : like.mode;
    if (nmosInstructionForm(cpu, opcode, mode) === null) return undefined;
    const { uses, defines, cost } = machineInstruction(cpu, opcode, like.mode, like.operand);
    return [Object.freeze({ ...like, opcode, uses, defines, cost })];
  };
  /** The load of the other operand, when a read is the second operand of a commuting operation. */
  const partner = (index: number): number | undefined => {
    const at = code[index - 1]?.opcode === "clc" ? index - 2 : index - 1;
    return COMMUTING.has(code[index]!.opcode) &&
      code[at]?.opcode === "lda" &&
      at > from &&
      !reads.includes(at)
      ? at
      : undefined;
  };
  const last = reads.at(-1)!;
  const swapped = register === "a" ? partner(last) : undefined;
  for (let index = from + 1; index <= last; index += 1)
    if (!reads.includes(index) && index !== swapped)
      if (code[index]!.defines.registers.includes(register)) return undefined;

  const store = code[from]!;
  const held = store.opcode.slice(2);
  const before = code[from - 1];
  if (held === register) out[from] = [];
  else {
    if (register === "a" || held !== "a" || needed(from, bits[register])) return undefined;
    const direct =
      before?.opcode === "lda" && !needed(from, bits.a)
        ? other(before, `ld${register}`)
        : undefined;
    if (direct !== undefined) [out[from - 1], out[from]] = [direct, []];
    else if (needed(from, bits.n | bits.z)) return undefined;
    else out[from] = implied(store, `ta${register}`);
  }

  /**
   * Whether A already holds the value at a place in the new code, with N and Z describing it. Then
   * loading it adds nothing. Whatever changes A, X or Y also sets N and Z, so the last instruction
   * that did either decides. In decimal mode the flags of an addition do not describe the result.
   */
  const settled = (index: number): boolean => {
    const last = out
      .slice(0, index)
      .flatMap((part) => part ?? [])
      .findLast(({ opcode, defines }) => {
        const flags = byteWindowStateMask(defines) & (bits.n | bits.z);
        return TRANSFERS.has(opcode) || defines.registers.includes("a") || flags !== 0;
      });
    if (last === undefined || TRANSFERS.has(last.opcode)) return false;
    if (register !== "a") return [`ta${register}`, `t${register}a`].includes(last.opcode);
    return last.defines.registers.includes("a")
      ? last.opcode !== "adc" && last.opcode !== "sbc"
      : last.opcode === "tax" || last.opcode === "tay";
  };

  for (const index of reads) {
    if (out[index]!.length === 0) continue;
    const one = code[index]!;
    const { opcode } = one;
    const flags = needed(index, bits.n | bits.z);
    const next = code[index + 1];
    const toA = register === "a" ? [] : implied(one, `t${register}a`);
    if (COMMUTING.has(opcode)) {
      const at = partner(index);
      if (at === undefined || (register === "a" && index !== last)) return undefined;
      // The other operand keeps its place in the order of accesses: only a CLC can be in between.
      const exchanged = other(code[at]!, opcode);
      if (exchanged === undefined) return undefined;
      [out[at], out[index]] = [toA, exchanged];
    } else if (opcode === "lda" && settled(index)) out[index] = [];
    else if (opcode === `ld${register}`) {
      if (!flags) out[index] = [];
      else if (register !== "a" && !needed(index, bits.a)) out[index] = toA;
      else return undefined;
    } else if (opcode === "lda") {
      const ends = next !== undefined && !reads.includes(index + 1) && !needed(index + 1, bits.a);
      const quiet = ends && !needed(index + 1, bits.n | bits.z);
      const direct =
        quiet && next.opcode === "sta"
          ? other(next, `st${register}`)
          : ends && next.opcode === "cmp"
            ? other(next, `cp${register}`)
            : undefined;
      if (direct === undefined) out[index] = toA;
      else [out[index], out[index + 1]] = [[], direct];
    } else return undefined;
  }
  return out.flatMap((part) => part ?? []);
}

/** Choose for the values of one block, the largest saving first, until nothing is left to gain. */
function chooseInBlock(
  block: MachineBlock,
  valuesOf: (code: Code) => readonly Value[],
  ignored: ReturnType<typeof continuationStateCheck>,
  speed: boolean,
  cpu: CpuFacts,
): MachineBlock {
  let code = block.instructions;
  // A branch into the middle has no place in this order, and the setup of a returned object is
  // proved by its exact instructions.
  if (block.resultCalls !== undefined || code.some((i) => i.mode === "relative" || i.resultCalls))
    return block;
  const known = new Map<string, boolean>();
  /** Whether what follows a call or the block looks at it; the same question comes back often. */
  const seenBehind = (index: number, changed: number): boolean => {
    const key = `${index} ${changed}`;
    const seen = known.get(key) ?? !ignored([{ block, index, changed }]);
    known.set(key, seen);
    return seen;
  };
  const needed = (from: number, mask: number): boolean => {
    let changed = mask;
    // No change touches a call or the end, so for what follows the block as it was gives the answer.
    let index = block.instructions.length;
    for (const one of code.slice(from + 1)) {
      if (TRANSFERS.has(one.opcode)) {
        index = block.instructions.indexOf(one);
        break;
      }
      if ((byteWindowStateMask(one.uses) & changed) !== 0) return true;
      changed &= ~byteWindowStateMask(one.defines);
      if (changed === 0) return false;
    }
    return seenBehind(index, changed);
  };
  for (;;) {
    const old = costOf(code);
    let best: { readonly gain: number; readonly code: Code } | undefined;
    for (const value of valuesOf(code)) {
      const trials =
        value.reads.length === 0
          ? [code.filter((_, index) => index !== value.from)]
          : (["a", "x", "y"] as const).map((r) => keepIn(r, code, value, needed, cpu));
      for (const trial of trials) {
        if (trial === undefined) continue;
        const cost = costOf(trial);
        const [bytes, cycles] = [old.bytes - cost.bytes, old.cycles - cost.cycles];
        const gain = speed ? cycles * 256 + bytes : bytes * 256 + cycles;
        if (bytes >= 0 && cycles >= 0 && gain > (best?.gain ?? 0)) best = { gain, code: trial };
      }
    }
    if (best === undefined) break;
    code = best.code;
  }
  return code === block.instructions ? block : Object.freeze({ ...block, instructions: code });
}

/**
 * Decide for every value that lives within one block whether it stays in A, X or Y or has a home.
 *
 * A value runs from the store that writes its home to the last read before the next store. It gets
 * a register for that whole stretch, or it keeps its home; it never has both. Its uses decide which
 * register fits: an index, an operand, a comparison or a plain copy. Nothing stays in a register
 * over a call. The result is a proposal: `refusedRegisterBlocks` checks it without this reasoning.
 * No block depends on what another one does, so any of them can be left out later.
 * @param program Lowered program before its homes have addresses.
 * @param kept Homes that something other than its instructions relies on.
 * @param speed Whether cycles count before bytes.
 * @param cpu Instruction forms of the target.
 * @returns The changed blocks by their label.
 * @example const blocks = chooseBlockRegisters(program, kept, false, cpu);
 */
export function chooseBlockRegisters(
  program: MachineProgram,
  kept: ReadonlySet<string>,
  speed: boolean,
  cpu: CpuFacts,
): Map<string, MachineBlock> {
  const open = privateHomes(program, kept);
  const ignored = continuationStateCheck(program, { programExit: true });
  const changed = new Map<string, MachineBlock>();
  for (const fn of program.functions) {
    /** The only block that names a home, if there is just one. */
    const owners = new Map<string, MachineBlock | undefined>();
    for (const block of fn.blocks)
      for (const home of new Set(block.instructions.flatMap((i) => directHome(i) ?? [])))
        owners.set(home, owners.has(home) ? undefined : block);
    for (const block of fn.blocks) {
      const values = (code: Code) => valuesIn(code, open, (home) => owners.get(home) !== block);
      const now = chooseInBlock(block, values, ignored, speed, cpu);
      if (now !== block) changed.set(block.label, now);
    }
  }
  return changed;
}

/** A lowered program with some blocks replaced, and what that does to its homes. */
export interface RegisterChoice {
  readonly functions: readonly MachineFunction[];
  /** Homes that nothing uses any more. */
  readonly emptied: ReadonlySet<string>;
  /** Homes that at least one value does not reach any more. */
  readonly changedHomes: ReadonlySet<string>;
}

/**
 * Put changed blocks in the place of the old ones.
 * @example const { functions, emptied } = withBlocks(program, blocks);
 */
export function withBlocks(
  program: MachineProgram,
  blocks: ReadonlyMap<string, MachineBlock>,
): RegisterChoice {
  const functions = program.functions.map((fn) =>
    fn.blocks.some(({ label }) => blocks.has(label))
      ? Object.freeze({
          ...fn,
          blocks: Object.freeze(fn.blocks.map((block) => blocks.get(block.label) ?? block)),
        })
      : fn,
  );
  /** How often each home is written, zero for one that is only read. */
  const writes = (bodies: readonly MachineFunction[]) => {
    const count = new Map<string, number>();
    for (const one of bodies.flatMap((fn) => fn.blocks.flatMap((b) => b.instructions))) {
      const home = directHome(one);
      if (home === undefined) continue;
      const id = requestOf(home);
      count.set(id, (count.get(id) ?? 0) + (STORES.has(one.opcode) ? 1 : 0));
    }
    return count;
  };
  const [before, now] = [writes(program.functions), writes(functions)];
  const ids = [...before.keys()];
  return {
    functions: Object.freeze(functions),
    emptied: new Set(ids.filter((id) => !now.has(id))),
    changedHomes: new Set(ids.filter((id) => now.get(id) !== before.get(id))),
  };
}
