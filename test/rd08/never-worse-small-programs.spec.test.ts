import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

/**
 * Three small things an optimized build must never do worse than an expert,
 * or than the unoptimized build of the same program:
 *
 * - A value read once from a hardware register and then used through
 *   several variables is still read once. Every `peek` is one volatile
 *   access, so copying its result into another variable must not read the
 *   register again, and every `poke` still happens once, in source order.
 *   These programs must build in every mode.
 * - An optimized build of these programs contains no `JMP` to the
 *   instruction directly after it. Such a jump does nothing but cost three
 *   bytes and three cycles. This holds for programs like these, which ask
 *   for no exact timing and place no function at a fixed address, not for
 *   every program.
 * - A `size` build never loads more bytes than the `none` build of the
 *   same program. Only the whole loaded program counts: a few bytes more
 *   in one part and more saved in another is a legitimate win.
 *
 * Instructions are read from the built program image, the way the CPU
 * would meet them, and never by searching for byte patterns. Only
 * documented 6502 instructions are accepted. A constant address is reached
 * with zero-page or absolute addressing, so an indexed or indirect access
 * that could touch a watched register counts as an unknown access.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const OPTIMIZED = ["size", "speed", "balanced"] as const;
const MODES = ["none", ...OPTIMIZED] as const;
type Mode = (typeof MODES)[number];

/** The BASIC stub's `SYS 2061` enters generated start-up here. */
const PROGRAM_ENTRY = 0x080d;

const hex = (value: number, digits: number) => `$${value.toString(16).padStart(digits, "0")}`;

function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`Missing ${what}`);
  return value;
}

// ---------------------------------------------------------------------------
// Reading 6502 instructions from the program image

type Addressing =
  | "imp"
  | "imm"
  | "zp"
  | "zpx"
  | "zpy"
  | "abs"
  | "absx"
  | "absy"
  | "ind"
  | "indx"
  | "indy"
  | "rel";

const LENGTH: Readonly<Record<Addressing, number>> = {
  imp: 1,
  imm: 2,
  zp: 2,
  zpx: 2,
  zpy: 2,
  indx: 2,
  indy: 2,
  rel: 2,
  abs: 3,
  absx: 3,
  absy: 3,
  ind: 3,
};

const ALU: readonly Addressing[] = ["imm", "zp", "zpx", "abs", "absx", "absy", "indx", "indy"];
const SHIFT: readonly Addressing[] = ["imp", "zp", "zpx", "abs", "absx"];

/** Every documented NMOS 6502 opcode, as mnemonic, addressing modes and opcodes in the same order. */
const OPCODE_TABLE: readonly (readonly [string, readonly Addressing[], readonly number[]])[] = [
  ["adc", ALU, [0x69, 0x65, 0x75, 0x6d, 0x7d, 0x79, 0x61, 0x71]],
  ["and", ALU, [0x29, 0x25, 0x35, 0x2d, 0x3d, 0x39, 0x21, 0x31]],
  ["cmp", ALU, [0xc9, 0xc5, 0xd5, 0xcd, 0xdd, 0xd9, 0xc1, 0xd1]],
  ["eor", ALU, [0x49, 0x45, 0x55, 0x4d, 0x5d, 0x59, 0x41, 0x51]],
  ["lda", ALU, [0xa9, 0xa5, 0xb5, 0xad, 0xbd, 0xb9, 0xa1, 0xb1]],
  ["ora", ALU, [0x09, 0x05, 0x15, 0x0d, 0x1d, 0x19, 0x01, 0x11]],
  ["sbc", ALU, [0xe9, 0xe5, 0xf5, 0xed, 0xfd, 0xf9, 0xe1, 0xf1]],
  [
    "sta",
    ["zp", "zpx", "abs", "absx", "absy", "indx", "indy"],
    [0x85, 0x95, 0x8d, 0x9d, 0x99, 0x81, 0x91],
  ],
  ["asl", SHIFT, [0x0a, 0x06, 0x16, 0x0e, 0x1e]],
  ["lsr", SHIFT, [0x4a, 0x46, 0x56, 0x4e, 0x5e]],
  ["rol", SHIFT, [0x2a, 0x26, 0x36, 0x2e, 0x3e]],
  ["ror", SHIFT, [0x6a, 0x66, 0x76, 0x6e, 0x7e]],
  ["inc", ["zp", "zpx", "abs", "absx"], [0xe6, 0xf6, 0xee, 0xfe]],
  ["dec", ["zp", "zpx", "abs", "absx"], [0xc6, 0xd6, 0xce, 0xde]],
  ["ldx", ["imm", "zp", "zpy", "abs", "absy"], [0xa2, 0xa6, 0xb6, 0xae, 0xbe]],
  ["ldy", ["imm", "zp", "zpx", "abs", "absx"], [0xa0, 0xa4, 0xb4, 0xac, 0xbc]],
  ["stx", ["zp", "zpy", "abs"], [0x86, 0x96, 0x8e]],
  ["sty", ["zp", "zpx", "abs"], [0x84, 0x94, 0x8c]],
  ["cpx", ["imm", "zp", "abs"], [0xe0, 0xe4, 0xec]],
  ["cpy", ["imm", "zp", "abs"], [0xc0, 0xc4, 0xcc]],
  ["bit", ["zp", "abs"], [0x24, 0x2c]],
  ["jmp", ["abs", "ind"], [0x4c, 0x6c]],
  ["jsr", ["abs"], [0x20]],
  ...(
    [
      ["bpl", 0x10],
      ["bmi", 0x30],
      ["bvc", 0x50],
      ["bvs", 0x70],
      ["bcc", 0x90],
      ["bcs", 0xb0],
      ["bne", 0xd0],
      ["beq", 0xf0],
    ] as const
  ).map(([name, code]) => [name, ["rel"], [code]] as const),
  ...(
    [
      ["brk", 0x00],
      ["php", 0x08],
      ["clc", 0x18],
      ["plp", 0x28],
      ["sec", 0x38],
      ["rti", 0x40],
      ["pha", 0x48],
      ["cli", 0x58],
      ["rts", 0x60],
      ["pla", 0x68],
      ["sei", 0x78],
      ["dey", 0x88],
      ["txa", 0x8a],
      ["tya", 0x98],
      ["txs", 0x9a],
      ["tay", 0xa8],
      ["tax", 0xaa],
      ["clv", 0xb8],
      ["tsx", 0xba],
      ["iny", 0xc8],
      ["dex", 0xca],
      ["cld", 0xd8],
      ["inx", 0xe8],
      ["nop", 0xea],
      ["sed", 0xf8],
    ] as const
  ).map(([name, code]) => [name, ["imp"], [code]] as const),
];

const OPCODES = new Map<number, { readonly name: string; readonly mode: Addressing }>(
  OPCODE_TABLE.flatMap(([name, modes, codes]) =>
    codes.map((code, index) => [code, { name, mode: required(modes[index], "mode") }] as const),
  ),
);

const READS = new Set([
  "adc",
  "and",
  "bit",
  "cmp",
  "cpx",
  "cpy",
  "eor",
  "lda",
  "ldx",
  "ldy",
  "ora",
  "sbc",
]);
const READ_MODIFY_WRITE = new Set(["asl", "lsr", "rol", "ror", "inc", "dec"]);
const WRITES = new Set(["sta", "stx", "sty"]);

/** The bytes a program image loads, starting at `start`. */
interface Image {
  readonly start: number;
  readonly bytes: Uint8Array;
}

interface Instruction {
  readonly address: number;
  readonly name: string;
  readonly mode: Addressing;
  /** The operand byte or word, or the branch target for a relative branch. */
  readonly operand: number;
  readonly next: number;
}

const inImage = (image: Image, address: number) =>
  address >= image.start && address < image.start + image.bytes.length;

/** A PRG file: a two-byte load address, then the loaded bytes. */
function imageOf(prg: Uint8Array): Image {
  if (prg.length < 3) throw new TypeError("The program file has no loaded bytes");
  return {
    start: required(prg[0], "load address") | (required(prg[1], "load address") << 8),
    bytes: prg.subarray(2),
  };
}

/** Decode the instruction at `address`; bytes that are no documented instruction are refused. */
function decode(image: Image, address: number): Instruction {
  const at = (offset: number) => {
    if (!inImage(image, address + offset))
      throw new RangeError(`The instruction at ${hex(address, 4)} runs past the program image`);
    return required(image.bytes[address + offset - image.start], "image byte");
  };
  const opcode = OPCODES.get(at(0));
  if (opcode === undefined)
    throw new TypeError(`${hex(at(0), 2)} at ${hex(address, 4)} is no documented instruction`);
  const length = LENGTH[opcode.mode];
  const next = address + length;
  let operand = 0;
  if (length === 2) operand = at(1);
  if (length === 3) operand = at(1) | (at(2) << 8);
  if (opcode.mode === "rel")
    operand = (next + (operand < 0x80 ? operand : operand - 0x100)) & 0xffff;
  return { address, ...opcode, operand, next };
}

type Range = readonly [start: number, end: number];

const inRanges = (ranges: readonly Range[], address: number) =>
  ranges.some(([start, end]) => address >= start && address < end);

/**
 * Every instruction the CPU can reach from the roots: execution falls
 * through to the next instruction, a branch may go either way, a call
 * returns after the call, and `JMP`, `RTS` and `RTI` end their path.
 * Control flow the image cannot settle fails the test instead of being
 * skipped: an indirect jump, `BRK`, and any jump, branch, call or
 * fallthrough out of the image, into ROM included.
 */
function reachable(image: Image, roots: readonly number[]): Instruction[] {
  const seen = new Map<number, Instruction>();
  const pending = [...roots];
  const follow = (target: number, from: number, how: string) => {
    if (!inImage(image, target))
      throw new Error(`Unresolved ${how} to ${hex(target, 4)} at ${hex(from, 4)}`);
    pending.push(target);
  };
  while (pending.length > 0) {
    const address = required(pending.pop(), "address");
    if (seen.has(address)) continue;
    const instruction = decode(image, address);
    seen.set(address, instruction);
    const { name, mode, operand, next } = instruction;
    if (name === "brk" || (name === "jmp" && mode === "ind"))
      throw new Error(`Unresolved ${name} at ${hex(address, 4)}`);
    if (mode === "rel") {
      follow(operand, address, "branch");
      follow(next, address, "fallthrough");
    } else if (name === "jsr") {
      follow(operand, address, "call");
      follow(next, address, "fallthrough");
    } else if (name === "jmp") follow(operand, address, "jump");
    else if (name !== "rts" && name !== "rti") follow(next, address, "fallthrough");
  }
  return [...seen.values()].sort((left, right) => left.address - right.address);
}

/** Reachable `JMP`s whose target is the address directly after the jump. */
function jumpsToNext(image: Image, roots: readonly number[]): string[] {
  return reachable(image, roots)
    .filter(({ name, mode, operand, next }) => name === "jmp" && mode === "abs" && operand === next)
    .map(({ address }) => `jmp ${hex(address + 3, 4)} at ${hex(address, 4)}`);
}

/**
 * The watched accesses one instruction makes, as `read $d012` or
 * `write $d020`. A read-modify-write instruction writes its target twice
 * on the NMOS 6502, first the old value and then the new one. An indexed
 * absolute access may also read the address formed before the carry into
 * the high byte, anywhere in the base address's page; stores and
 * read-modify-writes always make that read. So an indexed access counts as
 * unknown when its target range or its base page holds a watched address.
 * An indirect access can reach any address and always counts as unknown.
 */
function accesses(instruction: Instruction, watched: ReadonlySet<number>): string[] {
  const { name, mode, operand } = instruction;
  const modifies = READ_MODIFY_WRITE.has(name) && mode !== "imp";
  const reads = READS.has(name) || modifies;
  const writes = WRITES.has(name) || modifies;
  if (!reads && !writes) return [];
  if (mode === "abs" || mode === "zp") {
    if (!watched.has(operand)) return [];
    const write = `write ${hex(operand, 4)}`;
    return [
      ...(reads ? [`read ${hex(operand, 4)}`] : []),
      ...(writes ? [write] : []),
      ...(modifies ? [write] : []),
    ];
  }
  if (mode === "absx" || mode === "absy") {
    const reach = [...watched].some(
      (address) =>
        (address >= operand && address <= operand + 0xff) ||
        (address & 0xff00) === (operand & 0xff00),
    );
    return reach ? [`unknown ${name} ${hex(operand, 4)},${mode === "absx" ? "x" : "y"}`] : [];
  }
  if (mode === "indx") return [`unknown ${name} (${hex(operand, 2)},x)`];
  if (mode === "indy") return [`unknown ${name} (${hex(operand, 2)}),y`];
  return [];
}

/**
 * Follow `main` the way the CPU runs it, through calls into the program's
 * own code and back, and list every watched access in order, until `main`
 * hands control back. `main` hands back when, outside every call it made,
 * execution enters start-up by any route, jump, fallthrough or return, or
 * when `main` returns to the start-up code that called it. What start-up
 * does after that, such as putting back the display registers it saved, is
 * not `main`'s work. Entering start-up from inside a called function is
 * refused. The programs walked here have no conditions or loops and call
 * nothing outside the program, so a branch, an indirect jump, `RTI`, `BRK`
 * and any call or jump out of the image are refused as unresolved.
 */
function walk(
  image: Image,
  entry: number,
  watched: ReadonlySet<number>,
  startUp: readonly Range[],
): string[] {
  const trace: string[] = [];
  const returns: number[] = [];
  let address = entry;
  for (let steps = 0; steps < 100_000; steps += 1) {
    if (inRanges(startUp, address)) {
      if (returns.length === 0) return trace;
      throw new Error(`Code called by main enters start-up at ${hex(address, 4)}`);
    }
    const instruction = decode(image, address);
    const { name, mode, operand, next } = instruction;
    trace.push(...accesses(instruction, watched));
    if (mode === "rel" || mode === "ind" || name === "rti" || name === "brk")
      throw new Error(
        `Unresolved ${name} at ${hex(address, 4)}: the walk follows straight-line code`,
      );
    if ((name === "jsr" || name === "jmp") && !inImage(image, operand))
      throw new Error(`Unresolved ${name} to ${hex(operand, 4)} at ${hex(address, 4)}`);
    if (name === "jsr") {
      returns.push(next);
      address = operand;
    } else if (name === "jmp") address = operand;
    else if (name === "rts") {
      const back = returns.pop();
      // A return outside every call leaves `main` for the code that called it.
      if (back === undefined) return trace;
      address = back;
    } else address = next;
  }
  throw new Error(`main did not return within 100,000 instructions from ${hex(entry, 4)}`);
}

// ---------------------------------------------------------------------------
// Reading the public build output

type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;
type Built =
  | { readonly ok: true; readonly artifacts: Artifacts }
  | { readonly ok: false; readonly why: string };

const builds = new Map<string, Promise<Built>>();

/** Build a program once per mode and keep either its artifacts or why it did not build. */
function build(source: string, mode: Mode): Promise<Built> {
  const key = `${mode}\n${source}`;
  let pending = builds.get(key);
  if (pending === undefined) {
    pending = withProfileProject(source, PROFILE, async (project): Promise<Built> => {
      const result = await buildProject({ project, optimization: mode });
      if (result.kind !== "success") return { ok: false, why: JSON.stringify(result.diagnostics) };
      return { ok: true, artifacts: await readProfileArtifacts(result) };
    });
    builds.set(key, pending);
  }
  return pending;
}

async function artifacts(source: string, mode: Mode): Promise<Artifacts> {
  const built = await build(source, mode);
  if (!built.ok) throw new Error(`The ${mode} build failed: ${built.why}`);
  return built.artifacts;
}

/** The entry address of `main`, from the debug record. */
function mainEntry({ debug }: Artifacts): number {
  const locations = profileRecords(debug.locations);
  for (const symbol of profileRecords(debug.symbols)) {
    if (symbol.kind !== "function" || symbol.qualifiedName !== "src/game.blend::Game.main")
      continue;
    if (!Array.isArray(symbol.locationIndexes) || symbol.locationIndexes.length !== 1) break;
    const location = required(locations[symbol.locationIndexes[0] as number], "main's location");
    const availability = profileRecord(location.availability);
    const bytes = availability.bytesHex;
    if (
      availability.kind !== "constant" ||
      typeof bytes !== "string" ||
      !/^[0-9a-f]{4}$/u.test(bytes)
    )
      break;
    return Number.parseInt(bytes.slice(0, 2), 16) | (Number.parseInt(bytes.slice(2), 16) << 8);
  }
  throw new TypeError("main has no constant entry address");
}

/** Where platform start-up's code lies, as start and end-exclusive address pairs. */
function startUpCode({ memory }: Artifacts): Range[] {
  const ranges: Range[] = [];
  for (const block of profileRecords(memory.intervals)) {
    const owner = profileRecord(block.owner);
    if (block.addressSpaceId !== "cpu16" || block.kind !== "code") continue;
    if (owner.kind !== "platform" || owner.id !== "startup") continue;
    if (typeof block.start !== "number" || typeof block.end !== "number")
      throw new TypeError(`Start-up block has no valid extent: ${JSON.stringify(block)}`);
    ranges.push([block.start, block.end]);
  }
  if (ranges.length === 0) throw new Error("The build reports no start-up code");
  return ranges;
}

// ---------------------------------------------------------------------------
// Controls for the readers above

describe("never worse small programs: reading the image", () => {
  const image = (start: number, bytes: number[]): Image => ({
    start,
    bytes: Uint8Array.from(bytes),
  });

  it("should find a jump to the next instruction only where it can be reached", () => {
    expect(
      jumpsToNext(image(0x900, [0x4c, 0x03, 0x09, 0x60, 0x4c, 0x07, 0x09, 0x60]), [0x900]),
    ).toEqual(["jmp $0903 at $0900"]);
  });

  it("should follow branches both ways and calls into their targets", () => {
    const bytes = [0x90, 0x03, 0x4c, 0x05, 0x09, 0x20, 0x09, 0x09, 0x60, 0x4c, 0x0c, 0x09, 0x60];
    expect(jumpsToNext(image(0x900, bytes), [0x900])).toEqual([
      "jmp $0905 at $0902",
      "jmp $090c at $0909",
    ]);
  });

  it("should not count a jump elsewhere", () => {
    expect(jumpsToNext(image(0x900, [0x4c, 0x04, 0x09, 0xea, 0x60]), [0x900])).toEqual([]);
  });

  it("should refuse bytes that are no documented instruction", () => {
    expect(() => reachable(image(0x900, [0x02]), [0x900])).toThrow("no documented instruction");
  });

  it("should list the watched accesses of main and its calls in order", () => {
    const bytes = [
      0xad, 0x12, 0xd0, 0x8d, 0x20, 0xd0, 0x20, 0x0a, 0x09, 0x60, 0x8d, 0x21, 0xd0, 0xae, 0x00,
      0xc0, 0x60,
    ];
    expect(walk(image(0x900, bytes), 0x900, new Set([0xd012, 0xd020, 0xd021]), [])).toEqual([
      "read $d012",
      "write $d020",
      "write $d021",
    ]);
  });

  // In the next controls start-up's restoration, `sta $D020 / rts`, lies at
  // `restore`; main writes $D021 and then hands back.
  const colours = new Set([0xd020, 0xd021]);
  const RESTORE = [0x8d, 0x20, 0xd0, 0x60];

  it("should end the walk where main jumps back into start-up", () => {
    const bytes = [...RESTORE, 0x8d, 0x21, 0xd0, 0x4c, 0x00, 0x09];
    expect(walk(image(0x900, bytes), 0x904, colours, [[0x900, 0x904]])).toEqual(["write $d021"]);
  });

  // The form the repairs aim at: main's last instruction is followed
  // directly by start-up's restoration, with no jump between them.
  it("should accept main running straight on into start-up's restoration", () => {
    const bytes = [0xa9, 0x01, 0x8d, 0x21, 0xd0, ...RESTORE];
    const program = image(0x8fb, bytes);
    expect(walk(program, 0x8fb, colours, [[0x900, 0x904]])).toEqual(["write $d021"]);
    expect(jumpsToNext(program, [0x8fb])).toEqual([]);
  });

  it("should refuse a call from main into start-up", () => {
    const bytes = [...RESTORE, 0x8d, 0x21, 0xd0, 0x20, 0x00, 0x09];
    expect(() => walk(image(0x900, bytes), 0x904, colours, [[0x900, 0x904]])).toThrow(
      "Code called by main enters start-up at $0900",
    );
  });

  it("should refuse a jump into start-up from a function main called", () => {
    const bytes = [...RESTORE, 0x20, 0x08, 0x09, 0x60, 0x4c, 0x00, 0x09];
    expect(() => walk(image(0x900, bytes), 0x904, colours, [[0x900, 0x904]])).toThrow(
      "Code called by main enters start-up at $0900",
    );
  });

  it("should refuse a function main called running on into start-up", () => {
    const bytes = [0x20, 0x04, 0x09, 0x60, 0x8d, 0x21, 0xd0, ...RESTORE];
    expect(() => walk(image(0x900, bytes), 0x900, colours, [[0x907, 0x90b]])).toThrow(
      "Code called by main enters start-up at $0907",
    );
  });

  it.each([
    ["a call into ROM", [0x20, 0xd2, 0xff, 0x60], "Unresolved jsr to $ffd2"],
    ["a jump out of the image", [0x4c, 0x00, 0xc0], "Unresolved jmp to $c000"],
    ["an indirect jump", [0x6c, 0x14, 0x03], "Unresolved jmp"],
    ["a branch", [0xd0, 0x00, 0x60], "Unresolved bne"],
    ["a BRK", [0x00, 0x00], "Unresolved brk"],
  ])("should refuse %s on the walk", (_, bytes, message) => {
    expect(() => walk(image(0x900, bytes), 0x900, new Set(), [])).toThrow(message);
  });

  it.each([
    ["a call into the KERNAL ROM", [0x20, 0xd2, 0xff, 0x60], "Unresolved call to $ffd2"],
    ["a call into the interrupt entry", [0x20, 0x48, 0xff, 0x60], "Unresolved call to $ff48"],
    ["a call out of the image into RAM", [0x20, 0x00, 0xc0, 0x60], "Unresolved call to $c000"],
    ["a jump out of the image", [0x4c, 0x00, 0xc0], "Unresolved jump"],
    ["an indirect jump", [0x6c, 0x14, 0x03], "Unresolved jmp"],
    ["a branch out of the image", [0xd0, 0x10, 0x60], "Unresolved branch"],
    ["running past the end of the image", [0xea], "Unresolved fallthrough"],
    ["a BRK", [0x00, 0x00], "Unresolved brk"],
  ])("should refuse %s when finding reachable code", (_, bytes, message) => {
    expect(() => reachable(image(0x900, bytes), [0x900])).toThrow(message);
  });

  it("should count an indexed or indirect access that may touch a watched register as unknown", () => {
    const bytes = [0x9d, 0x00, 0xd0, 0xb1, 0xfb, 0xbd, 0x00, 0x04, 0x60];
    expect(walk(image(0x900, bytes), 0x900, new Set([0xd012]), [])).toEqual([
      "unknown sta $d000,x",
      "unknown lda ($fb),y",
    ]);
  });

  // `lda $D0FF,x` with X = $13 first reads $D012, before the carry reaches
  // the high byte; `sta $D0FF,x` makes that read whatever X holds.
  it("should count the read at the uncorrected address of an indexed access", () => {
    const bytes = [0xbd, 0xff, 0xd0, 0x9d, 0xff, 0xd0, 0xb9, 0xff, 0xd0, 0xbd, 0x00, 0xd1, 0x60];
    expect(walk(image(0x900, bytes), 0x900, new Set([0xd012]), [])).toEqual([
      "unknown lda $d0ff,x",
      "unknown sta $d0ff,x",
      "unknown lda $d0ff,y",
    ]);
  });

  it("should count both writes of a read-modify-write instruction", () => {
    expect(walk(image(0x900, [0xee, 0x20, 0xd0, 0x60]), 0x900, colours, [])).toEqual([
      "read $d020",
      "write $d020",
      "write $d020",
    ]);
  });
});

// ---------------------------------------------------------------------------
// 1. A hardware read used through several variables

interface ReadProgram {
  readonly name: string;
  readonly source: string;
  /** The watched accesses of `main`, in order. */
  readonly trace: readonly string[];
}

const RASTER_WATCH = new Set([0xd012, 0xd013, 0xd020, 0xd021, 0xd022]);

const READ_PROGRAMS: readonly ReadProgram[] = [
  {
    name: "a raster read used through two variables",
    source: `module Game;
function main(): void {
  let first: byte = peek($D012);
  let second: byte = first;
  poke($D020, first);
  poke($D021, second);
}`,
    trace: ["read $d012", "write $d020", "write $d021"],
  },
  {
    name: "a raster read used three times through two variables",
    source: `module Game;
function main(): void {
  let first: byte = peek($D012);
  let second: byte = first;
  poke($D020, first);
  poke($D021, second);
  poke($D022, first);
}`,
    trace: ["read $d012", "write $d020", "write $d021", "write $d022"],
  },
  {
    name: "a raster read used through a copy of a copy",
    source: `module Game;
function main(): void {
  let first: byte = peek($D012);
  let second: byte = first;
  let third: byte = second;
  poke($D020, first);
  poke($D021, third);
}`,
    trace: ["read $d012", "write $d020", "write $d021"],
  },
  {
    // `peekw` reads the low byte, then the high byte, once each.
    name: "a word read with both halves used through two variables",
    source: `module Game;
function main(): void {
  let value: word = peekw($D012);
  let copy: word = value;
  poke($D020, lo(value));
  poke($D021, hi(copy));
}`,
    trace: ["read $d012", "read $d013", "write $d020", "write $d021"],
  },
  {
    name: "a raster read used through two variables in a function with a parameter",
    source: `module Game;
function paint(shade: byte): void {
  let first: byte = peek($D012);
  let second: byte = first;
  poke($D020, first);
  poke($D021, second);
  poke($D022, shade);
}

function main(): void {
  paint(peek($C010));
}`,
    trace: ["read $d012", "write $d020", "write $d021", "write $d022"],
  },
];

describe("never worse small programs: one hardware read", () => {
  for (const program of READ_PROGRAMS)
    describe.each(MODES)(`${program.name} in %s`, (mode) => {
      it("should build", async () => {
        const built = await build(program.source, mode);
        expect(built.ok ? "built" : built.why).toBe("built");
      }, 120_000);

      it("should read the register once and make every write once, in order", async () => {
        const built = await artifacts(program.source, mode);
        expect(
          walk(imageOf(built.prg), mainEntry(built), RASTER_WATCH, startUpCode(built)),
        ).toEqual(program.trace);
      }, 120_000);
    });
});

// ---------------------------------------------------------------------------
// 2. No jump to the next instruction
//
// These programs return from `main`, ask for no exact timing and place no
// function at a fixed address. Only for programs like these is a jump to
// the next instruction pure waste; a program that pads for timing or pins
// code to an address may need one. Every instruction reachable from the
// program's entry and from `main` counts, start-up included.

const RETURNING_PROGRAMS: readonly { readonly name: string; readonly source: string }[] = [
  {
    name: "an empty main",
    source: `module Game;
function main(): void {
}`,
  },
  {
    name: "a few pokes",
    source: `module Game;
function main(): void {
  poke($D020, 0);
  poke($D021, 6);
  poke($0286, 1);
}`,
  },
  {
    name: "a call at the end of main",
    source: `module Game;
function paint(): void {
  poke($D020, 2);
}

function main(): void {
  poke($D021, 0);
  paint();
}`,
  },
  {
    name: "a counted loop",
    source: `module Game;
place(at: $C100) let row: byte[8];

function main(): void {
  for (let i: byte = 0; i < 8; i += 1) {
    row[i] = i;
  }
}`,
  },
];

describe("never worse small programs: no jump to the next instruction", () => {
  for (const program of RETURNING_PROGRAMS)
    describe.each(OPTIMIZED)(`${program.name} in %s`, (mode) => {
      it("should contain no reachable JMP to the instruction directly after it", async () => {
        const built = await artifacts(program.source, mode);
        expect(jumpsToNext(imageOf(built.prg), [PROGRAM_ENTRY, mainEntry(built)])).toEqual([]);
      }, 120_000);
    });
});

// ---------------------------------------------------------------------------
// 3. `size` is never larger than `none`

const SMALL_PROGRAMS: readonly { readonly name: string; readonly source: string }[] = [
  {
    name: "one global counter",
    source: `module Game;
let count: byte = 0;

function main(): void {
  count = count + 1;
  poke($D020, count);
}`,
  },
  {
    name: "two locals from an input",
    source: `module Game;
function main(): void {
  let a: byte = peek($C010);
  let b: byte = a + 5;
  poke($D020, b);
}`,
  },
  {
    name: "three locals of word and byte",
    source: `module Game;
function main(): void {
  let x: word = 300;
  let y: word = x + 20;
  let z: byte = lo(y);
  poke($D020, z);
}`,
  },
  {
    name: "a counted loop with one counter",
    source: `module Game;
function main(): void {
  for (let i: byte = 0; i < 4; i += 1) {
    poke($D020, i);
  }
}`,
  },
  {
    name: "a function with a parameter and a result",
    source: `module Game;
function twice(value: byte): byte {
  return value + value;
}

function main(): void {
  let result: byte = twice(peek($C010));
  poke($D020, result);
}`,
  },
  {
    name: "an indexed write into a placed array",
    source: `module Game;
place(at: $C100) let row: byte[4];

function main(): void {
  let k: byte = peek($C010) & 3;
  row[k] = 9;
}`,
  },
];

describe("never worse small programs: size against none", () => {
  for (const program of SMALL_PROGRAMS)
    describe(program.name, () => {
      it("should load no more bytes in size than in none", async () => {
        const none = await artifacts(program.source, "none");
        const size = await artifacts(program.source, "size");
        expect(size.prg.length - 2).toBeLessThanOrEqual(none.prg.length - 2);
      }, 120_000);
    });
});
