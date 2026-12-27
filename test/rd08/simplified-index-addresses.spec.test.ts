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
 * Optimized builds finish constant arithmetic at compile time, work out a
 * repeated expression of one straight run of statements once, and fold a
 * constant added to an index into the address.
 *
 * Each program runs from `main` on a plain 6502 model and its volatile reads
 * and stores must match values from the language rules, in order; its cost is
 * then compared with a form that follows from the requirement itself: the same
 * program with the shared part worked out into a variable by hand (bytes in
 * `size` and `balanced`, clocks to the last store in `speed`), the table with
 * its constant offsets left out (no more bytes or clocks), and each program
 * against one more access at the same index expression (at most one pointer
 * access more; the record array's NTSC `speed` case lives in the NTSC
 * endless-main tests). Start-up and BASIC stub bytes are left out of each
 * count and must be equal in the builds compared.
 * Whether ordinary stores may be reordered is undecided; the order here is not
 * a rule.
 */

const PROFILES = ["c64-pal-prg-kernal-6581", "c64-ntsc-prg-kernal-6581"] as const;
const OPTIMIZED = ["size", "speed", "balanced"] as const;
const TIMEOUT = 120_000;
type Mode = (typeof MODES)[number];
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
 * data; `launcher` counts the start-up and BASIC stub blocks left out of it,
 * which must be equal before two programs are compared.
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

/** Require equal start-up and stub bytes, then at most `extra` more program bytes in `plain`. */
function expectNoMoreBytes(plain: Artifacts, other: Artifacts, extra = 0): void {
  const [mine, theirs] = [byteCounts(plain.memory), byteCounts(other.memory)];
  expect(mine.launcher, "start-up and BASIC stub bytes").toBe(theirs.launcher);
  expect(mine.program, "program bytes").toBeLessThanOrEqual(theirs.program + extra);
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
  readonly variant: string;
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
const SCREEN = program(
  "place(at: $4000) let screen: byte[1000];",
  `  let row: byte = peek($C010) & 15;
  screen[word(row) * 40 + 260] = 1;
  screen[word(row) * 40 + 261] = 2;`,
);
const CONSTANTS = program(
  "",
  `  out[2 * 3 + 1] = byte(260 - 6);
  let v: byte = peek($C010);
  if (v > 4 * 8 - 2) { out[0] = 1; } else { out[0] = 2; }`,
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

/** The table, as written, with three accesses. */
const TABLE_CASE = {
  name: "a table with three constant offsets",
  source: TABLE,
  runs: [
    run("cell 3", { 0xc010: [0x0b] }, "r c010, c219=1, c21b=3, c21c=4"),
    run("cell 7", { 0xc010: [0xff] }, "r c010, c239=1, c23b=3, c23c=4"),
  ],
};

/** The table's three stores at the same index of three arrays: the offsets left out. */
const BARE_CASE = {
  name: "the table without constant offsets",
  source: program(
    "place(at: $C200) let p1: byte[64];\nplace(at: $C240) let p3: byte[64];\nplace(at: $C280) let p4: byte[64];",
    `  let cell: byte = peek($C010) & 7;
  p1[cell * 8] = 1;
  p3[cell * 8] = 3;
  p4[cell * 8] = 4;`,
  ),
  runs: [
    run("cell 3", { 0xc010: [0x0b] }, "r c010, c218=1, c258=3, c298=4"),
    run("cell 7", { 0xc010: [0xff] }, "r c010, c238=1, c278=3, c2b8=4"),
  ],
};

const RECORD_CASE = {
  name: "a record array read and written with k + 1",
  source: RECORDS,
  runs: [
    run("k 2", { 0xc010: [0x0a] }, "r c010, c207=115", CELLS),
    run("k 7", { 0xc010: [0x07] }, "r c010, c211=125", CELLS),
  ],
};
const SCREEN_CASE = {
  name: "a word index above 255",
  source: SCREEN,
  watched: [[0x4000, 0x43e7]] as const,
  runs: [
    run("row 11", { 0xc010: [0x1b] }, "r c010, 42bc=1, 42bd=2"),
    run("row 0", { 0xc010: [0x00] }, "r c010, 4104=1, 4105=2"),
  ],
};

/** Each program beside the same program with one more access at the same index expression. */
const FURTHER: readonly { readonly name: string; readonly base: Case; readonly more: Case }[] = [
  {
    name: TABLE_CASE.name,
    base: TABLE_CASE,
    more: {
      ...TABLE_CASE,
      source: TABLE.replace(
        "  pixels[cell * 8 + 4] = 4;",
        "  pixels[cell * 8 + 4] = 4;\n  pixels[cell * 8 + 6] = 6;",
      ),
      runs: [
        run("cell 3", { 0xc010: [0x0b] }, "r c010, c219=1, c21b=3, c21c=4, c21e=6"),
        run("cell 7", { 0xc010: [0xff] }, "r c010, c239=1, c23b=3, c23c=4, c23e=6"),
      ],
    },
  },
  {
    name: RECORD_CASE.name,
    base: RECORD_CASE,
    more: {
      ...RECORD_CASE,
      source: RECORDS.replace(".gold;", ".gold;\n  cells[k + 1].hp = 9;"),
      runs: [
        run("k 2", { 0xc010: [0x0a] }, "r c010, c207=115, c206=9", CELLS),
        run("k 7", { 0xc010: [0x07] }, "r c010, c211=125, c210=9", CELLS),
      ],
    },
  },
  {
    // Offsets 260, 261 and 263 share one pointer to $4100 + row * 40.
    name: SCREEN_CASE.name,
    base: SCREEN_CASE,
    more: {
      ...SCREEN_CASE,
      source: SCREEN.replace(" = 2;", " = 2;\n  screen[word(row) * 40 + 263] = 3;"),
      runs: [
        run("row 11", { 0xc010: [0x1b] }, "r c010, 42bc=1, 42bd=2, 42bf=3"),
        run("row 0", { 0xc010: [0x00] }, "r c010, 4104=1, 4105=2, 4107=3"),
      ],
    },
  },
];

/**
 * The most one more access may add when the shared address is kept as a
 * 16-bit pointer in zero page, as an index sum is evaluated in 16 bits:
 * `LDA #n` (2 bytes, 2 clocks), `LDY #offset` (2 bytes, 2 clocks) and
 * `STA (zp),Y` (2 bytes, 6 clocks). This is about sharing, not narrowing: a
 * second calculation of the shared index would cost far more. A store's time does
 * not depend on a page crossing, so neither do these limits.
 */
const ONE_ACCESS = { bytes: 2 + 2 + 2, clocks: 2 + 2 + 6 };

const COSTS: readonly CostCase[] = [
  {
    // Shared by hand in a word, as an index sum is evaluated: this measures
    // sharing alone, whatever width the shared part is worked out in.
    ...TABLE_CASE,
    variant: byHand(TABLE, "cell * 8", "let base: word").replace(
      "= cell * 8;",
      "= word(cell) * 8;",
    ),
  },
  { ...RECORD_CASE, variant: byHand(RECORDS, "k + 1", "let next: byte") },
  { ...SCREEN_CASE, variant: byHand(SCREEN, "word(row) * 40", "let base: word") },
  {
    name: "constant expressions in an index, a conversion and a condition",
    source: CONSTANTS,
    variant: CONSTANTS.replace("2 * 3 + 1", "7")
      .replace("byte(260 - 6)", "254")
      .replace("4 * 8 - 2", "30"),
    runs: [
      run("31", { 0xc010: [31] }, "c107=254, r c010, c100=1"),
      run("30", { 0xc010: [30] }, "c107=254, r c010, c100=2"),
    ],
  },
];

describe.each(PROFILES)("simplified index addresses on %s", (profile) => {
  describe.each(COSTS)("$name", (cost) => {
    it.each(OPTIMIZED)(
      "costs no more than the form shared by hand in %s",
      async (mode) => {
        const plain = await expectRuns(cost, profile, mode);
        const shared = await expectRuns({ ...cost, source: cost.variant }, profile, mode);
        if (mode === "speed")
          expect(plain.clocks, "clocks to the last store").toBeLessThanOrEqual(shared.clocks);
        else expectNoMoreBytes(plain.artifacts, shared.artifacts);
      },
      TIMEOUT,
    );
  });

  it.each(OPTIMIZED)(
    "costs nothing for the table's constant offsets in %s",
    async (mode) => {
      const plain = await expectRuns(TABLE_CASE, profile, mode);
      const bare = await expectRuns(BARE_CASE, profile, mode);
      expectNoMoreBytes(plain.artifacts, bare.artifacts);
      expect(plain.clocks, "clocks to the last store").toBeLessThanOrEqual(bare.clocks);
    },
    TIMEOUT,
  );

  describe.each(FURTHER)("$name", ({ name, base, more }) => {
    // The record array's `main` is its only function and never returns; on
    // NTSC its `speed` case is measured with the other NTSC endless-main checks.
    const elsewhere = profile.includes("-ntsc-") && name === RECORD_CASE.name;
    it.each(OPTIMIZED.filter((mode) => !(elsewhere && mode === "speed")))(
      "adds no more than the access itself for one more access at the same index in %s",
      async (mode) => {
        const before = await expectRuns(base, profile, mode);
        const after = await expectRuns(more, profile, mode);
        expectNoMoreBytes(after.artifacts, before.artifacts, ONE_ACCESS.bytes);
        expect(after.clocks, "clocks to the last store").toBeLessThanOrEqual(
          before.clocks + ONE_ACCESS.clocks,
        );
      },
      TIMEOUT,
    );
  });
});
