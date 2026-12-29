import { blocksByName, storedTransferLabel } from "./control-walk.js";
import { readLater } from "./known-values-liveness.js";
import { BYTE_WINDOW_CHANGED, byteWindowStateMask, machineSuccessors } from "./lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "./machine-types.js";

/** Registers, flags and private homes by name, each with the value it holds. */
type Values = Map<string, string>;

/** What a block does to everything outside itself. */
interface Trace {
  /** Accesses to all other memory, transfers of control and mode changes, in order. */
  readonly events: readonly string[];
  /** Registers and flags at every transfer of control inside the block, and at its end. */
  readonly states: readonly { readonly index: number; readonly values: Values }[];
}

const REGISTER_LOADS = new Set(["lda", "ldx", "ldy"]);
const REGISTER_STORES = new Set(["sta", "stx", "sty"]);
const COPIES = new Set(["tax", "tay", "txa", "tya"]);
const COMPARES: Readonly<Record<string, string>> = { cmp: "a", cpx: "x", cpy: "y" };
const STEPS = new Set(["inc", "dec", "inx", "dex", "iny", "dey"]);
const SHIFTS = new Set(["asl", "lsr", "rol", "ror"]);
const ARITHMETIC = new Set(["adc", "sbc", "and", "ora", "eor"]);
const LEAVES = new Set(["jsr", "jmp", "rts", "rti", "brk"]);
const FLAGS = new Set(["clc", "sec", "cld", "sed", "clv", "bit"]);
/** Instructions whose place among the accesses matters: the stack, interrupts and lost time. */
const ORDERED = new Set(["cli", "sei", "pha", "php", "pla", "plp", "tsx", "txs", "nop"]);
/** Everything that can differ between two builds of a block besides its memory. */
const STATE = [...Object.keys(BYTE_WINDOW_CHANGED), "d", "i"];

/** The byte that an instruction reads or writes by the name of its home, if it is a private one. */
function privateByte(
  { mode, operand }: MachineInstruction,
  isPrivate: (requestId: string) => boolean,
): string | undefined {
  return mode === "storage" &&
    operand?.kind === "storage" &&
    operand.addressByte === undefined &&
    isPrivate(operand.requestId)
    ? `${operand.requestId}+${operand.offset ?? 0}`
    : undefined;
}

/**
 * Run a block on names instead of numbers. Equal names always mean equal values; the other way
 * round is not promised, so a difference in names alone proves nothing.
 * @param name Gives the same short name to the same text, for every trace that is compared.
 */
function traceBlock(
  block: MachineBlock,
  isPrivate: (requestId: string) => boolean,
  name: (text: string) => string,
): Trace | undefined {
  const values: Values = new Map();
  const events: string[] = [];
  const states: { index: number; values: Values }[] = [];
  const get = (part: string) => values.get(part) ?? `${part}@entry`;
  /** Put a value in a register or a home; the flags N and Z describe it. */
  const result = (part: string | undefined, value: string) => {
    if (part !== undefined) values.set(part, value);
    for (const flag of ["n", "z"]) values.set(flag, value);
  };
  for (const [index, one] of block.instructions.entries()) {
    const { opcode, mode, operand, memory, uses, defines } = one;
    if (mode === "relative") return undefined;
    const home = privateByte(one, isPrivate);
    const indexed = /-([xy])$/u.exec(mode)?.[1];
    const at = JSON.stringify([mode, operand, memory, indexed && get(indexed)]);
    const access = (text: string) => events.push(name(`${text} ${at}`));
    /** The operand, read from where it is. Reading other memory is an event of its own. */
    const read = (): string => {
      if (mode === "immediate") return name(`constant ${JSON.stringify(operand)}`);
      if (home !== undefined) return get(home);
      access("read");
      return `read${events.length}`;
    };
    /** Put a result back where the operand of a shift or a step came from. */
    const write = (register: string | undefined, value: string) => {
      if (register === undefined && home === undefined) access(`write ${value}`);
      result(register ?? home, value);
    };
    if (REGISTER_LOADS.has(opcode)) result(opcode[2]!, read());
    else if (REGISTER_STORES.has(opcode)) {
      if (home === undefined) access(`write ${get(opcode[2]!)}`);
      else values.set(home, get(opcode[2]!));
    } else if (COPIES.has(opcode)) result(opcode[2]!, get(opcode[1]!));
    else if (COMPARES[opcode] !== undefined) {
      result(undefined, name(`compare ${get(COMPARES[opcode])} ${read()}`));
      values.set("c", `c:${get("n")}`);
    } else if (STEPS.has(opcode)) {
      const register = opcode.endsWith("c") ? undefined : opcode[2]!;
      const input = register === undefined ? read() : get(register);
      write(register, name(`${opcode.slice(0, 2)} ${input}`));
    } else if (SHIFTS.has(opcode)) {
      const register = mode === "accumulator" || mode === "implied" ? "a" : undefined;
      const carry = opcode.startsWith("ro") ? get("c") : "";
      write(register, name(`${opcode} ${register === undefined ? read() : get("a")} ${carry}`));
      values.set("c", `c:${get("n")}`);
    } else if (ARITHMETIC.has(opcode)) {
      // Adding and the bitwise operations give the same result and flags either way round.
      const inputs = [get("a"), read()];
      if (opcode !== "sbc") inputs.sort();
      const carry = opcode === "adc" || opcode === "sbc" ? `${get("c")} ${get("d")}` : "";
      result("a", name(`${opcode} ${inputs.join(" ")} ${carry}`));
      // In decimal mode N and Z do not describe the result, so they get names of their own.
      if (carry !== "")
        for (const flag of ["n", "z", "c", "v"]) values.set(flag, `${flag}:${get("a")}`);
    } else if (LEAVES.has(opcode)) {
      states.push({ index, values: new Map(values) });
      access(opcode);
      // What a register held before is compared here. If that differs, no route from here may look
      // at it, and those routes go through the other code and back to what follows.
      for (const part of STATE) values.set(part, name(`${part} after ${events.length}`));
    } else if (FLAGS.has(opcode) || ORDERED.has(opcode)) {
      const inputs = [...uses.registers, ...uses.flags].map(get).join(" ");
      if (ORDERED.has(opcode)) access(`${opcode} ${inputs}`);
      const from = mode === "implied" ? "" : read();
      const outcome = name(`${opcode} ${inputs} ${ORDERED.has(opcode) ? events.length : from}`);
      for (const part of [...defines.registers, ...defines.flags])
        values.set(part, `${part}:${outcome}`);
    } else return undefined;
  }
  states.push({ index: block.instructions.length, values });
  return { events, states };
}

/** Every register and flag, and those that a program does not hand back to BASIC. */
const EVERYTHING = Object.values(BYTE_WINDOW_CHANGED).reduce((all, bit) => all | bit, 0);
const NOT_HANDED_BACK = BYTE_WINDOW_CHANGED.a | BYTE_WINDOW_CHANGED.x | BYTE_WINDOW_CHANGED.y;

/**
 * Solve backwards for the whole program which registers and flags are still read. The choice asks
 * the same by following one difference forwards, so no mistake is made twice.
 *
 * A routine that is only called by name returns to those calls. Any other one may be entered by the
 * hardware or through its address. Nobody can tell what is in use there, so everything counts as
 * read at its return, and at an `rti` or a jump out of the program: what an interrupt entry saved it
 * has loaded again by then, and nothing else may differ. Only the end of the program is known:
 * start-up gives back what it saved, and that is not A, X or Y.
 * @returns The registers and flags still read from one place in a block on.
 */
function stateStillRead(program: MachineProgram): (block: MachineBlock, index: number) => number {
  const bodies = [program.startup, ...program.functions];
  const named = blocksByName(bodies);
  const owners = new Map(bodies.flatMap((fn) => fn.blocks.map((block) => [block, fn] as const)));
  const known = new Set<MachineFunction | undefined>();
  const unknown = new Set<MachineFunction | undefined>([program.startup]);
  const ownerOf = (label: string) => owners.get(named.get(label)!);
  for (const [block, fn] of owners) {
    for (const label of block.indirectTargets ?? []) unknown.add(ownerOf(label));
    for (const label of machineSuccessors(block))
      if (ownerOf(label) !== fn) known.add(ownerOf(label));
    for (const one of block.instructions) {
      const called = one.opcode === "jsr" ? storedTransferLabel(one) : undefined;
      if (called !== undefined) known.add(ownerOf(called));
      const places = [one.operand, ...one.memory.map(({ address }) => address)];
      for (const place of places)
        if (place !== null && "label" in place && place.label !== called)
          unknown.add(ownerOf(place.label));
    }
  }
  /** What is read at the start of each block, and after each routine has returned. */
  const atStart = new Map<MachineBlock, number>();
  const afterReturn = new Map<MachineFunction, number>();
  let changed = true;
  const grow = <Key>(map: Map<Key, number>, key: Key, more: number) => {
    const all = (map.get(key) ?? 0) | more;
    changed ||= all !== (map.get(key) ?? 0);
    map.set(key, all);
  };
  for (const fn of bodies)
    if (fn !== program.startup)
      grow(afterReturn, fn, known.has(fn) && !unknown.has(fn) ? 0 : EVERYTHING);
  const from = (block: MachineBlock, index: number): number => {
    const { terminator: end, instructions } = block;
    const fn = owners.get(block)!;
    let read =
      end.kind === "branch" || end.kind === "long-branch" ? byteWindowStateMask(end.uses) : 0;
    if (end.kind === "return")
      read |=
        fn === program.startup && block.label.startsWith("startup.restore")
          ? EVERYTHING & ~NOT_HANDED_BACK
          : (afterReturn.get(fn) ?? EVERYTHING);
    else if (end.kind === "unreachable" || block.indirectTargets !== undefined) read = EVERYTHING;
    for (const label of machineSuccessors(block)) {
      const next = named.get(label);
      read |= next === undefined ? EVERYTHING : (atStart.get(next) ?? 0);
      const other = next && owners.get(next)!;
      // The other routine returns to whoever called this one.
      if (other !== undefined && other !== fn && other !== program.startup)
        grow(afterReturn, other, afterReturn.get(fn) ?? EVERYTHING);
    }
    for (const one of instructions.slice(index).reverse()) {
      const called = one.opcode === "jsr" ? named.get(storedTransferLabel(one) ?? "") : undefined;
      if (called !== undefined) {
        grow(afterReturn, owners.get(called)!, read);
        read = atStart.get(called) ?? 0;
      } else if (LEAVES.has(one.opcode) || one.mode === "relative") read = EVERYTHING;
      else read = (read & ~byteWindowStateMask(one.defines)) | byteWindowStateMask(one.uses);
    }
    return read;
  };
  while (changed) {
    changed = false;
    for (const block of [...owners.keys()].reverse()) grow(atStart, block, from(block, 0));
  }
  return from;
}

/**
 * Compare a program with values kept in registers with the one it was made from, without asking
 * the rewrite why. Every changed block has to make the same accesses with the same values in the
 * same order, to all memory but the homes that only its own function uses. Where a register, a
 * flag or such a home holds something else afterwards, no route may still look at it.
 * @param before Lowered program with every value in its home.
 * @param after The same program with some of them in registers.
 * @param kept Homes that something other than these instructions relies on.
 * @returns Labels of the blocks that are not proved, or undefined when the rest differs as well.
 * @example if (refusedRegisterBlocks(program, changed, kept)?.size !== 0) return program;
 */
export function refusedRegisterBlocks(
  before: MachineProgram,
  after: MachineProgram,
  kept: ReadonlySet<string>,
): ReadonlySet<string> | undefined {
  const refused = new Set<string>();
  const everywhere = blocksByName([after.startup, ...after.functions]);
  const stillRead = stateStillRead(after);
  const users = new Map<string, Set<string>>();
  for (const program of [before, after])
    for (const fn of [program.startup, ...program.functions])
      for (const { instructions } of fn.blocks)
        for (const one of instructions) {
          const text = JSON.stringify([one.operand, one.memory]);
          for (const [, id] of text.matchAll(/"requestId":("(?:[^"\\]|\\.)*")/gu)) {
            const request = JSON.parse(id!) as string;
            const alone = privateByte(one, (named) => named === request) !== undefined;
            const open = alone && !one.memory.some(({ volatile }) => volatile);
            const all = users.get(request) ?? new Set();
            users.set(request, all.add(fn.id).add(open ? fn.id : "another"));
          }
        }
  const isPrivate = (id: string) => users.get(id)?.size === 1 && !kept.has(id);
  const names = new Map<string, string>();
  const name = (text: string): string => {
    if (!names.has(text)) names.set(text, `#${names.size}`);
    return names.get(text)!;
  };
  if (before.startup !== after.startup || before.functions.length !== after.functions.length)
    return undefined;
  for (const [position, old] of before.functions.entries()) {
    const now = after.functions[position]!;
    if (old === now) continue;
    const { blocks: oldBlocks, ...oldRest } = old;
    const { blocks: newBlocks, ...newRest } = now;
    const same = Object.entries(newRest).every(
      ([key, value]) => Reflect.get(oldRest, key) === value,
    );
    if (!same || oldBlocks.length !== newBlocks.length) return undefined;
    for (const [place, oldBlock] of oldBlocks.entries()) {
      const block = newBlocks[place]!;
      if (oldBlock === block) continue;
      const { label, terminator } = block;
      if (oldBlock.label !== label || oldBlock.terminator !== terminator) return undefined;
      const [left, right] = [oldBlock, block].map((one) => traceBlock(one, isPrivate, name));
      const proved =
        left !== undefined &&
        right !== undefined &&
        left.events.join() === right.events.join() &&
        left.states.length === right.states.length &&
        right.states.every(({ index, values }, state) => {
          const expected = left.states[state]!.values;
          let changed = 0;
          for (const part of new Set([...values.keys(), ...expected.keys()])) {
            if ((values.get(part) ?? `${part}@entry`) === (expected.get(part) ?? `${part}@entry`))
              continue;
            const bit = Reflect.get(BYTE_WINDOW_CHANGED, part) as number | undefined;
            if (bit !== undefined) changed |= bit;
            else if (part === "d" || part === "i") return false;
            else if (state < right.states.length - 1) continue;
            else {
              const use = (one: MachineInstruction) =>
                privateByte(one, isPrivate) === part ? !REGISTER_STORES.has(one.opcode) : undefined;
              const later = readLater(now, use, everywhere);
              // Nothing here knows that a call of the function finds this home empty.
              if (later(block, block.instructions.length) || later(now.blocks[0]!, 0)) return false;
            }
          }
          return (stillRead(block, index) & changed) === 0;
        });
      if (!proved) refused.add(label);
    }
  }
  return refused;
}
