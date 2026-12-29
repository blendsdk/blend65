import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { linkedRoutine } from "./call-linkage-support.js";
import { globalAddress, labelAddresses } from "./emitted-routine-support.js";
import type { Artifacts } from "./emitted-routine-support.js";

/**
 * A counted loop that only stores one constant byte into consecutive
 * elements should cost about what an expert's fill loop costs, in code bytes
 * and in cycles per stored byte.
 *
 * Each case runs from its own small function, straight from the program
 * image, on a cycle-counting model of the NMOS 6502's documented
 * instructions: page-crossing penalties are exact, and calls into helpers are
 * followed. Code bytes are the instructions that actually ran. Cycles per
 * stored byte are measured over the fill itself, from the start of the
 * first store into the array to the end of the last one, so setup is
 * charged to code bytes and the fill's own rate is what is compared.
 *
 * Every limit comes from a form that stores strictly upward, one element
 * after the other. The language leaves the order of ordinary stores open,
 * and on a machine whose screen may show a buffer while it is being
 * cleared, a fill that runs backwards or visits pages interleaved is a
 * visible choice, so no limit depends on it.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const COSTED = ["size", "speed"] as const;
type Mode = (typeof COSTED)[number];

const SOURCE = `module Game;
place(at: $4000) let bitmap: byte[8000];
let page: byte[256];
let small: byte[100];
let bufA: byte[300];
let bufB: byte[300];
let words: word[150];
let buf: byte[200];
function fillBitmap(): void { for (let i: word = 0; i < 8000; i += 1) { bitmap[i] = $55; } }
function fillPage(): void { for (let i: word = 0; i < 256; i += 1) { page[i] = 7; } }
function fillSmall(): void { for (let i: byte = 0; i < 100; i += 1) { small[i] = 9; } }
function clearAny(t: byte[300]): void { for (let i: word = 0; i < 300; i += 1) { t[i] = 0; } }
function clearA(): void { clearAny(bufA); }
function clearB(): void { clearAny(bufB); }
function clearWords(): void { for (let i: byte = 0; i < 150; i += 1) { words[i] = 0; } }
function both(): void {
  for (let i: byte = 0; i < 25; i += 1) { poke($D400 + i, 0); }
  for (let i: byte = 0; i < 200; i += 1) { buf[i] = 3; }
}
function main(): void {
  fillBitmap();
  fillPage();
  fillSmall();
  clearA();
  clearB();
  clearWords();
  both();
}`;

/** One expert form: its measured cost and its machine code, entered at $1000. */
interface Form {
  readonly name: string;
  /** Cycles from the start of the first store into the array to the end of the last. */
  readonly window: number;
  /** Code bytes that run, including setup and the final return. */
  readonly bytes: number;
  /** Address of the array the assembled form fills. */
  readonly array: number;
  /** Machine code by load address. */
  readonly code: Readonly<Record<number, readonly number[]>>;
}

/** One fill case and the expert forms it is compared with in each mode. */
interface Case {
  readonly name: string;
  /** Function run for the case. */
  readonly entry: string;
  /** Array filled, found by its label, or a fixed address. */
  readonly array: string | number;
  readonly length: number;
  readonly value: number;
  /** Registers written by other work in front of the fill, whose code is not charged. */
  readonly uncharged?: readonly [number, number];
  /**
   * Expert forms per mode. The compiled fill passes when at least one form
   * is no cheaper than it in both cycles and bytes.
   */
  readonly forms: Readonly<Record<Mode, readonly Form[]>>;
}

/*
 * Expert forms, with MOS cycle counts: `STA abs,X` 5 cycles and 3 bytes
 * whether or not the index crosses a page, `STA (zp),Y` 6 and 2,
 * `INX`/`INY`/`DEX` 2 and 1, a branch 3 taken on its page or 2 not taken
 * and 2 bytes, `INC zp` 5 and 2, `CPY #` and immediate loads 2 and 2, `RTS`
 * 1 byte. The window counts every store into the array plus the loop
 * control between consecutive stores; setup before the first store and the
 * exit after the last are charged only to bytes. Every form stores strictly
 * upward.
 *
 * `size` compares with the smallest form. `speed` compares with forms that
 * store one, two or four elements per loop turn, so a faster unrolled loop
 * passes as long as one of them is no cheaper in both measures; for the
 * 8,000-byte array it compares with a page loop that stores eight or
 * sixteen elements per turn. Thirty-one stores per index, one per page, is
 * faster but visits the pages interleaved; it is not required, and with 109
 * bytes no listed form accepts it.
 *
 * - Upward runs of at most 256 bytes, k stores per turn: LDA #v once; then
 *   for each run of c bytes, LDX #(256 - c); loop: STA b,X; STA b+1,X; ...
 *   (k stores, with b the run's start minus 256 - c); k times INX; BNE loop.
 *   X reaches zero exactly after the run's last turn. RTS. Bytes: 3 plus
 *   4 + 4k per run. Window: 5 per byte; per run c/k - 1 turn changes of k
 *   INX and a taken BNE (2k + 3); between runs, k INX, BNE not taken and LDX
 *   (2k + 4).
 *   256 bytes: 11 bytes and 2,555 cycles (9.98 per byte), 15 and 2,169, or
 *   23 and 1,973. 100 bytes: 11 and 995 (9.95), 15 and 843, or 23 and 764.
 *   150 words, 300 bytes, as runs of 256 and 44: 19 and 2,996 (9.99), 27 and
 *   2,544, or 43 and 2,315. The eligible 200-byte fill: 11 and 1,995 (9.98),
 *   15 and 1,693, or 23 and 1,539; its sound-register loop is not charged.
 * - 8,000 bytes at a fixed address, page loop through a zero-page pointer
 *   set $C0 below the array, so the first pass covers the 64 bytes that do
 *   not fill a page and every later pass a whole page: LDA #<(b-$C0); STA p;
 *   LDA #>(b-$C0); STA p+1; LDA #v; LDX #32; LDY #$C0; loop: k times
 *   (STA (p),Y; INY); BNE loop; INC p+1; DEX; BNE loop; RTS. Bytes: 22 + 3k.
 *   Window: 8,000 stores of 6; 8,000 - 8,000/k INY between stores of one
 *   turn (2); 8,000/k - 32 turn changes inside a pass, INY and a taken BNE
 *   (5); 31 pass changes, INY, BNE not taken, INC, DEX and a taken BNE (14):
 *   64,274 + 24,000/k cycles. One store per turn: 25 bytes and 88,274
 *   (11.03 per byte); eight: 46 and 67,274 (8.41); sixteen: 70 and 65,774
 *   (8.22).
 * - 300 bytes through a parameter: the caller stores the array's address in
 *   a zero-page parameter (LDA #<a; STA p; LDA #>a; STA p+1: 8 bytes) and
 *   jumps to the callee (3); the callee: LDA #0; TAY; loop: STA (p),Y; INY;
 *   BNE loop; INC p+1; rest: STA (p),Y; INY; CPY #44; BNE rest; RTS
 *   (18 bytes). 29 bytes. Window: 300 stores of 6; 255 gaps of INY and a
 *   taken BNE (5); one step of INY, BNE not taken and INC (9); 43 gaps of
 *   INY, CPY and a taken BNE (7): 1,800 + 1,275 + 9 + 301 = 3,385 cycles,
 *   11.28 per byte.
 */

/** `STA abs,X` with a little-endian operand. */
const staX = (address: number) => [0x9d, address & 0xff, address >> 8];

/** The sound-register loop in front of the eligible fill, assembled at $1000. */
const SOUND_LOOP = [0xa9, 0x00, 0xa2, 0x00, ...staX(0xd400), 0xe8, 0xe0, 0x19, 0xd0, 0xf8];

/**
 * An upward fill of `n` bytes at $2000, `k` stores per turn, in runs of at
 * most 256 bytes, assembled at $1000 after optional code in front.
 */
function upward(n: number, k: number, value: number, before: readonly number[] = []): Form {
  const runs = Array.from({ length: Math.ceil(n / 256) }, (_, index) =>
    Math.min(256, n - index * 256),
  );
  const code = [...before, 0xa9, value];
  runs.forEach((count, index) => {
    const startX = (256 - count) & 0xff;
    const base = 0x2000 + index * 256 - startX;
    const stores = Array.from({ length: k }, (_, j) => staX(base + j)).flat();
    const steps = Array<number>(k).fill(0xe8);
    // The branch goes back over the stores and the INX instructions.
    code.push(0xa2, startX, ...stores, ...steps, 0xd0, 0x100 - (4 * k + 2));
  });
  code.push(0x60);
  const changes = runs.reduce((total, count) => total + (count / k - 1) * (2 * k + 3), 0);
  return {
    name: `${k} store${k === 1 ? "" : "s"} per turn`,
    window: 5 * n + changes + (runs.length - 1) * (2 * k + 4),
    bytes: 3 + runs.length * (4 + 4 * k),
    array: 0x2000,
    code: { 0x1000: code },
  };
}

/** The 8,000-byte page loop with `k` stores per turn, as derived above. */
function pages(k: number): Form {
  const turn = Array.from({ length: k }, () => [0x91, 0xfb, 0xc8]).flat();
  return {
    name: `a page loop with ${k} store${k === 1 ? "" : "s"} per turn`,
    window: 64_274 + 24_000 / k,
    bytes: 22 + 3 * k,
    array: 0x4000,
    code: {
      0x1000: [
        ...[0xa9, 0x40, 0x85, 0xfb, 0xa9, 0x3f, 0x85, 0xfc], // p = $3F40 at $FB/$FC
        ...[0xa9, 0x55, 0xa2, 0x20, 0xa0, 0xc0], // LDA #$55; LDX #32; LDY #$C0
        ...turn,
        ...[0xd0, 0x100 - (3 * k + 2)], // BNE to the first store
        ...[0xe6, 0xfc, 0xca, 0xd0, 0x100 - (3 * k + 7)], // INC p+1; DEX; BNE
        0x60,
      ],
    },
  };
}

const PARAMETER: Form = {
  name: "a page loop through the parameter",
  window: 3_385,
  bytes: 29,
  array: 0x2000,
  code: {
    // LDA #<a; STA p; LDA #>a; STA p+1; JMP callee
    0x1000: [0xa9, 0x00, 0x85, 0xfb, 0xa9, 0x20, 0x85, 0xfc, 0x4c, 0x00, 0x11],
    // LDA #0; TAY; STA (p),Y; INY; BNE; INC p+1; STA (p),Y; INY; CPY #44; BNE; RTS
    0x1100: [
      0xa9, 0x00, 0xa8, 0x91, 0xfb, 0xc8, 0xd0, 0xfb, 0xe6, 0xfc, 0x91, 0xfb, 0xc8, 0xc0, 0x2c,
      0xd0, 0xf9, 0x60,
    ],
  },
};

/** One, two and four stores per turn, the first alone for `size`. */
function tableForms(
  n: number,
  value: number,
  before: readonly number[] = [],
): Readonly<Record<Mode, readonly Form[]>> {
  const one = upward(n, 1, value, before);
  return { size: [one], speed: [one, upward(n, 2, value, before), upward(n, 4, value, before)] };
}

const CASES: readonly Case[] = [
  {
    name: "a placed 8,000-byte array with a word counter",
    entry: "fillBitmap",
    array: 0x4000,
    length: 8000,
    value: 0x55,
    forms: { size: [pages(1)], speed: [pages(8), pages(16)] },
  },
  {
    name: "a 256-byte table",
    entry: "fillPage",
    array: "page",
    length: 256,
    value: 7,
    forms: tableForms(256, 7),
  },
  {
    name: "a 100-byte table",
    entry: "fillSmall",
    array: "small",
    length: 100,
    value: 9,
    forms: tableForms(100, 9),
  },
  {
    name: "a 300-byte array passed as a parameter",
    entry: "clearA",
    array: "bufA",
    length: 300,
    value: 0,
    forms: { size: [PARAMETER], speed: [PARAMETER] },
  },
  {
    name: "a word array cleared with 0",
    entry: "clearWords",
    array: "words",
    length: 300,
    value: 0,
    forms: tableForms(300, 0),
  },
  {
    name: "a fill next to one that is not eligible",
    entry: "both",
    array: "buf",
    length: 200,
    value: 3,
    uncharged: [0xd400, 0xd419],
    forms: tableForms(200, 3, SOUND_LOOP),
  },
];

const builds = new Map<Mode, Artifacts>();

beforeAll(async () => {
  for (const mode of COSTED) {
    await withProfileProject(SOURCE, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization: mode });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      builds.set(mode, await readProfileArtifacts(built));
    });
  }
}, 300_000);

/** Addressing modes of the documented NMOS instructions. */
type Address =
  | "imp"
  | "acc"
  | "imm"
  | "zp"
  | "zpx"
  | "zpy"
  | "abs"
  | "abx"
  | "aby"
  | "izx"
  | "izy"
  | "ind"
  | "rel";

/** One opcode: operation, addressing mode, base cycles, and whether a page cross adds one. */
interface Opcode {
  readonly op: string;
  readonly mode: Address;
  readonly cycles: number;
  readonly crossing: boolean;
}

const sizes: Record<Address, number> = {
  imp: 1,
  acc: 1,
  imm: 2,
  zp: 2,
  zpx: 2,
  zpy: 2,
  abs: 3,
  abx: 3,
  aby: 3,
  izx: 2,
  izy: 2,
  ind: 3,
  rel: 2,
};

/**
 * The documented opcode table. Each entry lists `mode:opcode:cycles`, with a
 * trailing `+` where crossing a page adds a cycle to a read.
 */
const TABLE: Record<string, string> = {
  adc: "imm:69:2 zp:65:3 zpx:75:4 abs:6d:4 abx:7d:4+ aby:79:4+ izx:61:6 izy:71:5+",
  and: "imm:29:2 zp:25:3 zpx:35:4 abs:2d:4 abx:3d:4+ aby:39:4+ izx:21:6 izy:31:5+",
  ora: "imm:09:2 zp:05:3 zpx:15:4 abs:0d:4 abx:1d:4+ aby:19:4+ izx:01:6 izy:11:5+",
  eor: "imm:49:2 zp:45:3 zpx:55:4 abs:4d:4 abx:5d:4+ aby:59:4+ izx:41:6 izy:51:5+",
  cmp: "imm:c9:2 zp:c5:3 zpx:d5:4 abs:cd:4 abx:dd:4+ aby:d9:4+ izx:c1:6 izy:d1:5+",
  sbc: "imm:e9:2 zp:e5:3 zpx:f5:4 abs:ed:4 abx:fd:4+ aby:f9:4+ izx:e1:6 izy:f1:5+",
  lda: "imm:a9:2 zp:a5:3 zpx:b5:4 abs:ad:4 abx:bd:4+ aby:b9:4+ izx:a1:6 izy:b1:5+",
  sta: "zp:85:3 zpx:95:4 abs:8d:4 abx:9d:5 aby:99:5 izx:81:6 izy:91:6",
  ldx: "imm:a2:2 zp:a6:3 zpy:b6:4 abs:ae:4 aby:be:4+",
  ldy: "imm:a0:2 zp:a4:3 zpx:b4:4 abs:ac:4 abx:bc:4+",
  stx: "zp:86:3 zpy:96:4 abs:8e:4",
  sty: "zp:84:3 zpx:94:4 abs:8c:4",
  cpx: "imm:e0:2 zp:e4:3 abs:ec:4",
  cpy: "imm:c0:2 zp:c4:3 abs:cc:4",
  bit: "zp:24:3 abs:2c:4",
  asl: "acc:0a:2 zp:06:5 zpx:16:6 abs:0e:6 abx:1e:7",
  lsr: "acc:4a:2 zp:46:5 zpx:56:6 abs:4e:6 abx:5e:7",
  rol: "acc:2a:2 zp:26:5 zpx:36:6 abs:2e:6 abx:3e:7",
  ror: "acc:6a:2 zp:66:5 zpx:76:6 abs:6e:6 abx:7e:7",
  inc: "zp:e6:5 zpx:f6:6 abs:ee:6 abx:fe:7",
  dec: "zp:c6:5 zpx:d6:6 abs:ce:6 abx:de:7",
  jmp: "abs:4c:3 ind:6c:5",
  jsr: "abs:20:6",
  rts: "imp:60:6",
  pha: "imp:48:3",
  php: "imp:08:3",
  pla: "imp:68:4",
  plp: "imp:28:4",
  tax: "imp:aa:2",
  txa: "imp:8a:2",
  tay: "imp:a8:2",
  tya: "imp:98:2",
  tsx: "imp:ba:2",
  txs: "imp:9a:2",
  inx: "imp:e8:2",
  iny: "imp:c8:2",
  dex: "imp:ca:2",
  dey: "imp:88:2",
  clc: "imp:18:2",
  sec: "imp:38:2",
  cli: "imp:58:2",
  sei: "imp:78:2",
  clv: "imp:b8:2",
  cld: "imp:d8:2",
  sed: "imp:f8:2",
  nop: "imp:ea:2",
  bpl: "rel:10:2",
  bmi: "rel:30:2",
  bvc: "rel:50:2",
  bvs: "rel:70:2",
  bcc: "rel:90:2",
  bcs: "rel:b0:2",
  bne: "rel:d0:2",
  beq: "rel:f0:2",
};

const OPCODES = new Map<number, Opcode>();
for (const [op, entries] of Object.entries(TABLE)) {
  for (const entry of entries.split(" ")) {
    const [mode, code, cycles] = entry.split(":") as [Address, string, string];
    OPCODES.set(Number.parseInt(code, 16), {
      op,
      mode,
      cycles: Number.parseInt(cycles, 10),
      crossing: cycles.endsWith("+"),
    });
  }
}

/** What one run of a case function did. */
interface Run {
  readonly memory: Uint8Array;
  /** Cycles from the start of the first store into the array to the end of the last. */
  readonly window: number;
  /** Encoded bytes of every distinct instruction that ran and is charged to the fill. */
  readonly bytes: number;
  /** Instructions that ran, in address order, for failure messages. */
  readonly listing: string;
}

/** Memory holding code, and addresses where reaching them counts as returning. */
interface Image {
  readonly memory: Uint8Array;
  readonly stops: ReadonlySet<number>;
}

/**
 * Memory holding the program image. The function the entry function calls
 * last may continue into the startup code that restores the machine for
 * BASIC instead of returning, so reaching that code ends a run.
 */
function programImage(artifacts: Artifacts): Image {
  const memory = new Uint8Array(0x10000);
  const prg = artifacts.prg;
  memory.set(prg.subarray(2), prg[0]! | (prg[1]! << 8));
  const stops = new Set(
    [...labelAddresses(artifacts.labels)]
      .filter(([label, address]) => label.startsWith("b65_startup_") && address !== 0x080d)
      .map(([, address]) => address),
  );
  return { memory, stops };
}

/**
 * Run one function until it returns. Memory outside the code starts as
 * zero, except that the array and one byte on each side hold $EE, so the
 * result shows what the fill changed. Decimal arithmetic and interrupts are
 * outside this model and stop the run.
 *
 * When `uncharged` names an address range written by other work in front of
 * the fill, instructions that first ran before its last write there are not
 * charged to the fill's code bytes.
 */
function run(
  image: Image,
  entry: number,
  start: number,
  length: number,
  uncharged?: readonly [number, number],
): Run {
  const memory = Uint8Array.from(image.memory);
  const restore = image.stops;
  memory.fill(0xee, start - 1, start + length + 1);
  let a = 0;
  let x = 0;
  let y = 0;
  let sp = 0xfd;
  let flagC = false;
  let flagZ = false;
  let flagN = false;
  let flagV = false;
  let flagD = false;
  let flagI = true;
  let pc = entry;
  let cycles = 0;
  let first: number | undefined;
  let last = 0;
  const ran = new Map<number, string>();
  /** Cycle at which each instruction first ran. */
  const firstRan = new Map<number, number>();
  let lastUncharged = -1;
  const push = (value: number) => {
    memory[0x100 + sp] = value & 0xff;
    sp = (sp - 1) & 0xff;
  };
  const pull = () => {
    sp = (sp + 1) & 0xff;
    return memory[0x100 + sp]!;
  };
  // A return address one below $FFFF makes the final RTS land on $FFFF.
  push(0xff);
  push(0xfe);
  const nz = (value: number) => {
    flagZ = (value & 0xff) === 0;
    flagN = (value & 0x80) !== 0;
    return value & 0xff;
  };
  const word = (address: number) =>
    memory[address & 0xffff]! | (memory[(address + 1) & 0xffff]! << 8);

  while (pc !== 0xffff && !restore.has(pc)) {
    if (cycles > 2_000_000) throw new Error("The case did not return within its cycle budget");
    const opcode = OPCODES.get(memory[pc]!);
    if (opcode === undefined)
      throw new Error(`Undocumented opcode $${memory[pc]!.toString(16)} at $${pc.toString(16)}`);
    const { op, mode } = opcode;
    const at = pc;
    const operand8 = memory[(pc + 1) & 0xffff]!;
    const operand16 = word(pc + 1);
    ran.set(at, `${op} ${mode}`);
    if (!firstRan.has(at)) firstRan.set(at, cycles);
    pc = (pc + sizes[mode]) & 0xffff;
    let spent = opcode.cycles;
    let target = 0;
    const crossed = (base: number, index: number) => {
      const address = (base + index) & 0xffff;
      if (opcode.crossing && (base & 0xff00) !== (address & 0xff00)) spent += 1;
      return address;
    };
    switch (mode) {
      case "zp":
        target = operand8;
        break;
      case "zpx":
        target = (operand8 + x) & 0xff;
        break;
      case "zpy":
        target = (operand8 + y) & 0xff;
        break;
      case "abs":
        target = operand16;
        break;
      case "abx":
        target = crossed(operand16, x);
        break;
      case "aby":
        target = crossed(operand16, y);
        break;
      case "izx": {
        const pointer = (operand8 + x) & 0xff;
        target = memory[pointer]! | (memory[(pointer + 1) & 0xff]! << 8);
        break;
      }
      case "izy":
        target = crossed(memory[operand8]! | (memory[(operand8 + 1) & 0xff]! << 8), y);
        break;
      case "ind":
        // The NMOS indirect jump reads its high byte from the same page.
        target =
          memory[operand16]! | (memory[(operand16 & 0xff00) | ((operand16 + 1) & 0xff)]! << 8);
        break;
      default:
        break;
    }
    const read = () => (mode === "imm" ? operand8 : mode === "acc" ? a : memory[target]!);
    const write = (value: number) => {
      if (mode === "acc") {
        a = value & 0xff;
        return;
      }
      memory[target] = value & 0xff;
      if (target >= start && target < start + length) {
        first ??= cycles;
        last = cycles + spent;
      }
      if (uncharged !== undefined && target >= uncharged[0] && target < uncharged[1])
        lastUncharged = cycles;
    };
    const branch = (condition: boolean) => {
      if (!condition) return;
      const destination = (pc + (operand8 < 0x80 ? operand8 : operand8 - 0x100)) & 0xffff;
      spent += (pc & 0xff00) === (destination & 0xff00) ? 1 : 2;
      pc = destination;
    };
    const add = (value: number) => {
      if (flagD) throw new Error("Decimal arithmetic is outside this model");
      const sum = a + value + Number(flagC);
      flagV = (~(a ^ value) & (a ^ sum) & 0x80) !== 0;
      flagC = sum > 0xff;
      a = nz(sum);
    };
    const compare = (register: number) => {
      const value = read();
      flagC = register >= value;
      nz(register - value);
    };
    switch (op) {
      case "lda":
        a = nz(read());
        break;
      case "ldx":
        x = nz(read());
        break;
      case "ldy":
        y = nz(read());
        break;
      case "sta":
        write(a);
        break;
      case "stx":
        write(x);
        break;
      case "sty":
        write(y);
        break;
      case "adc":
        add(read());
        break;
      case "sbc":
        add(read() ^ 0xff);
        break;
      case "and":
        a = nz(a & read());
        break;
      case "ora":
        a = nz(a | read());
        break;
      case "eor":
        a = nz(a ^ read());
        break;
      case "cmp":
        compare(a);
        break;
      case "cpx":
        compare(x);
        break;
      case "cpy":
        compare(y);
        break;
      case "bit": {
        const value = read();
        flagZ = (a & value) === 0;
        flagN = (value & 0x80) !== 0;
        flagV = (value & 0x40) !== 0;
        break;
      }
      case "asl": {
        const value = read();
        flagC = (value & 0x80) !== 0;
        write(nz(value << 1));
        break;
      }
      case "lsr": {
        const value = read();
        flagC = (value & 1) !== 0;
        write(nz(value >> 1));
        break;
      }
      case "rol": {
        const value = read();
        const carry = Number(flagC);
        flagC = (value & 0x80) !== 0;
        write(nz((value << 1) | carry));
        break;
      }
      case "ror": {
        const value = read();
        const carry = flagC ? 0x80 : 0;
        flagC = (value & 1) !== 0;
        write(nz((value >> 1) | carry));
        break;
      }
      case "inc":
        write(nz(read() + 1));
        break;
      case "dec":
        write(nz(read() - 1));
        break;
      case "jmp":
        pc = target;
        break;
      case "jsr":
        push(((pc - 1) >> 8) & 0xff);
        push((pc - 1) & 0xff);
        pc = target;
        break;
      case "rts":
        pc = ((pull() | (pull() << 8)) + 1) & 0xffff;
        break;
      case "pha":
        push(a);
        break;
      case "php":
        push(
          (flagN ? 0x80 : 0) |
            (flagV ? 0x40 : 0) |
            0x30 |
            (flagD ? 8 : 0) |
            (flagI ? 4 : 0) |
            (flagZ ? 2 : 0) |
            Number(flagC),
        );
        break;
      case "pla":
        a = nz(pull());
        break;
      case "plp": {
        const value = pull();
        [flagN, flagV, flagD, flagI, flagZ, flagC] = [0x80, 0x40, 8, 4, 2, 1].map(
          (bit) => (value & bit) !== 0,
        ) as [boolean, boolean, boolean, boolean, boolean, boolean];
        break;
      }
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
      case "inx":
        x = nz(x + 1);
        break;
      case "iny":
        y = nz(y + 1);
        break;
      case "dex":
        x = nz(x - 1);
        break;
      case "dey":
        y = nz(y - 1);
        break;
      case "clc":
        flagC = false;
        break;
      case "sec":
        flagC = true;
        break;
      case "cli":
        flagI = false;
        break;
      case "sei":
        flagI = true;
        break;
      case "clv":
        flagV = false;
        break;
      case "cld":
        flagD = false;
        break;
      case "sed":
        flagD = true;
        break;
      case "nop":
        break;
      case "bpl":
        branch(!flagN);
        break;
      case "bmi":
        branch(flagN);
        break;
      case "bvc":
        branch(!flagV);
        break;
      case "bvs":
        branch(flagV);
        break;
      case "bcc":
        branch(!flagC);
        break;
      case "bcs":
        branch(flagC);
        break;
      case "bne":
        branch(!flagZ);
        break;
      case "beq":
        branch(flagZ);
        break;
      default:
        throw new Error(`Unmodelled operation ${op}`);
    }
    cycles += spent;
  }
  if (first === undefined) throw new Error("The case never stored into its array");
  const addresses = [...ran.keys()]
    .filter((address) => firstRan.get(address)! > lastUncharged)
    .sort((left, right) => left - right);
  return {
    memory,
    window: last - first,
    bytes: addresses.reduce(
      (total, address) => total + sizes[OPCODES.get(memory[address]!)!.mode],
      0,
    ),
    listing: addresses.map((address) => `$${address.toString(16)}  ${ran.get(address)}`).join("\n"),
  };
}

describe("constant fill loops", () => {
  for (const fill of CASES) {
    describe(fill.name, () => {
      // The model and every listed form agree on the expert's own code, so
      // neither the model nor a derived figure can drift without this failing.
      const forms = [
        ...new Map(
          [...fill.forms.size, ...fill.forms.speed].map((form) => [form.name, form]),
        ).values(),
      ];
      it.each(forms.map((form) => [form.name, form] as const))(
        "should measure the expert form with %s at exactly its derived cost",
        (_, form) => {
          const memory = new Uint8Array(0x10000);
          for (const [address, bytes] of Object.entries(form.code))
            memory.set(bytes, Number(address));
          const result = run(
            { memory, stops: new Set() },
            0x1000,
            form.array,
            fill.length,
            fill.uncharged,
          );
          expect([...result.memory.subarray(form.array - 1, form.array + fill.length + 1)]).toEqual(
            [0xee, ...Array<number>(fill.length).fill(fill.value), 0xee],
          );
          expect(result.window, result.listing).toBe(form.window);
          expect(result.bytes, result.listing).toBe(form.bytes);
        },
      );

      it.each(COSTED)("should cost about an expert fill in %s", (mode) => {
        const artifacts = build(mode);
        const start =
          typeof fill.array === "number"
            ? fill.array
            : globalAddress(labelAddresses(artifacts.labels), fill.array);
        const result = run(
          programImage(artifacts),
          linkedRoutine(artifacts, fill.entry).entry,
          start,
          fill.length,
          fill.uncharged,
        );
        // The model ran the real program, so the fill itself must be right.
        expect([...result.memory.subarray(start - 1, start + fill.length + 1)]).toEqual([
          0xee,
          ...Array<number>(fill.length).fill(fill.value),
          0xee,
        ]);
        const perByte = (cycles: number) => (cycles / fill.length).toFixed(2);
        const forms = fill.forms[mode]
          .map(
            (form) =>
              `${form.name}: ${form.bytes} bytes, ${form.window} cycles (${perByte(form.window)} per byte)`,
          )
          .join("\n");
        expect(
          fill.forms[mode].some(
            (form) => result.window <= form.window && result.bytes <= form.bytes,
          ),
          `measured ${result.bytes} bytes, ${result.window} cycles ` +
            `(${perByte(result.window)} per byte); expert forms:\n${forms}\n` +
            `code that ran:\n${result.listing}`,
        ).toBe(true);
      });
    });
  }
});

/** A finished build in one mode. */
function build(mode: Mode): Artifacts {
  const artifacts = builds.get(mode);
  if (artifacts === undefined) throw new Error(`Missing ${mode} build`);
  return artifacts;
}
