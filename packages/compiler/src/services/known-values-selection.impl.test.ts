import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runPrg } from "../../test-support/mos6502-model.js";
import * as evidence from "./evidence.js";
import { buildProject } from "./services.js";

/** A source result derived independently from its folding or branch semantics. */
interface Sample {
  /** Initial RAM, including any input read through peek. */
  readonly input: Readonly<Record<number, number>>;
  /** Source-visible bytes after the program returns. */
  readonly expected: Readonly<Record<number, number>>;
}

/** The old public winner and the obligations its replacement must retain. */
interface SelectionCase {
  /** Stable test description. */
  readonly name: string;
  /** The unchanged source from the mechanism check. */
  readonly source: string;
  /** Every affected optimization mode for this source. */
  readonly modes: readonly ("size" | "speed" | "balanced")[];
  /** Loaded payload bytes of the old winner with known-values disabled. */
  readonly oldBytes: number;
  /** Its finite minimum/maximum nominal clocks, or null when they were unknown. */
  readonly oldCycles: readonly [number, number] | null;
  /** The retry fixtures deliberately disable optional run-time checks. */
  readonly unchecked?: boolean;
  /** An additional published ceiling retained by the original check. */
  readonly ceiling?: number;
  /** Model cases where the original mechanism check executes the program. */
  readonly samples?: readonly Sample[];
}

const ALL = ["size", "speed", "balanced"] as const;
const TWO = ["size", "speed"] as const;
const CHARSET = "module Game;\nplace(at: $2800) let chars: byte[2048];\n";
const HEAD = `module Game;
struct Rec{x:word;colour:byte;}
let wide:word=500;let tone:byte=3;
struct Cursor{column:byte;row:byte;}
struct Grid{before:byte;cells:byte[200];after:byte;}
place(at:$4000) let grid:Grid;
`;
const RECORD = "let one:Rec={x:wide,colour:tone};wide=one.x+1;tone=one.colour+1;";
const DRAW = `function draw(at:const Cursor,value:byte):void{
grid.cells[word(at.row)*40+word(at.column)]=value;`;

/** Figures are the measured old public winners, not costs of an unselected recipe. */
const CASES: readonly SelectionCase[] = [
  {
    name: "one folded use",
    source: `${CHARSET}function main(): void { poke($C013, c64.vic.vicCharsetSelect(&chars) + 1); }\n`,
    modes: ALL,
    oldBytes: 633,
    oldCycles: [841, 841],
    samples: [{ input: {}, expected: { 0xc013: 0x0b } }],
  },
  {
    name: "two folded uses",
    source: `${CHARSET}function main(): void {
  poke($C013, c64.vic.vicCharsetSelect(&chars) + 1);
  poke($C014, c64.vic.vicCharsetSelect(&chars) + 2);
}
`,
    modes: ALL,
    oldBytes: 647,
    oldCycles: [855, 855],
    samples: [{ input: {}, expected: { 0xc013: 0x0b, 0xc014: 0x0c } }],
  },
  {
    name: "a fold inside a loop",
    source: `${CHARSET}function main(): void {
  let i: byte = 0;
  while (i < peek($C000)) { poke($C013, c64.vic.vicCharsetSelect(&chars) + 1); i = i + 1; }
}
`,
    modes: TWO,
    oldBytes: 663,
    oldCycles: null,
    samples: [
      { input: { 0xc000: 3 }, expected: { 0xc013: 0x0b } },
      { input: { 0xc000: 0 }, expected: { 0xc013: 0 } },
    ],
  },
  {
    name: "a fold under an if",
    source: `${CHARSET}function main(): void {
  if (peek($C000) == 7) { poke($C013, c64.vic.vicCharsetSelect(&chars) + 1); }
}
`,
    modes: TWO,
    oldBytes: 640,
    oldCycles: [836, 849],
    samples: [
      { input: { 0xc000: 7 }, expected: { 0xc013: 0x0b } },
      { input: { 0xc000: 6 }, expected: { 0xc013: 0 } },
    ],
  },
  {
    name: "fixed-address canonical/direct tie",
    source: "module Game;place(at: $3000) function main():void{poke(peekw($C110),42);}",
    modes: ALL,
    oldBytes: 10270,
    oldCycles: [884, 884],
  },
  {
    name: "canonical fall-through winner",
    source: "module Game;function main():void{poke(peekw($C110),42);}",
    modes: ALL,
    oldBytes: 657,
    oldCycles: [878, 878],
  },
  {
    name: "canonical winner beside retried recipes",
    source: `${HEAD}let a:byte=0;let b:byte=0;let sink:byte=0;
function settle():void{sink=b;a=0;}
function derive():void{${RECORD}b=a+1;}
function draw():void{grid.cells[word(a)+word(b)*40]=9;}
function main():void{asm_sei();settle();derive();draw();}`,
    modes: TWO,
    oldBytes: 852,
    oldCycles: [1168, 1168],
    unchecked: true,
  },
  {
    name: "retried recipe winner",
    source: `module Game;struct S{value:word;colour:byte;}
function tick():void{poke($C205,1);poke($C206,2);}
function later():void{let seed:byte=peek($C121);let w:byte=seed+3;poke($C204,peek(peekw($C110)));poke($C20A,w);poke($C20B,w);}
function main():void{tick();let first:S={value:peekw($C300),colour:peek($C302)};
pokew($C200,first.value+1);poke($C202,first.colour+1);later();}`,
    modes: TWO,
    oldBytes: 764,
    oldCycles: [1027, 1028],
    unchecked: true,
  },
  {
    name: "later steps retain the 923-byte ceiling",
    source: `${HEAD}let cursor:Cursor={column:0,row:0};let other:Cursor={column:0,row:0};
${DRAW}${RECORD}}
function main():void{asm_sei();
cursor.column=peek($C100)&7;cursor.row=peek($C101)&3;draw(cursor,1);
other.column=peek($C102)&7;other.row=peek($C103)&3;draw(other,3);}`,
    modes: TWO,
    oldBytes: 920,
    oldCycles: [1540, 1544],
    unchecked: true,
    ceiling: 923,
  },
  {
    name: "unknown-cycle retry must not erase the known bound",
    source: `${HEAD}let cursor:Cursor={column:0,row:0};
${DRAW}}
function setup():void{${RECORD}cursor={column:3,row:2};}
function main():void{asm_sei();setup();draw(cursor,1);}`,
    modes: ["speed"],
    oldBytes: 877,
    oldCycles: [1198, 1200],
    unchecked: true,
  },
  {
    name: "discovery after an unchanged known-Y rebuild",
    source: `module Game;
let seed: byte = 3;
let rows: byte[8];
let out: byte[16];
function row(table: const byte[8], column: word): byte { return table[column & 7]; }
function main(): void {
  for (let i: word = 0; i < 16; i += 1) { out[i] = row(rows, word(seed) + i); }
}
`,
    modes: ["size"],
    oldBytes: 171,
    oldCycles: null,
  },
];

/** Inspect the actual published layout in memory; known-values remains fully enabled. */
async function publish(test: SelectionCase, optimization: SelectionCase["modes"][number]) {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "known-selection-"));
  const prepared = vi.spyOn(evidence, "prepareEvidence");
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), test.source);
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "known-selection",
        sourceRoot: "src",
        entry: "Game",
        target: "c64-pal-prg-kernal-6581",
        outDir: "out",
        optimization,
        ...(test.unchecked ? { boundsCheck: false, divisionZeroCheck: false } : {}),
      }),
    );
    const built = await buildProject({ project });
    expect(built.kind, JSON.stringify(built.diagnostics)).toBe("success");
    if (built.kind !== "success") throw new Error("Expected a published build");
    expect(prepared).toHaveBeenCalledTimes(1);
    const final = prepared.mock.calls[0]![0];
    const prg = await readFile(join(built.generation.directory, built.generation.primaryArtifact));
    const cost = evidence.sizeCostVector(final.layout, final.certificate);
    expect(cost.programBytes).toBe(prg.length - 2);
    return { prg, cost };
  } finally {
    prepared.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
}

describe("known-values selection preserves the old public winners' obligations", () => {
  it.each(CASES.flatMap((test) => test.modes.map((mode) => ({ ...test, mode }))))(
    "should preserve $name in $mode",
    async (test) => {
      const { prg, cost } = await publish(test, test.mode);
      expect(cost.programBytes).toBeLessThanOrEqual(test.oldBytes);
      if (test.ceiling !== undefined) expect(cost.programBytes).toBeLessThanOrEqual(test.ceiling);
      if (test.mode === "speed" && test.oldCycles !== null) {
        expect(cost.pathCycles).toHaveLength(1);
        expect(cost.pathCycles[0]!.pathId).toBe("program.entry-to-return");
        expect(["exact", "range"]).toContain(cost.pathCycles[0]!.cycles.kind);
      }
      for (const sample of test.samples ?? []) {
        const result = runPrg(prg, 0x080d, sample.input);
        for (const [address, value] of Object.entries(sample.expected))
          expect(result.memory[Number(address)]).toBe(value);
      }
    },
    120_000,
  );
});
