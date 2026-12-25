import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runPrg } from "../../test-support/mos6502-model.js";
import { buildProject } from "../services/services.js";

/**
 * A byte widened to `sword`, or a `sword` masked with `& $FF`, still has a zero
 * high byte, so it can never be negative. As an array index it must cost
 * exactly what the same value typed `word` costs: no sign test, no lost
 * in-bounds proof, the low byte alone.
 */
const MODES = ["none", "size", "speed", "balanced"] as const;
type Mode = (typeof MODES)[number];

/** The start-up code follows the BASIC `SYS 2061` line of every C64 program. */
const ENTRY = 0x080d;

/** The same accesses with the index widened to `word` or to `sword`. */
function source(widen: "word" | "sword"): string {
  return `module Game;
let table: byte[300];
let small: byte[200];
function main(): void {
  let b: byte = peek($C100);
  table[${widen}(b)] = 9;
  poke($C000, table[${widen}(b)]);
  poke($C001, small[${widen}(b)]);
  for (let i: byte = 0; i < 10; i += 1) { table[${widen}(i)] = i; }
  poke($C002, table[${widen}(peek($C101))]);
  small[${widen}(peek($C102))] = 7;
}
`;
}

/** Reads `s` from $C101/$C102 as `word` or `sword`, and a value `v` from $C103. */
const maskedReads = (type: "word" | "sword") =>
  `  let s: ${type} = ${type}(word(peek($C101)) | (word(peek($C102)) << 8));
  let v: byte = peek($C103);`;

/** Writes and reads `table[s & $FF]`, which needs no bounds check. */
function maskedTable(type: "word" | "sword"): string {
  return `module Game;
let table: byte[256];
function main(): void {
${maskedReads(type)}
  table[s & $FF] = v;
  table[byte(s + 1)] = v ^ $FF;
  poke($C000, table[s & $FF]);
  poke($C001, table[byte(s)]);
  poke($C002, table[(s + 1) & $FF]);
}
`;
}

/**
 * Checked accesses through `s & $FF`: a write to 200 elements stops from 200 up,
 * a read of one element stops from 1 up. $C010-$C013 mark how far it got.
 */
function maskedChecked(type: "word" | "sword"): string {
  return `module Game;
let table: byte[256];
let small: byte[200];
let tiny: byte[1];
function main(): void {
${maskedReads(type)}
  table[s & $FF] = v;
  poke($C000, table[s & $FF]);
  tiny[0] = $5A;
  poke($C010, 1);
  small[s & $FF] = v;
  poke($C011, 1);
  poke($C001, small[s & $FF]);
  poke($C012, 1);
  poke($C002, tiny[s & $FF]);
  poke($C013, 1);
}
`;
}

/** Signed indices whose low byte is 255, 0 or 1. */
const MASKED_INPUTS = [-1, -256, -255, 0, 255, 256] as const;

/** Build one program and return its PRG file. */
async function build(text: string, optimization: Mode, boundsCheck = true): Promise<Uint8Array> {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "widened-index-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), text);
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "widened-index",
        sourceRoot: "src",
        entry: "Game",
        target: "c64-pal-prg-kernal-6581",
        assetPaths: [],
        outDir: "out",
        optimization: "none",
        boundsCheck,
      }),
    );
    const built = await buildProject({ project, optimization });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    return new Uint8Array(
      await readFile(join(built.generation.directory, built.generation.primaryArtifact)),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * A failed bounds check ends in SEI and a jump to itself. Turn that jump into
 * RTS so the model run returns where the program stopped and its memory shows
 * how far it got. `main` pushes nothing here, so RTS leaves it like a return.
 */
function returnAtStop(prg: Uint8Array): Uint8Array {
  const load = prg[0]! | (prg[1]! << 8);
  const patched = Uint8Array.from(prg);
  let stops = 0;
  for (let offset = 2; offset + 3 < prg.length; offset += 1) {
    const jump = load + offset - 1;
    const target = prg[offset + 2]! | (prg[offset + 3]! << 8);
    if (prg[offset] === 0x78 && prg[offset + 1] === 0x4c && target === jump) {
      patched[offset + 1] = 0x60;
      stops += 1;
    }
  }
  if (stops !== 1) throw new Error(`Expected one bounds stop, found ${stops}`);
  return patched;
}

/** Run one masked program for `s`, with `v` derived from it, and return its output bytes. */
function runMasked(prg: Uint8Array, s: number): { readonly v: number; readonly out: number[] } {
  const v = (s * 37 + 0x41) & 0xff;
  const run = runPrg(prg, ENTRY, { 0xc101: s & 0xff, 0xc102: (s >> 8) & 0xff, 0xc103: v });
  const at = (address: number) => run.memory[address]!;
  return {
    v,
    out: [at(0xc000), at(0xc001), at(0xc002), ...[0, 1, 2, 3].map((n) => at(0xc010 + n))],
  };
}

describe("a byte widened to sword as an array index", () => {
  it.each(MODES)("builds the same program as one widened to word in %s", async (mode) => {
    const [unsigned, signed] = await Promise.all([
      build(source("word"), mode),
      build(source("sword"), mode),
    ]);
    expect(Buffer.from(signed).equals(Buffer.from(unsigned))).toBe(true);
  });
});

describe("a sword masked with $FF as an array index", () => {
  it.each(MODES)("reads and writes the masked element in %s", async (mode) => {
    const [unsigned, signed] = await Promise.all([
      build(maskedTable("word"), mode, false),
      build(maskedTable("sword"), mode, false),
    ]);
    expect(Buffer.from(signed).equals(Buffer.from(unsigned))).toBe(true);
    for (const s of MASKED_INPUTS) {
      const { v, out } = runMasked(signed, s);
      expect(out.slice(0, 3), `s=${s}`).toEqual([v, v, v ^ 0xff]);
    }
  });

  it.each(MODES)("stops exactly where a bounds check fails in %s", async (mode) => {
    const [unsigned, signed] = await Promise.all([
      build(maskedChecked("word"), mode),
      build(maskedChecked("sword"), mode),
    ]);
    expect(Buffer.from(signed).equals(Buffer.from(unsigned))).toBe(true);
    const prg = returnAtStop(signed);
    for (const s of MASKED_INPUTS) {
      const index = s & 0xff;
      const { v, out } = runMasked(prg, s);
      const writeFits = index < 200;
      const readFits = writeFits && index < 1;
      expect(out, `s=${s}`).toEqual([
        v,
        writeFits ? v : 0,
        readFits ? 0x5a : 0,
        1,
        writeFits ? 1 : 0,
        writeFits ? 1 : 0,
        readFits ? 1 : 0,
      ]);
    }
  });
});
