import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runPrg } from "../../test-support/mos6502-model.js";
import { buildProject } from "../services/services.js";
import * as evidence from "../services/evidence.js";
import { decodeMain } from "../services/boing-ball-output-test-support.js";

/**
 * `hi()` takes a word. A byte argument widens first, so its high byte is zero,
 * or the sign byte ($FF or $00) for a signed byte. The byte's own evaluation,
 * a hardware read included, still happens exactly once.
 */
const MODES = ["none", "size", "speed", "balanced"] as const;
type Mode = (typeof MODES)[number];

/** Decoded instruction offsets of each actual published PRG, excluding data and fill. */
const instructionOffsets = new WeakMap<Uint8Array, ReadonlySet<number>>();

/** Build one program and return its PRG file, load address included. */
async function build(source: string, optimization: Mode): Promise<Uint8Array> {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "byte-high-"));
  const prepared = vi.spyOn(evidence, "prepareEvidence");
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), source);
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "byte-high",
        sourceRoot: "src",
        entry: "Game",
        target: "c64-pal-prg-kernal-6581",
        assetPaths: [],
        outDir: "out",
        optimization: "none",
      }),
    );
    const built = await buildProject({ project, optimization });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const file = await readFile(join(built.generation.directory, built.generation.primaryArtifact));
    const layout = prepared.mock.calls.at(-1)?.[0].layout;
    if (layout === undefined) throw new Error("Missing the published code layout");
    const ranges = layout.intervals
      .filter(({ kind }) => kind === "code")
      .map(({ start, end }) => ({ start, end: end + 1 }));
    const code = new Uint8Array(file);
    const load = file.readUInt16LE(0);
    instructionOffsets.set(
      code,
      new Set([...decodeMain(file, ranges).keys()].map((address) => address - load + 2)),
    );
    return code;
  } finally {
    prepared.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
}

/** Positions where `bytes` occurs in `code`. */
function find(code: Uint8Array, bytes: readonly number[]): number[] {
  const found: number[] = [];
  for (let at = 0; at + bytes.length <= code.length; at += 1)
    if (bytes.every((byte, index) => code[at + index] === byte)) found.push(at);
  return found;
}

/** Absolute reads (LDA, LDX, LDY, or ADC as its second operand) of one address. */
function reads(code: Uint8Array, address: number): number {
  return [0xad, 0xae, 0xac, 0x6d].reduce(
    (sum, opcode) => sum + find(code, [opcode, address & 0xff, address >> 8]).length,
    0,
  );
}

/**
 * The immediate value loaded into the stored register right before the one
 * absolute store to `address`, or undefined otherwise. Only decoded instruction
 * starts count: an address operand such as the `$A9,$0A` in `STA $0AA9` is data,
 * not an immediate load.
 */
function storedImmediate(code: Uint8Array, address: number): number | undefined {
  const loads: Record<number, number> = {
    0x8d: 0xa9,
    0x8e: 0xa2,
    0x8c: 0xa0,
  };
  const starts = instructionOffsets.get(code);
  if (starts === undefined) throw new Error("Missing decoded instruction boundaries");
  const stores = [...starts].filter(
    (at) =>
      loads[code[at]!] !== undefined &&
      code[at + 1] === (address & 0xff) &&
      code[at + 2] === address >> 8,
  );
  expect(stores).toHaveLength(1);
  const at = stores[0]!;
  const immediate = loads[code[at]!]!;
  return starts.has(at - 2) && code[at - 2] === immediate ? code[at - 1] : undefined;
}

/** CMP #$80 / LDA #0 / SBC #0 / EOR #$FF: the sign byte of A, without a branch. */
const SIGN_BYTE = [0xc9, 0x80, 0xa9, 0x00, 0xe9, 0x00, 0x49, 0xff];

/** Positions of the sign byte of a value in A, X or Y: only the comparison differs. */
const signBytes = (code: Uint8Array): number[] =>
  [0xc9, 0xe0, 0xc0].flatMap((compare) => find(code, [compare, ...SIGN_BYTE.slice(1)]));

/**
 * Run a straight run of immediate-mode CMP, LDA, SBC, EOR, ADC, AND and ORA
 * with A = `value` and decimal mode clear, and return the final A.
 */
function runImmediates(code: readonly number[], value: number): number {
  let a = value;
  let carry = 0;
  for (let at = 0; at < code.length; at += 2) {
    const operand = code[at + 1]!;
    switch (code[at]) {
      case 0xc9:
        carry = a >= operand ? 1 : 0;
        break;
      case 0xa9:
        a = operand;
        break;
      case 0xe9: {
        const result = a - operand - (1 - carry);
        carry = result >= 0 ? 1 : 0;
        a = result & 0xff;
        break;
      }
      case 0x69: {
        const result = a + operand + carry;
        carry = result > 0xff ? 1 : 0;
        a = result & 0xff;
        break;
      }
      case 0x49:
        a ^= operand;
        break;
      case 0x29:
        a &= operand;
        break;
      case 0x09:
        a |= operand;
        break;
      default:
        throw new Error(`Unexpected opcode $${code[at]!.toString(16)}`);
    }
  }
  return a;
}

describe("the high byte of a byte", () => {
  describe.each(MODES)("in %s", (mode) => {
    it("reads the hardware register once and stores zero", async () => {
      const code = await build(
        "module Game;\nfunction main(): void { poke($C000, hi(peek($C001))); }",
        mode,
      );
      expect(reads(code, 0xc001)).toBe(1);
      expect(storedImmediate(code, 0xc000)).toBe(0);
      expect(signBytes(code)).toEqual([]);
    });

    it("stores zero for a byte variable", async () => {
      const code = await build(
        "module Game;\nfunction main(): void { let b: byte = peek($C001); poke($C000, hi(b)); }",
        mode,
      );
      expect(reads(code, 0xc001)).toBe(1);
      expect(storedImmediate(code, 0xc000)).toBe(0);
    });

    it("stores zero for a byte expression", async () => {
      const code = await build(
        "module Game;\nfunction main(): void { poke($C000, hi(peek($C001) + peek($C002))); }",
        mode,
      );
      expect(reads(code, 0xc001)).toBe(1);
      expect(reads(code, 0xc002)).toBe(1);
      expect(storedImmediate(code, 0xc000)).toBe(0);
    });

    it("keeps the low byte of a byte as the byte itself", async () => {
      const code = await build(
        "module Game;\nfunction main(): void { poke($C000, lo(peek($C001))); }",
        mode,
      );
      expect(reads(code, 0xc001)).toBe(1);
      expect(storedImmediate(code, 0xc000)).toBeUndefined();
    });
  });

  // Each source of a signed byte must reach the extraction still marked signed.
  const SIGNED: readonly (readonly [string, string])[] = [
    ["a cast hardware read", "poke($C000, hi(sbyte(peek($C001))));"],
    ["a local", "let s: sbyte = sbyte(peek($C001)); poke($C000, hi(s));"],
    ["a signed expression", "let s: sbyte = sbyte(peek($C001)); poke($C000, hi(s - 3));"],
  ];

  describe.each(MODES)("for a signed byte in %s", (mode) => {
    it.each(SIGNED)("emits the sign byte of %s", async (_name, body) => {
      const code = await build(`module Game;\nfunction main(): void { ${body} }`, mode);
      expect(reads(code, 0xc001)).toBe(1);
      expect(signBytes(code)).toHaveLength(1);
    });
  });

  it.each(MODES)("passes a signed parameter's sign byte in %s", async (mode) => {
    const code = await build(
      `module Game;
function put(s: sbyte): void { poke($C000, hi(s)); }
function main(): void { put(sbyte(peek($C001))); put(sbyte(peek($C002))); }`,
      mode,
    );
    expect(signBytes(code)).toHaveLength(1);
  });

  // Widening a signed byte to a word builds the same sign byte as its high byte.
  it.each(MODES)("emits the sign byte when a signed byte widens to sword in %s", async (mode) => {
    const code = await build(
      `module Game;
function main(): void { let s: sbyte = sbyte(peek($C001)); let w: sword = sword(s); poke($C000, hi(w)); }`,
      mode,
    );
    expect(reads(code, 0xc001)).toBe(1);
    expect(signBytes(code)).toHaveLength(1);
  });

  it("computes $FF for every negative byte and $00 for every other one", () => {
    for (let value = 0; value < 256; value += 1)
      expect(runImmediates(SIGN_BYTE, value)).toBe(value >= 0x80 ? 0xff : 0);
  });
});

/** The start-up code follows the BASIC `SYS 2061` line of every C64 program. */
const ENTRY = 0x080d;
/** The signed edge values -128, -1, 0 and 127 as the byte read from $C001. */
const SIGNED_INPUTS = [0x80, 0xff, 0x00, 0x7f] as const;
/** What `hi()` returns for a signed byte: its sign-extension byte. */
const signOf = (byte: number) => ((byte & 0xff) >= 0x80 ? 0xff : 0);

/**
 * Each program reads one byte from $C001 and stores a `hi()` result at $C000.
 * `expected` gives that result for the byte read, derived from the language
 * rule alone: a byte widens to the word `hi()` takes by its own source type.
 */
const STORED: readonly (readonly [
  name: string,
  source: string,
  expected: (byte: number) => number,
])[] = [
  ["an unsigned read", "function main(): void { poke($C000, hi(peek($C001))); }", () => 0],
  ["a cast read", "function main(): void { poke($C000, hi(sbyte(peek($C001)))); }", signOf],
  [
    "a signed local",
    "function main(): void { let s: sbyte = sbyte(peek($C001)); poke($C000, hi(s)); }",
    signOf,
  ],
  [
    "a signed expression",
    "function main(): void { let s: sbyte = sbyte(peek($C001)); poke($C000, hi(s - 3)); }",
    (byte) => signOf(byte - 3),
  ],
  [
    "a complemented signed byte",
    "function main(): void { let s: sbyte = sbyte(peek($C001)); poke($C000, hi(~s)); }",
    (byte) => signOf(~byte),
  ],
  [
    "a signed byte after A was overwritten",
    "function main(): void { let s: sbyte = sbyte(peek($C001)); poke($C002, 7); poke($C000, hi(s)); }",
    signOf,
  ],
  [
    "a signed parameter",
    `function put(s: sbyte): void { poke($C000, hi(s)); }
function main(): void { put(1); put(sbyte(peek($C001))); }`,
    signOf,
  ],
  [
    "an element holding a stored negative constant",
    "function main(): void { let p: sbyte[2]; p[0] = -3; poke($C000, hi(p[0])); }",
    () => 0xff,
  ],
  [
    "an element holding a stored negative constant expression",
    "const M: sbyte = -3;\nfunction main(): void { let p: sbyte[2]; p[0] = M; poke($C000, hi(p[0])); }",
    () => 0xff,
  ],
  [
    "an element holding a stored positive constant",
    "function main(): void { let p: sbyte[2]; p[0] = 3; poke($C000, hi(p[0])); }",
    () => 0,
  ],
];

describe.each(MODES)("the stored high byte of a byte in %s", (mode) => {
  it.each(STORED)("stores the widened high byte of %s", async (_name, source, expected) => {
    const prg = await build(`module Game;\n${source}`, mode);
    for (const input of SIGNED_INPUTS) {
      const run = runPrg(prg, ENTRY, { 0xc001: input });
      expect(run.memory[0xc000], `input $${input.toString(16)}`).toBe(expected(input));
      if (source.includes("peek($C001)")) expect(run.reads.get(0xc001)).toBe(1);
    }
  });

  // The call's own effect, a memory write, must happen exactly once.
  it("evaluates a signed call result exactly once", async () => {
    const prg = await build(
      `module Game;
function f(): sbyte { poke($C002, peek($C002) + 1); return sbyte(peek($C001)); }
function main(): void { poke($C000, hi(f())); }`,
      mode,
    );
    for (const input of SIGNED_INPUTS) {
      const run = runPrg(prg, ENTRY, { 0xc001: input, 0xc002: 0x10 });
      expect(run.memory[0xc000], `input $${input.toString(16)}`).toBe(signOf(input));
      expect(run.memory[0xc002]).toBe(0x11);
      expect(run.writes.get(0xc002)).toBe(1);
      expect(run.reads.get(0xc001)).toBe(1);
    }
  });
});
