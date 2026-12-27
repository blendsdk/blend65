/**
 * A small model of the documented NMOS 6502 instructions over a flat 64 KiB
 * memory, for tests that check what a built program actually computes.
 *
 * It has no ROM, no I/O chips and no interrupts: every address is plain RAM,
 * and reads and writes are counted per address so a test can prove that a
 * hardware register was touched exactly once. Decimal-mode arithmetic is
 * refused rather than modelled, because no program under test enables it.
 */

type Mode =
  | "imp"
  | "acc"
  | "imm"
  | "zp"
  | "zpx"
  | "zpy"
  | "izx"
  | "izy"
  | "rel"
  | "abs"
  | "abx"
  | "aby"
  | "ind";

const LENGTH: Readonly<Record<Mode, number>> = {
  imp: 1,
  acc: 1,
  imm: 2,
  zp: 2,
  zpx: 2,
  zpy: 2,
  izx: 2,
  izy: 2,
  rel: 2,
  abs: 3,
  abx: 3,
  aby: 3,
  ind: 3,
};

/** Opcode table: one `name:mode` pair per documented opcode. */
const OPCODES = new Map<number, readonly [string, Mode]>();
function isMode(mode: string | undefined): mode is Mode {
  return mode !== undefined && Object.hasOwn(LENGTH, mode);
}
function define(name: string, table: string): void {
  for (const entry of table.trim().split(/\s+/u)) {
    const [code, mode] = entry.split(":");
    if (!isMode(mode)) throw new Error(`Unknown addressing mode in ${entry}`);
    OPCODES.set(Number.parseInt(code!, 16), [name, mode]);
  }
}
const ALU_MODES = "09:imm 05:zp 15:zpx 0d:abs 1d:abx 19:aby 01:izx 11:izy";
for (const [name, base] of [
  ["ora", 0x00],
  ["and", 0x20],
  ["eor", 0x40],
  ["adc", 0x60],
  ["lda", 0xa0],
  ["cmp", 0xc0],
  ["sbc", 0xe0],
] as const) {
  define(
    name,
    ALU_MODES.replace(
      /([0-9a-f]{2}):/gu,
      (_, code: string) => `${(Number.parseInt(code, 16) + base).toString(16).padStart(2, "0")}:`,
    ),
  );
}
define("sta", "85:zp 95:zpx 8d:abs 9d:abx 99:aby 81:izx 91:izy");
for (const [name, base] of [
  ["asl", 0x00],
  ["rol", 0x20],
  ["lsr", 0x40],
  ["ror", 0x60],
] as const) {
  const hex = (offset: number) => (base + offset).toString(16).padStart(2, "0");
  define(
    name,
    `${hex(0x0a)}:acc ${hex(0x06)}:zp ${hex(0x16)}:zpx ${hex(0x0e)}:abs ${hex(0x1e)}:abx`,
  );
}
define("dec", "c6:zp d6:zpx ce:abs de:abx");
define("inc", "e6:zp f6:zpx ee:abs fe:abx");
define("ldx", "a2:imm a6:zp b6:zpy ae:abs be:aby");
define("ldy", "a0:imm a4:zp b4:zpx ac:abs bc:abx");
define("stx", "86:zp 96:zpy 8e:abs");
define("sty", "84:zp 94:zpx 8c:abs");
define("cpx", "e0:imm e4:zp ec:abs");
define("cpy", "c0:imm c4:zp cc:abs");
define("bit", "24:zp 2c:abs");
define("jmp", "4c:abs 6c:ind");
define("jsr", "20:abs");
for (const [name, code] of Object.entries({
  bpl: "10",
  bmi: "30",
  bvc: "50",
  bvs: "70",
  bcc: "90",
  bcs: "b0",
  bne: "d0",
  beq: "f0",
}))
  define(name, `${code}:rel`);
for (const [name, code] of Object.entries({
  brk: "00",
  rts: "60",
  rti: "40",
  clc: "18",
  sec: "38",
  cli: "58",
  sei: "78",
  clv: "b8",
  cld: "d8",
  sed: "f8",
  nop: "ea",
  tax: "aa",
  txa: "8a",
  tay: "a8",
  tya: "98",
  tsx: "ba",
  txs: "9a",
  inx: "e8",
  dex: "ca",
  iny: "c8",
  dey: "88",
  pha: "48",
  php: "08",
  pla: "68",
  plp: "28",
}))
  define(name, `${code}:imp`);

/** Branch condition: status bit and the value that takes the branch. */
const BRANCHES: Readonly<Record<string, readonly [number, boolean]>> = {
  bpl: [0x80, false],
  bmi: [0x80, true],
  bvc: [0x40, false],
  bvs: [0x40, true],
  bcc: [0x01, false],
  bcs: [0x01, true],
  bne: [0x02, false],
  beq: [0x02, true],
};

/** Clocks of a reading instruction whose index stays on the page. */
const CLOCKS: Readonly<Record<Mode, number>> = {
  imp: 2,
  acc: 2,
  imm: 2,
  zp: 3,
  zpx: 4,
  zpy: 4,
  izx: 6,
  izy: 5,
  rel: 2,
  abs: 4,
  abx: 4,
  aby: 4,
  ind: 5,
};
const OWN_CLOCKS = new Map(
  Object.entries({ jsr: 6, rts: 6, rti: 6, pha: 3, php: 3, pla: 4, plp: 4 }),
);
const CHANGES_MEMORY = new Set(["asl", "rol", "lsr", "ror", "inc", "dec"]);

/** Clocks of one instruction, without the extra ones of a taken branch. */
function clocksOf(name: string, mode: Mode, leavesPage: boolean): number {
  if (name === "jmp" && mode === "abs") return 3;
  // A write always spends the clock that a read only needs when its index leaves the page.
  const indexed = Number(mode === "abx" || mode === "aby" || mode === "izy");
  if (name.startsWith("st")) return CLOCKS[mode] + indexed;
  if (CHANGES_MEMORY.has(name) && mode !== "acc") return CLOCKS[mode] + 2 + indexed;
  return OWN_CLOCKS.get(name) ?? CLOCKS[mode] + Number(leavesPage);
}

/**
 * Extras for a program that depends on hardware or never returns. `clock` counts the CPU's own
 * clocks up to and including the instruction that makes the access.
 */
export interface Mos6502Watch {
  /** Stop before the first instruction at or after this clock instead of waiting for the return. */
  readonly until?: number;
  /** Supply the value of a data read; `undefined` leaves what is in memory. */
  readonly read?: (address: number, clock: number) => number | undefined;
  /** See each write as it happens. */
  readonly write?: (address: number, value: number, clock: number) => void;
  /** See the opcode, the 16-bit base and the register of each `abs,X`, `abs,Y` and `(zp),Y`. */
  readonly indexed?: (name: string, mode: Mode, base: number, index: number) => void;
}

/** Final memory and per-address access counts of one run. */
export interface Mos6502Run {
  /** Memory after the program returned. */
  readonly memory: Uint8Array;
  /** Number of data reads per address (instruction fetches excluded). */
  readonly reads: ReadonlyMap<number, number>;
  /** Number of writes per address. */
  readonly writes: ReadonlyMap<number, number>;
  /** Clocks of the whole run; only counted for a watched one. */
  readonly clocks?: number;
}

/**
 * Load a PRG (two-byte load address first), apply `preset` bytes and call
 * `entry` as a subroutine; return once that call's RTS comes back.
 *
 * @example
 * const run = runPrg(prg, 0x080d, { 0xc001: 0x80 });
 * expect(run.memory[0xc000]).toBe(0xff);
 * expect(run.reads.get(0xc001)).toBe(1);
 */
export function runPrg(
  prg: Uint8Array,
  entry: number,
  preset: Readonly<Record<number, number>> = {},
  limit = 2_000_000,
  watch?: Mos6502Watch,
): Mos6502Run {
  const memory = new Uint8Array(0x10000);
  const load = prg[0]! | (prg[1]! << 8);
  memory.set(prg.subarray(2), load);
  for (const [address, value] of Object.entries(preset)) memory[Number(address)] = value & 0xff;
  const reads = new Map<number, number>();
  const writes = new Map<number, number>();
  let clock = 0;
  const read = (address: number) => {
    reads.set(address, (reads.get(address) ?? 0) + 1);
    return watch?.read?.(address, clock) ?? memory[address]!;
  };
  const write = (address: number, value: number) => {
    writes.set(address, (writes.get(address) ?? 0) + 1);
    watch?.write?.(address, value & 0xff, clock);
    memory[address] = value & 0xff;
  };
  let a = 0;
  let x = 0;
  let y = 0;
  let p = 0x24;
  let sp = 0xff;
  const push = (value: number) => {
    memory[0x100 + sp] = value & 0xff;
    sp = (sp - 1) & 0xff;
  };
  const pull = () => {
    sp = (sp + 1) & 0xff;
    return memory[0x100 + sp]!;
  };
  const flag = (bit: number, on: boolean) => {
    p = on ? p | bit : p & ~bit;
  };
  const nz = (value: number) => {
    flag(0x80, (value & 0x80) !== 0);
    flag(0x02, (value & 0xff) === 0);
    return value & 0xff;
  };
  const add = (value: number) => {
    if ((p & 0x08) !== 0) throw new Error("Decimal-mode arithmetic is not modelled");
    const sum = a + value + (p & 1);
    flag(0x40, (~(a ^ value) & (a ^ sum) & 0x80) !== 0);
    flag(0x01, sum > 0xff);
    a = nz(sum);
  };
  // Returning from the entry call lands on this address, which ends the run.
  const SENTINEL = 0xfff0;
  push((SENTINEL - 1) >> 8);
  push((SENTINEL - 1) & 0xff);
  let pc = entry;
  for (let step = 0; pc !== SENTINEL && clock < (watch?.until ?? Infinity); step += 1) {
    if (step >= limit) throw new Error("Program did not return within the step limit");
    const opcode = memory[pc]!;
    const decoded = OPCODES.get(opcode);
    if (decoded === undefined)
      throw new Error(`Undocumented opcode $${opcode.toString(16)} at $${pc.toString(16)}`);
    const [name, mode] = decoded;
    const low = memory[(pc + 1) & 0xffff]!;
    const word = low | (memory[(pc + 2) & 0xffff]! << 8);
    const at = pc;
    pc = (pc + LENGTH[mode]) & 0xffff;
    let address = 0;
    switch (mode) {
      case "imm":
        address = (at + 1) & 0xffff;
        break;
      case "zp":
        address = low;
        break;
      case "zpx":
        address = (low + x) & 0xff;
        break;
      case "zpy":
        address = (low + y) & 0xff;
        break;
      case "abs":
        address = word;
        break;
      case "abx":
        address = (word + x) & 0xffff;
        break;
      case "aby":
        address = (word + y) & 0xffff;
        break;
      case "izx": {
        const pointer = (low + x) & 0xff;
        address = memory[pointer]! | (memory[(pointer + 1) & 0xff]! << 8);
        break;
      }
      case "izy":
        address = ((memory[low]! | (memory[(low + 1) & 0xff]! << 8)) + y) & 0xffff;
        break;
      default:
        break;
    }
    if (watch !== undefined) {
      const index = mode === "abx" ? x : mode === "aby" || mode === "izy" ? y : 0;
      clock += clocksOf(name, mode, (((address - index) ^ address) & 0xff00) !== 0);
      if (mode === "abx" || mode === "aby" || mode === "izy")
        watch.indexed?.(name, mode, (address - index) & 0xffff, index);
    }
    const operand = () => (mode === "imm" ? memory[address]! : read(address));
    const branch = BRANCHES[name];
    if (branch !== undefined) {
      const [bit, taken] = branch;
      if (((p & bit) !== 0) === taken) {
        const next = pc;
        pc = (pc + (low >= 0x80 ? low - 0x100 : low)) & 0xffff;
        if (watch !== undefined) clock += ((next ^ pc) & 0xff00) === 0 ? 1 : 2;
      }
      continue;
    }
    switch (name) {
      case "lda":
        a = nz(operand());
        break;
      case "ldx":
        x = nz(operand());
        break;
      case "ldy":
        y = nz(operand());
        break;
      case "sta":
        write(address, a);
        break;
      case "stx":
        write(address, x);
        break;
      case "sty":
        write(address, y);
        break;
      case "ora":
        a = nz(a | operand());
        break;
      case "and":
        a = nz(a & operand());
        break;
      case "eor":
        a = nz(a ^ operand());
        break;
      case "adc":
        add(operand());
        break;
      case "sbc":
        add(operand() ^ 0xff);
        break;
      case "cmp":
      case "cpx":
      case "cpy": {
        const register = name === "cmp" ? a : name === "cpx" ? x : y;
        const value = operand();
        nz(register - value);
        flag(0x01, register >= value);
        break;
      }
      case "bit": {
        const value = operand();
        flag(0x02, (value & a) === 0);
        flag(0x80, (value & 0x80) !== 0);
        flag(0x40, (value & 0x40) !== 0);
        break;
      }
      case "asl":
      case "rol":
      case "lsr":
      case "ror":
      case "inc":
      case "dec": {
        const value = mode === "acc" ? a : read(address);
        const carry = p & 1;
        let result: number;
        if (name === "inc") result = value + 1;
        else if (name === "dec") result = value - 1;
        else if (name === "asl" || name === "rol") {
          flag(0x01, (value & 0x80) !== 0);
          result = (value << 1) | (name === "rol" ? carry : 0);
        } else {
          flag(0x01, (value & 1) !== 0);
          result = (value >> 1) | (name === "ror" ? carry << 7 : 0);
        }
        result = nz(result);
        if (mode === "acc") a = result;
        else write(address, result);
        break;
      }
      case "jmp":
        pc =
          mode === "abs"
            ? word
            : memory[word]! | (memory[(word & 0xff00) | ((word + 1) & 0xff)]! << 8);
        break;
      case "jsr": {
        const back = (at + 2) & 0xffff;
        push(back >> 8);
        push(back & 0xff);
        pc = word;
        break;
      }
      case "rts":
        pc = ((pull() | (pull() << 8)) + 1) & 0xffff;
        break;
      case "rti":
        p = pull() | 0x20;
        pc = pull() | (pull() << 8);
        break;
      case "pha":
        push(a);
        break;
      case "php":
        push(p | 0x30);
        break;
      case "pla":
        a = nz(pull());
        break;
      case "plp":
        p = pull() | 0x20;
        break;
      case "inx":
        x = nz(x + 1);
        break;
      case "dex":
        x = nz(x - 1);
        break;
      case "iny":
        y = nz(y + 1);
        break;
      case "dey":
        y = nz(y - 1);
        break;
      case "tax":
        x = nz(a);
        break;
      case "txa":
        a = nz(x);
        break;
      case "tay":
        y = nz(a);
        break;
      case "tya":
        a = nz(y);
        break;
      case "tsx":
        x = nz(sp);
        break;
      case "txs":
        sp = x;
        break;
      case "clc":
        flag(0x01, false);
        break;
      case "sec":
        flag(0x01, true);
        break;
      case "cli":
        flag(0x04, false);
        break;
      case "sei":
        flag(0x04, true);
        break;
      case "clv":
        flag(0x40, false);
        break;
      case "cld":
        flag(0x08, false);
        break;
      case "sed":
        flag(0x08, true);
        break;
      case "nop":
        break;
      default:
        throw new Error(`Opcode ${name} is not modelled`);
    }
  }
  return { memory, reads, writes, ...(watch === undefined ? {} : { clocks: clock }) };
}
