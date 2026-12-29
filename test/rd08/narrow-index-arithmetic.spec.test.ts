import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import {
  MODES,
  type Program,
  mainEntry,
  read,
  records,
  store,
  trace,
} from "./walking-loop-support.js";

/**
 * A shared index part whose value fits in 8 bits is worked out in 8 bits, and
 * a repeated byte sum is worked out once.
 *
 * Cost: the plain program may not cost more than the same program with the
 * shared part worked out into a byte variable by hand (bytes in `size` and
 * `balanced`, clocks to the last store in `speed`), and not more than the
 * hand-written 6502 given at each case. A fourth table access may add at most
 * one access with a byte index. Two builds are compared on all their bytes,
 * start-up and BASIC stub included, because the compiler may pick a different
 * start-up for each form; the hand-written limits count only the program's
 * own code. Meaning: each program runs from `main`
 * on a plain 6502 model, and its volatile reads and stores must match values
 * from the language rules, in order. An index expression is evaluated in 16
 * bits, so narrowing is only allowed where the value is known to fit. Whether
 * ordinary stores may be reordered is undecided; the order here is not a rule.
 */

const PROFILES = ["c64-pal-prg-kernal-6581", "c64-ntsc-prg-kernal-6581"] as const;
const OPTIMIZED = ["size", "speed", "balanced"] as const;
const TIMEOUT = 120_000;
type Mode = (typeof MODES)[number];
type Optimized = (typeof OPTIMIZED)[number];
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;

const builds = new Map<string, Promise<Artifacts>>();

/** Build once per source, machine, mode and bounds-check setting, for the requested machine. */
function build(source: string, profile: string, mode: Mode, boundsCheck: boolean) {
  const key = [source, profile, mode, boundsCheck].join("\n");
  let pending = builds.get(key);
  if (pending === undefined) {
    pending = withProfileProject(source, profile, async (project) => {
      const built = await buildProject({ project, optimization: mode, boundsCheck });
      if (built.kind !== "success")
        throw new Error(`${profile} ${mode}: ${JSON.stringify(built.diagnostics)}`);
      const artifacts = await readProfileArtifacts(built);
      expect(artifacts.memory.profileId).toBe(profile);
      return artifacts;
    });
    builds.set(key, pending);
  }
  return pending;
}

/** Run every case of a program, require its trace and that `main` never returned; return the latest clock of a last store. */
async function expectRuns(program: Case, profile: string, mode: Mode) {
  const artifacts = await build(program.source, profile, mode, program.boundsCheck ?? false);
  const entry = mainEntry(artifacts);
  let clocks = 0;
  for (const run of program.runs) {
    const traced = trace(artifacts.prg, entry, program.watched ?? WATCHED, run);
    const label = `${program.name}, ${profile}, ${mode}, ${run.label}`;
    expect(traced.events, label).toEqual(run.trace);
    expect(traced.returned, `${label}: returned`).toBe(false);
    clocks = Math.max(clocks, traced.lastStore);
  }
  return { artifacts, clocks };
}

/**
 * Bytes of a build: `program` counts code, helper code, padding and generated
 * data; `launcher` counts the start-up and BASIC stub blocks left out of it.
 */
function byteCounts(memory: Record<string, unknown>) {
  const counts = { program: 0, launcher: 0 };
  for (const block of profileRecords(memory.intervals)) {
    const owner = profileRecord(block.owner);
    const launcher =
      (owner.kind === "platform" && owner.id === "startup") ||
      (owner.kind === "compiler" && owner.id === "basic.stub");
    const counted =
      ["code", "helper", "padding"].includes(String(block.kind)) ||
      (block.kind === "initializedData" && profileRecord(block.origin).kind === "generated");
    if (block.addressSpaceId === "cpu16" && counted)
      counts[launcher ? "launcher" : "program"] += Number(block.size);
  }
  if (!(counts.program > 0)) throw new Error("The build reports no code for the program");
  return counts;
}

/** Require at most `extra` more bytes in `plain`, counting start-up and stub, so a shift between them cannot hide. */
function expectNoMoreBytes(plain: Artifacts, other: Artifacts, extra = 0): void {
  const [mine, theirs] = [byteCounts(plain.memory), byteCounts(other.memory)];
  expect(mine.program + mine.launcher, "all program bytes, start-up included").toBeLessThanOrEqual(
    theirs.program + theirs.launcher + extra,
  );
}

/** The same program with the programmer working `expression` out once into a variable. */
function byHand(source: string, expression: string, declaration: string): string {
  const name = /let (\w+)/u.exec(declaration)?.[1] ?? "shared";
  const line = source.lastIndexOf("\n", source.indexOf(expression)) + 1;
  const rest = source.slice(line).replaceAll(expression, name);
  return `${source.slice(0, line)}  ${declaration} = ${expression};\n${rest}`;
}

/** A program with the declarations, `out` at $C100, and `main` ending in an endless loop. */
function program(declarations: string, body: string): string {
  const main = `function main(): void {\n${body}\n  while (true) {}\n}`;
  return `module Game;\n${declarations}\nplace(at: $C100) let out: byte[16];\n${main}`;
}

/** `"r c010, c219=1"`: a read of $C010, then a store of 1 to $C219 (addresses hex, values decimal). */
function events(text: string): string[] {
  return text.split(/,\s*/u).map((event) => {
    const [address, value] = event.replace(/^r /u, "").split("=");
    const at = Number.parseInt(address!, 16);
    return value === undefined ? read(at) : store(at, Number(value));
  });
}

type Inputs = Record<number, number[]>;
type Memory = readonly (readonly [number, readonly number[]])[];
const run = (label: string, inputs: Inputs, text: string, memory: Memory = []) => ({
  label,
  inputs,
  memory,
  trace: events(text),
});
const WATCHED = [[0xc100, 0xc30f]] as const;

/** A program, the ranges whose stores are traced besides I/O, and its runs. */
interface Case extends Omit<Program, "watched"> {
  readonly watched?: Program["watched"];
  readonly boundsCheck?: boolean;
}

interface CostCase extends Case {
  /** The same program with the shared part worked out into a variable by hand. */
  readonly variant?: string;
  /** An expert's hand-written `main`, as program bytes and clocks to the last store. */
  readonly limits?: Partial<
    Record<Optimized, { readonly bytes?: number; readonly clocks?: number }>
  >;
}

const TABLE = program(
  "place(at: $C200) let pixels: byte[64];",
  `  let cell: byte = peek($C010) & 7;
  pixels[cell * 8 + 1] = 1;
  pixels[cell * 8 + 3] = 3;
  pixels[cell * 8 + 4] = 4;`,
);
const RECORDS = program(
  "struct Cell { hp: byte; gold: byte; }\nplace(at: $C200) let cells: Cell[16];",
  `  let k: byte = peek($C010) & 7;
  cells[k + 1].gold = cells[k + 1].hp + cells[k].gold;`,
);
const REPEATED = program(
  "",
  `  let a: byte = peek($C010);
  let b: byte = peek($C011);
  out[0] = (a + b) & 15;
  out[1] = (a + b) >> 1;`,
);
const COUNT = [...Array(16).keys()];
const CELLS: Memory = [
  [
    0xc200,
    records(
      COUNT.map((n) => n + 10),
      COUNT.map((n) => n + 100),
    ),
  ],
];

const COSTS: readonly CostCase[] = [
  {
    // lda $c010 / and #7 / asl / asl / asl / tax, then lda #n / sta $c201+n,x
    // three times and jmp *: 9 + 15 + 3 = 27 bytes.
    name: "a table with three constant offsets",
    source: TABLE,
    variant: byHand(TABLE, "cell * 8", "let base: byte"),
    limits: { size: { bytes: 27 } },
    runs: [
      run("cell 3", { 0xc010: [0x0b] }, "r c010, c219=1, c21b=3, c21c=4"),
      run("cell 7", { 0xc010: [0xff] }, "r c010, c239=1, c23b=3, c23c=4"),
    ],
  },
  {
    // lda $c010 / and #7 / asl / tax / lda $c202,x / clc / adc $c201,x /
    // sta $c203,x / jmp *: 20 bytes. Clocks to the store: 4 + 2 + 2 + 2 + 4
    // + 2 + 4 + 5 = 25; X is at most 14, so neither indexed read crosses a
    // page. The same code is the smallest and the fastest, so it bounds all three.
    name: "a record array read and written with k + 1",
    source: RECORDS,
    limits: {
      size: { bytes: 20 },
      speed: { clocks: 25 },
      balanced: { bytes: 20, clocks: 25 },
    },
    runs: [
      run("k 2", { 0xc010: [0x0a] }, "r c010, c207=115", CELLS),
      run("k 7", { 0xc010: [0x07] }, "r c010, c211=125", CELLS),
    ],
  },
  {
    // lda $c010 / clc / adc $c011 / tax / and #15 / sta $c100 / txa / lsr /
    // sta $c101 / jmp *: 21 bytes. The byte sum wraps: $90 + $85 is $15.
    name: "a repeated sum in one straight run",
    source: REPEATED,
    variant: byHand(REPEATED, "a + b", "let s: byte"),
    limits: { size: { bytes: 21 } },
    runs: [
      run("wrapping", { 0xc010: [0x90], 0xc011: [0x85] }, "r c010, r c011, c100=5, c101=10"),
      run("small", { 0xc010: [3], 0xc011: [4] }, "r c010, r c011, c100=7, c101=3"),
    ],
  },
];

/** The table with a fourth access; `cell * 8 + 6` is at most 62, so the index fits in a byte. */
const TABLE_CASE = COSTS[0]!;
const FOUR_CASE: Case = {
  name: "the table with a fourth access",
  source: TABLE.replace(
    "  pixels[cell * 8 + 4] = 4;",
    "  pixels[cell * 8 + 4] = 4;\n  pixels[cell * 8 + 6] = 6;",
  ),
  runs: [
    run("cell 3", { 0xc010: [0x0b] }, "r c010, c219=1, c21b=3, c21c=4, c21e=6"),
    run("cell 7", { 0xc010: [0xff] }, "r c010, c239=1, c23b=3, c23c=4, c23e=6"),
  ],
};

/**
 * The most one more access may add with a byte index already in X or Y:
 * `LDA #n` (2 bytes, 2 clocks) and a store, `STA abs,X` (3 bytes, 5 clocks)
 * or `STA (zp),Y` (2 bytes, 6 clocks). A store's time does not depend on a
 * page crossing, so neither do these limits.
 */
const ONE_ACCESS = { bytes: 2 + 3, clocks: 2 + 6 };

const MEANINGS: readonly Case[] = [
  {
    // cell reaches 63, so cell * 8 + 1 reaches ordinal 505, past one byte.
    name: "a scaled index whose product passes 255",
    source: program(
      "place(at: $4000) let big: byte[512];",
      `  let cell: byte = peek($C010) & 63;
  big[cell * 8 + 1] = 1;
  big[cell * 8 + 4] = 4;`,
    ),
    watched: [[0x4000, 0x47ff]],
    runs: [
      run("cell 40", { 0xc010: [40] }, "r c010, 4141=1, 4144=4"),
      run("cell 63", { 0xc010: [0xff] }, "r c010, 41f9=1, 41fc=4"),
    ],
  },
  {
    // 200 + 100 is ordinal 300 in an index, not the wrapped byte 44.
    name: "a sum of two bytes above 255 used as an index",
    source: program(
      "place(at: $4000) let big: byte[512];",
      `  let a: byte = peek($C010);
  let b: byte = peek($C011);
  big[a + b] = 1;
  big[a + b + 2] = 2;`,
    ),
    watched: [[0x4000, 0x47ff]],
    runs: [
      run("300", { 0xc010: [200], 0xc011: [100] }, "r c010, r c011, 412c=1, 412e=2"),
      run("510", { 0xc010: [255], 0xc011: [255] }, "r c010, r c011, 41fe=1, 4200=2"),
    ],
  },
  {
    // Below 32 only inside the condition; after it, v * 8 can reach 2040.
    name: "a range known only inside a condition",
    source: program(
      "place(at: $4000) let big: byte[2048];",
      `  let v: byte = peek($C010);
  if (v < 32) { big[v * 8 + 1] = 1; }
  big[v * 8 + 2] = 2;`,
    ),
    watched: [[0x4000, 0x47ff]],
    runs: [
      run("20", { 0xc010: [20] }, "r c010, 40a1=1, 40a2=2"),
      run("40", { 0xc010: [40] }, "r c010, 4142=2"),
      run("255", { 0xc010: [255] }, "r c010, 47fa=2"),
    ],
  },
];

describe.each(PROFILES)("narrow index arithmetic on %s", (profile) => {
  describe.each(COSTS)("$name", (cost) => {
    it.each(OPTIMIZED)(
      "costs no more than the byte form shared by hand and written by hand in %s",
      async (mode) => {
        const plain = await expectRuns(cost, profile, mode);
        if (cost.variant !== undefined) {
          const shared = await expectRuns({ ...cost, source: cost.variant }, profile, mode);
          if (mode === "speed")
            expect(plain.clocks, "clocks to the last store").toBeLessThanOrEqual(shared.clocks);
          else expectNoMoreBytes(plain.artifacts, shared.artifacts);
        }
        const limit = cost.limits?.[mode];
        if (limit?.bytes !== undefined)
          expect(
            byteCounts(plain.artifacts.memory).program,
            "hand-written bytes",
          ).toBeLessThanOrEqual(limit.bytes);
        if (limit?.clocks !== undefined)
          expect(plain.clocks, "hand-written clocks to the last store").toBeLessThanOrEqual(
            limit.clocks,
          );
      },
      TIMEOUT,
    );
  });

  it.each(OPTIMIZED)(
    "adds no more than one byte-indexed access for a fourth table access in %s",
    async (mode) => {
      const three = await expectRuns(TABLE_CASE, profile, mode);
      const four = await expectRuns(FOUR_CASE, profile, mode);
      expectNoMoreBytes(four.artifacts, three.artifacts, ONE_ACCESS.bytes);
      expect(four.clocks, "clocks to the last store").toBeLessThanOrEqual(
        three.clocks + ONE_ACCESS.clocks,
      );
    },
    TIMEOUT,
  );

  describe.each(MEANINGS)("$name", (meaning) => {
    it.each(MODES)(
      "keeps the meaning in %s",
      async (mode) => {
        await expectRuns(meaning, profile, mode);
      },
      TIMEOUT,
    );
  });
});
