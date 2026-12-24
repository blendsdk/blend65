import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

/**
 * Remembering what a register or a variable holds is only right while
 * nothing else can change it. These programs each give the compiler a
 * reason to remember a value and then change, read or write the storage
 * behind it in a way the remembered value does not see: an interrupt, a raw
 * write through an address computed at run time, a borrowed array, a call,
 * a hardware register, a decimal addition and a loop. In every optimization
 * mode the correct result must appear.
 *
 * Each program writes its results to RAM from `$C000` on and finishes with
 * one write of `$E0` to `$C0FF`. The run is watched from the start of
 * `main` until `main` hands control back to start-up: the listed stores and
 * loads stop the emulator and are recorded in order, stores with the value
 * read back and loads with the value the load instruction received, and
 * stores to the guard ranges are counted. The final write must be the last
 * watched store. From the hand-back until the return to BASIC the watches
 * stay in place; start-up may only restore a register it is known to
 * restore, once, to the value it held when `main` started. A passing run is
 * evidence from VICE only, not from real hardware.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["none", "size", "speed", "balanced"] as const;
type Mode = (typeof MODES)[number];

/** The BASIC stub's `SYS 2061` enters generated start-up here. */
const PROGRAM_ENTRY = 0x080d;
/** BASIC's SYS handler continues here, at the first instruction after the program returns. */
const BASIC_SYS_RETURN = 0xe147;
/** KERNAL entries for IRQ and NMI, where an interrupt taken right after an access stops. */
const INTERRUPT_ENTRIES = [0xff48, 0xfe43];
const INTERRUPT_DISABLE = 0x04;
const BREAK = 0x10;
/** Every program ends by writing `$E0` here. */
const FINISHED = 0xc0ff;
const FINISHED_VALUE = 0xe0;

type Range = readonly [start: number, end: number];
type Bytes = readonly (readonly [address: number, bytes: readonly number[]])[];

/** Where the build put the program. */
interface Layout {
  readonly main: number;
  readonly globals: ReadonlyMap<string, number>;
  /** Code of the program and its helpers, as start and end-exclusive address pairs. */
  readonly code: readonly Range[];
  /** Code of platform start-up, as start and end-exclusive address pairs. */
  readonly startUp: readonly Range[];
}

/** What to watch while a program runs from `main` until it returns to BASIC. */
interface Plan {
  /** Memory and registers written when `main` starts, after start-up has finished. */
  readonly writes?: Bytes;
  /** Addresses whose stores stop the run and are recorded with the value read back. */
  readonly stores?: readonly number[];
  /** Addresses whose loads stop the run and are recorded with the value received. */
  readonly loads?: readonly number[];
  /** Memory or registers written right after the given load of an address, counted from one. */
  readonly afterLoad?: {
    readonly address: number;
    readonly occurrence: number;
    readonly writes: Bytes;
  };
  /** Watched registers start-up restores after `main`, once each, to their value at `main`. */
  readonly restores?: readonly number[];
  /** Inclusive store ranges that must stay untouched until the return to BASIC. */
  readonly guards: readonly Range[];
  /** Memory read after the program has returned to BASIC. */
  readonly results: readonly Range[];
}

interface Observation {
  /** Watched accesses while `main` runs, as `store $c000=$11` or `load $d012=$2a`. */
  readonly trace: readonly string[];
  /** Watched stores from `main`'s hand-back until the return to BASIC. */
  readonly afterMain: readonly string[];
  /** Each restored register's value when `main` started. */
  readonly atMain: ReadonlyMap<number, number>;
  /** Start of each guard range that received a store, in order. */
  readonly guardStores: readonly number[];
  readonly results: readonly (readonly number[])[];
}

interface Run {
  readonly layout: Layout;
  readonly observation: Observation;
}

interface Witness {
  readonly name: string;
  readonly source: string;
  readonly plan: (layout: Layout) => Plan;
  readonly checks: readonly { readonly name: string; readonly verify: (run: Run) => void }[];
}

const hex = (value: number, digits: number) => `$${value.toString(16).padStart(digits, "0")}`;
const store = (address: number, value: number) => `store ${hex(address, 4)}=${hex(value, 2)}`;
/** A recorded load; a value the observation could not establish shows as `??`. */
const load = (address: number, value: number | null) =>
  `load ${hex(address, 4)}=${value === null ? "??" : hex(value, 2)}`;

function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`Missing ${what}`);
  return value;
}

/** `count` copies of `value`. */
const repeat = (value: number, count: number) => Array.from({ length: count }, () => value);

/** The bytes read back for result range `index`. */
const result = (run: Run, index: number) =>
  required(run.observation.results[index], `result range ${index}`);

/** The trace while `main` runs, without the final write, which has its own check. */
const trace = (run: Run) =>
  run.observation.trace.filter((entry) => entry !== store(FINISHED, FINISHED_VALUE));

const noGuardStores = {
  name: "should store nothing to the guards",
  verify: (run: Run) =>
    expect(run.observation.guardStores.map((address) => hex(address, 4))).toEqual([]),
};

/** Checks every program gets: one final write, last, and nothing watched after `main`. */
function common(plan: (layout: Layout) => Plan) {
  return [
    {
      name: "should write the final marker once, as its last watched store",
      verify: (run: Run) => {
        const finals = run.observation.trace.filter((entry) => entry.startsWith("store $c0ff"));
        expect(finals).toEqual([store(FINISHED, FINISHED_VALUE)]);
        const stores = run.observation.trace.filter((entry) => entry.startsWith("store "));
        expect(stores.at(-1)).toBe(store(FINISHED, FINISHED_VALUE));
      },
    },
    {
      name: "should store nothing watched after main except start-up's own restoration",
      verify: (run: Run) => {
        const allowed = new Map(
          (plan(run.layout).restores ?? []).map((address) => [
            store(address, required(run.observation.atMain.get(address), "value at main")),
            1,
          ]),
        );
        const unexplained = run.observation.afterMain.filter((entry) => {
          const left = allowed.get(entry) ?? 0;
          if (left > 0) allowed.set(entry, left - 1);
          return left === 0;
        });
        expect(unexplained).toEqual([]);
      },
    },
  ];
}

/** Result bytes start as `$FF`, a value no check expects. */
const CLEAR_RESULTS: Bytes = [[0xc000, repeat(0xff, 16)]];

// The handler changes `shared` once the main program has asked for it by
// writing $C0F1, and then reports the change by writing $C0F0. The main
// program uses `shared` before asking and again after it has seen the
// report, so the second use must show the handler's value. Module variables
// stay shared between the main program and its interrupts; an interrupt can
// change one exactly as a C64 programmer expects.
const INTERRUPT_CHANGES_VARIABLE: Witness = {
  name: "an interrupt changes a variable between two uses",
  source: `module Game;
import {setIRQ, restoreIRQ} from c64.system;

let shared: byte = $11;

interrupt function update(): void {
  if (peek($C0F1) != 0) {
    shared = peek($C010);
    poke($C0F0, 1);
  }
}

function main(): void {
  asm_sei();
  setIRQ(&update);
  asm_cli();
  poke($C000, shared);
  poke($C0F1, 1);
  while (peek($C0F0) == 0) {}
  poke($C001, shared);
  asm_sei();
  restoreIRQ();
  asm_cli();
  poke($C0FF, $E0);
}`,
  plan: (layout) => {
    const shared = required(layout.globals.get("shared"), "address of shared");
    return {
      writes: [...CLEAR_RESULTS, [0xc010, [0x77]], [0xc0f0, [0, 0]]],
      stores: [0xc000, 0xc001, 0xc0f0, 0xc0f1],
      guards: [[0xc002, 0xc0ef]],
      results: [[shared, shared]],
    };
  },
  checks: [
    {
      // The request stays set, so later interrupts may report again, before
      // or after the second use, until the handler is removed.
      name: "should use the old value before the change and the new value after it",
      verify: (run) => {
        const report = store(0xc0f0, 0x01);
        const entries = trace(run);
        const second = entries.indexOf(store(0xc001, 0x77));
        expect(entries.slice(0, 2)).toEqual([store(0xc000, 0x11), store(0xc0f1, 0x01)]);
        expect(second, entries.join(", ")).toBeGreaterThan(2);
        expect(entries.slice(2, second).filter((entry) => entry !== report)).toEqual([]);
        expect(entries.slice(second + 1).filter((entry) => entry !== report)).toEqual([]);
      },
    },
    {
      name: "should leave the handler's value in the variable",
      verify: (run) => expect(result(run, 0)).toEqual([0x77]),
    },
    noGuardStores,
  ],
};

// A raw write through an address computed at run time hits an array element
// the program has just read, and then a placed variable directly after the
// array. The array and the variable read afterwards must show the written
// bytes, and the copy taken before the write must not.
//
// The basis is a combination. A raw write to the program's own storage is
// legal and happens exactly once, in source order; placed storage lives at
// its exact address; and the language lets code mutate storage through a
// derived address. No single clause says that a later ordinary read must
// see such a write.
const RAW_WRITE_INTO_STORAGE: Witness = {
  name: "a raw write through a run-time address hits read storage",
  source: `module Game;
place(at: $3FF0) let lead: byte[16] = [; $DD];
place(at: $4000) let cells: byte[4] = [$10, $20, $30, $40];
place(at: $4004) let level: byte = $50;
place(at: $4005) let tail: byte[16] = [; $DD];

function main(): void {
  let seen: byte = cells[1];
  poke($4000 + peek($C010), $99);
  poke($C000, seen);
  poke($C001, cells[1]);
  poke($C002, level);
  poke($4000 + peek($C011), $AA);
  poke($C003, level);
  poke($C004, cells[3]);
  poke($C0FF, $E0);
}`,
  plan: () => ({
    writes: [...CLEAR_RESULTS, [0xc010, [1, 4]]],
    stores: [0xc000, 0xc001, 0xc002, 0xc003, 0xc004, 0x4001, 0x4004],
    guards: [
      [0x3ff0, 0x4000],
      [0x4002, 0x4003],
      [0x4005, 0x4014],
      [0xc005, 0xc0fe],
    ],
    results: [[0x3ff0, 0x4014]],
  }),
  checks: [
    {
      name: "should see each raw write in the storage it hit, and only after it",
      verify: (run) =>
        expect(trace(run)).toEqual([
          store(0x4001, 0x99),
          store(0xc000, 0x20),
          store(0xc001, 0x99),
          store(0xc002, 0x50),
          store(0x4004, 0xaa),
          store(0xc003, 0xaa),
          store(0xc004, 0x40),
        ]),
    },
    {
      name: "should leave exactly the two written bytes changed",
      verify: (run) =>
        expect(result(run, 0)).toEqual([
          ...repeat(0xdd, 16),
          0x10,
          0x99,
          0x30,
          0x40,
          0xaa,
          ...repeat(0xdd, 16),
        ]),
    },
    noGuardStores,
  ],
};

// An array passed to a function is borrowed, not copied: the parameter and
// the module array are the same bytes. The function writes and reads them
// in turn through both names, so every read must see the write just made
// through the other name. The written values come from memory, so they are
// not known when the program is built.
const BORROWED_ARRAY: Witness = {
  name: "a borrowed array and a direct access in turn",
  source: `module Game;
place(at: $3FF0) let lead: byte[16] = [; $DD];
place(at: $4000) let cells: byte[4] = [1, 2, 3, 4];
place(at: $4004) let tail: byte[16] = [; $DD];

function mix(view: byte[4]): void {
  view[0] = peek($C010);
  poke($C000, cells[0]);
  cells[1] = peek($C011);
  poke($C001, view[1]);
  view[1] = view[1] + 1;
  poke($C002, cells[1]);
  cells[2] = cells[2] + view[1];
  poke($C003, view[2]);
}

function main(): void {
  mix(cells);
  poke($C0FF, $E0);
}`,
  plan: () => ({
    writes: [...CLEAR_RESULTS, [0xc010, [0x09, 0x07]]],
    stores: [0xc000, 0xc001, 0xc002, 0xc003],
    guards: [
      [0x3ff0, 0x3fff],
      [0x4003, 0x4013],
      [0xc004, 0xc0fe],
    ],
    results: [[0x3ff0, 0x4013]],
  }),
  checks: [
    {
      name: "should see each write through one name when reading through the other",
      verify: (run) =>
        expect(trace(run)).toEqual([
          store(0xc000, 0x09),
          store(0xc001, 0x07),
          store(0xc002, 0x08),
          store(0xc003, 0x0b),
        ]),
    },
    {
      name: "should leave the array with every write applied",
      verify: (run) =>
        expect(result(run, 0)).toEqual([
          ...repeat(0xdd, 16),
          0x09,
          0x08,
          0x0b,
          0x04,
          ...repeat(0xdd, 16),
        ]),
    },
    noGuardStores,
  ],
};

// A call changes a module variable between two uses, twice, the second
// time after the main program has changed it itself. With $10 in memory the
// variable runs 3, $13, $14, $24.
const CALL_CHANGES_VARIABLE: Witness = {
  name: "a function changes a module variable between two uses",
  source: `module Game;
let level: byte = 3;

function advance(): void {
  level = level + peek($C010);
}

function main(): void {
  poke($C000, level);
  advance();
  poke($C001, level);
  level = level + 1;
  advance();
  poke($C002, level);
  poke($C0FF, $E0);
}`,
  plan: (layout) => {
    const level = required(layout.globals.get("level"), "address of level");
    return {
      writes: [...CLEAR_RESULTS, [0xc010, [0x10]]],
      stores: [0xc000, 0xc001, 0xc002],
      guards: [[0xc003, 0xc0fe]],
      results: [[level, level]],
    };
  },
  checks: [
    {
      name: "should see the value each call left",
      verify: (run) =>
        expect(trace(run)).toEqual([store(0xc000, 0x03), store(0xc001, 0x13), store(0xc002, 0x24)]),
    },
    {
      name: "should leave the last value in the variable",
      verify: (run) => expect(result(run, 0)).toEqual([0x24]),
    },
    noGuardStores,
  ],
};

/** The value part of a recorded access, as `$2a`. */
const valueOf = (entry: string | undefined) => required(entry, "access").split("=")[1];

// The raster register is read twice in a row and both values are used
// afterwards; then sprite 2's position register, which reads back what was
// written, is read twice the same way. Every `peek` is a separate access, so
// both reads must happen even while the first value is still in a register,
// and each result must be the value its own read received. The test changes
// the position register right after the first read of it, so those two
// reads always receive different values; the raster reads differ whenever a
// new line begins between them.
const REGISTER_READ_TWICE: Witness = {
  name: "a register read twice",
  source: `module Game;
function main(): void {
  let first: byte = peek($D012);
  let second: byte = peek($D012);
  poke($C000, first);
  poke($C001, second);
  let before: byte = peek($D004);
  let after: byte = peek($D004);
  poke($C002, before);
  poke($C003, after);
  poke($C0FF, $E0);
}`,
  plan: () => ({
    writes: [...CLEAR_RESULTS, [0xd004, [0x21]]],
    stores: [0xc000, 0xc001, 0xc002, 0xc003],
    loads: [0xd012, 0xd004],
    afterLoad: { address: 0xd004, occurrence: 1, writes: [[0xd004, [0x9c]]] },
    guards: [[0xc004, 0xc0fe]],
    results: [],
  }),
  checks: [
    {
      name: "should read each register twice, before writing the results",
      verify: (run) =>
        expect(trace(run).map((entry) => entry.replace(/=.*$/u, ""))).toEqual([
          "load $d012",
          "load $d012",
          "store $c000",
          "store $c001",
          "load $d004",
          "load $d004",
          "store $c002",
          "store $c003",
        ]),
    },
    {
      name: "should write each raster value its own read received",
      verify: (run) => {
        const entries = trace(run);
        expect(valueOf(entries[0])).not.toBe("??");
        expect(valueOf(entries[1])).not.toBe("??");
        expect(valueOf(entries[2])).toBe(valueOf(entries[0]));
        expect(valueOf(entries[3])).toBe(valueOf(entries[1]));
      },
    },
    {
      name: "should write each position value its own read received",
      verify: (run) =>
        expect(trace(run).slice(4)).toEqual([
          load(0xd004, 0x21),
          load(0xd004, 0x9c),
          store(0xc002, 0x21),
          store(0xc003, 0x9c),
        ]),
    },
    noGuardStores,
  ],
};

// The same value is written twice to the same register, once as a literal
// and once from a variable. Every `poke` is a separate access, so all four
// writes must happen. Sprite position registers read back what was written.
// The program uses the display, so after `main` start-up puts back the
// display registers it captured; each of these two may then receive one
// store of the value it held when `main` started.
const REGISTER_WRITTEN_TWICE: Witness = {
  name: "the same value written twice to a register",
  source: `module Game;
function main(): void {
  poke($D000, $5A);
  poke($D000, $5A);
  let x: byte = peek($C010);
  poke($D002, x);
  poke($D002, x);
  poke($C0FF, $E0);
}`,
  plan: () => ({
    writes: [...CLEAR_RESULTS, [0xc010, [0x33]]],
    stores: [0xd000, 0xd002],
    restores: [0xd000, 0xd002],
    guards: [[0xc000, 0xc0fe]],
    results: [],
  }),
  checks: [
    {
      name: "should make all four writes",
      verify: (run) =>
        expect(trace(run)).toEqual([
          store(0xd000, 0x5a),
          store(0xd000, 0x5a),
          store(0xd002, 0x33),
          store(0xd002, 0x33),
        ]),
    },
    noGuardStores,
  ],
};

// A packed-decimal sum decides a branch. $99 + $01 and $45 + $55 give $00
// in decimal, although the binary sums $9A are not zero; $12 + $34 gives
// $46; the word sum $9999 + $0001 gives $0000. The decision must follow the
// decimal value, because the processor flags are not part of the result.
// An ordinary addition afterwards must be binary again: $09 + 1 is $0A.
const DECIMAL_ZERO_BRANCH: Witness = {
  name: "a decimal sum whose zero result decides a branch",
  source: `module Game;
function main(): void {
  let total: byte = bcd_add(peek($C010), peek($C011));
  if (total == 0) { poke($C000, 1); } else { poke($C000, 2); }
  poke($C001, total);
  let sum: byte = bcd_add(peek($C012), peek($C013));
  if (sum == 0) { poke($C002, 1); } else { poke($C002, 2); }
  let other: byte = bcd_add(peek($C014), peek($C015));
  if (other == 0) { poke($C003, 1); } else { poke($C003, 2); }
  poke($C004, other);
  let wide: word = bcd_add(peekw($C016), peekw($C018));
  if (wide == 0) { poke($C005, 1); } else { poke($C005, 2); }
  pokew($C006, wide);
  poke($C008, peek($C01A) + 1);
  poke($C0FF, $E0);
}`,
  plan: () => ({
    writes: [
      ...CLEAR_RESULTS,
      [0xc010, [0x99, 0x01, 0x45, 0x55, 0x12, 0x34, 0x99, 0x99, 0x01, 0x00, 0x09]],
    ],
    stores: [0xc000, 0xc001, 0xc002, 0xc003, 0xc004, 0xc005, 0xc006, 0xc007, 0xc008],
    guards: [[0xc009, 0xc0fe]],
    results: [],
  }),
  checks: [
    {
      name: "should take the branch the decimal value decides and keep the sums",
      verify: (run) =>
        expect(trace(run)).toEqual([
          store(0xc000, 0x01),
          store(0xc001, 0x00),
          store(0xc002, 0x01),
          store(0xc003, 0x02),
          store(0xc004, 0x46),
          store(0xc005, 0x01),
          store(0xc006, 0x00),
          store(0xc007, 0x00),
          store(0xc008, 0x0a),
        ]),
    },
    noGuardStores,
  ],
};

// A variable known before a loop is changed inside it, so the known value
// holds only on the first trip: 3, then 8, then 13, and 18 after the loop.
const LOOP_CHANGES_VARIABLE: Witness = {
  name: "a loop changes a variable known before it",
  source: `module Game;
function main(): void {
  let step: byte = 3;
  poke($C000, step);
  for (let i: byte = 0; i < 3; i += 1) {
    poke($C001 + i, step);
    step = step + 5;
  }
  poke($C004, step);
  poke($C0FF, $E0);
}`,
  plan: () => ({
    writes: CLEAR_RESULTS,
    stores: [0xc000, 0xc001, 0xc002, 0xc003, 0xc004],
    guards: [[0xc005, 0xc0fe]],
    results: [],
  }),
  checks: [
    {
      name: "should use the changed value on every later trip and after the loop",
      verify: (run) =>
        expect(trace(run)).toEqual([
          store(0xc000, 0x03),
          store(0xc001, 0x03),
          store(0xc002, 0x08),
          store(0xc003, 0x0d),
          store(0xc004, 0x12),
        ]),
    },
    noGuardStores,
  ],
};

const WITNESSES = [
  INTERRUPT_CHANGES_VARIABLE,
  RAW_WRITE_INTO_STORAGE,
  BORROWED_ARRAY,
  CALL_CHANGES_VARIABLE,
  REGISTER_READ_TWICE,
  REGISTER_WRITTEN_TWICE,
  DECIMAL_ZERO_BRANCH,
  LOOP_CHANGES_VARIABLE,
] as const;

/** Read `main`'s entry, the unplaced globals and the code blocks from the public build output. */
function readLayout(
  artifacts: Awaited<ReturnType<typeof readProfileArtifacts>>,
  source: string,
): Layout {
  const { debug, memory } = artifacts;
  const sources = profileRecords(debug.sources);
  const spaces = profileRecords(debug.addressSpaces);
  const locations = profileRecords(debug.locations);
  let main: number | undefined;
  const globals = new Map<string, number>();
  for (const symbol of profileRecords(debug.symbols)) {
    if (!Array.isArray(symbol.locationIndexes) || symbol.locationIndexes.length !== 1) continue;
    const location = required(locations[symbol.locationIndexes[0] as number], "symbol location");
    const availability = profileRecord(location.availability);
    if (symbol.kind === "function" && symbol.qualifiedName === "src/game.blend::Game.main") {
      const bytes = availability.bytesHex;
      if (
        availability.kind !== "constant" ||
        typeof bytes !== "string" ||
        !/^[0-9a-f]{4}$/u.test(bytes)
      )
        throw new TypeError("main has no constant entry address");
      main = Number.parseInt(bytes.slice(0, 2), 16) | (Number.parseInt(bytes.slice(2), 16) << 8);
    }
    if (symbol.kind !== "global" || availability.kind !== "available") continue;
    const span = profileRecord(profileRecord(symbol.origin).span);
    if (sources[span.sourceIndex as number]?.path !== "src/game.blend") continue;
    const text = source.slice(span.startByte as number, span.endByte as number);
    const name = /^let\s+([A-Za-z_]\w*)/u.exec(text)?.[1];
    const piece = profileRecords(availability.pieces).find((entry) => entry.kind === "memory");
    if (name === undefined || piece === undefined) continue;
    const machine = profileRecord(piece.machine);
    if (spaces[machine.addressSpaceIndex as number]?.id === "cpu16")
      globals.set(name, machine.start as number);
  }
  const codeOf = (owned: (owner: Record<string, unknown>) => boolean): Range[] =>
    profileRecords(memory.intervals)
      .filter(
        (interval) =>
          interval.addressSpaceId === "cpu16" &&
          interval.kind === "code" &&
          owned(profileRecord(interval.owner)),
      )
      .map((interval) => [interval.start as number, interval.end as number] as const);
  const startUpOwner = (owner: Record<string, unknown>) =>
    owner.kind === "platform" && owner.id === "startup";
  const stubOwner = (owner: Record<string, unknown>) =>
    owner.kind === "compiler" && owner.id === "basic.stub";
  const code = codeOf((owner) => !startUpOwner(owner) && !stubOwner(owner));
  const startUp = codeOf(startUpOwner);
  if (code.length === 0) throw new Error("The build reports no code for the program");
  if (startUp.length === 0) throw new Error("The build reports no start-up code");
  return { main: required(main, "entry of main"), globals, code, startUp };
}

/** True when the address lies in one of the code blocks. */
const inCode = (blocks: readonly Range[], address: number) =>
  blocks.some(([start, end]) => address >= start && address < end);

/**
 * Resume and wait for the next stop, which must bring the expected
 * checkpoint hits; return its address and every hit taken.
 */
async function resumeToHit(
  monitor: ViceMonitor,
  expected: (hits: readonly number[]) => boolean,
): Promise<{ readonly stop: number; readonly hits: readonly number[] }> {
  const stopped = monitor.waitForStop(30_000);
  await monitor.resume();
  const stop = await stopped;
  const hits = monitor.takeCheckpointHits();
  if (!expected(hits))
    throw new Error(
      `Stopped at ${hex(stop, 4)} without the expected checkpoint: ${hits.join(", ")}`,
    );
  return { stop, hits };
}

/** Stop before a named instruction; arm the listener before allowing execution. */
async function stopAt(monitor: ViceMonitor, address: number): Promise<void> {
  const checkpoint = await monitor.setExecuteCheckpoint(address);
  try {
    await resumeToHit(monitor, (hits) => hits.includes(checkpoint));
  } finally {
    await monitor.deleteCheckpoint(checkpoint);
  }
}

const isIo = (address: number) => address >= 0xd000 && address <= 0xdfff;

/** Read one byte back; I/O through the side-effect-free device view. */
async function byteAt(monitor: ViceMonitor, address: number): Promise<number> {
  const bytes = isIo(address)
    ? await monitor.readIo(address, address)
    : await monitor.readMemory(address, address);
  return required(bytes[0], `byte at ${hex(address, 4)}`);
}

/** Write memory, or a device register through the device view. */
async function write(monitor: ViceMonitor, bytes: Bytes): Promise<void> {
  for (const [address, values] of bytes)
    if (isIo(address)) await monitor.writeIo(address, Uint8Array.from(values));
    else await monitor.writeMemory(address, Uint8Array.from(values));
}

/** The register each absolute load instruction fills. */
const ABSOLUTE_LOADS = new Map<number, "a" | "x" | "y">([
  [0xad, "a"],
  [0xae, "x"],
  [0xac, "y"],
]);

/**
 * The value a load just received, read from the register its instruction
 * filled. The emulator stops once the instruction has finished, so in the
 * program's code the instruction ends at the stop address. An interrupt
 * taken right after the load stops at the KERNAL's entry instead, with
 * interrupts masked and the address after the load on the stack, pushed
 * with the break bit clear; entering an interrupt changes no data register.
 * Any other stop, or an instruction that is not an absolute load of the
 * address, gives no value, which fails every check that needs one.
 */
async function loadedValue(
  monitor: ViceMonitor,
  stop: number,
  target: number,
  code: readonly Range[],
): Promise<number | null> {
  const cpu = await monitor.readCpuRegisters();
  let after = stop;
  if (!inCode(code, stop - 1)) {
    if (!INTERRUPT_ENTRIES.includes(stop) || (cpu.p & INTERRUPT_DISABLE) === 0) return null;
    const status = await byteAt(monitor, 0x100 | ((cpu.sp + 1) & 0xff));
    const low = await byteAt(monitor, 0x100 | ((cpu.sp + 2) & 0xff));
    const high = await byteAt(monitor, 0x100 | ((cpu.sp + 3) & 0xff));
    if ((status & BREAK) !== 0) return null;
    after = low | (high << 8);
    if (!inCode(code, after - 1)) return null;
  }
  const [opcode, operandLow, operandHigh] = await monitor.readMemory(after - 3, after - 1);
  const register = ABSOLUTE_LOADS.get(required(opcode, "opcode"));
  const operand = required(operandLow, "operand") | (required(operandHigh, "operand") << 8);
  return register === undefined || operand !== target ? null : cpu[register];
}

/**
 * Run a program from `main` until it returns to BASIC and record what the
 * plan asks for. Start-up may call `main` or jump to it, and `main` may
 * return or jump on into start-up's restore, so no single address marks the
 * hand-back. Every byte of start-up code gets an execute checkpoint while
 * `main` runs; `main` has handed back at the first start-up instruction that
 * runs with the stack no deeper than when `main` started. If no start-up
 * code runs first, `main` returned straight to BASIC.
 */
async function observe(monitor: ViceMonitor, layout: Layout, plan: Plan): Promise<Observation> {
  await stopAt(monitor, PROGRAM_ENTRY);
  await stopAt(monitor, layout.main);
  const { sp: stack } = await monitor.readCpuRegisters();
  const atMain = new Map<number, number>();
  for (const address of plan.restores ?? []) atMain.set(address, await byteAt(monitor, address));
  await write(monitor, plan.writes ?? []);

  const guards = new Map<number, number>();
  for (const [start, end] of plan.guards)
    guards.set(await monitor.setAccessTracepointRange(start, end, "store"), start);
  const stores = new Map<number, number>();
  for (const address of [...(plan.stores ?? []), FINISHED])
    stores.set(await monitor.setStoreCheckpoint(address), address);
  const loads = new Map<number, number>();
  for (const address of plan.loads ?? [])
    loads.set(await monitor.setLoadCheckpoint(address), address);
  const handBack = new Set<number>();
  for (const [start, end] of layout.startUp)
    for (let address = start; address < end; address += 1)
      handBack.add(await monitor.setExecuteCheckpoint(address));
  const basicReturn = await monitor.setExecuteCheckpoint(BASIC_SYS_RETURN);
  monitor.takeCheckpointHits();

  const trace: string[] = [];
  const afterMain: string[] = [];
  const guardStores: number[] = [];
  const loadCounts = new Map<number, number>();
  let inMain = true;
  let returned = false;
  // Load and hand-back checkpoints are removed at the hand-back, and no
  // checkpoint is added afterwards, so no number is reused for another one.
  const endMain = async () => {
    inMain = false;
    for (const id of [...handBack, ...loads.keys()]) await monitor.deleteCheckpoint(id);
    handBack.clear();
    loads.clear();
  };
  while (!returned) {
    const { stop, hits } = await resumeToHit(monitor, (taken) =>
      taken.some(
        (hit) => stores.has(hit) || loads.has(hit) || handBack.has(hit) || hit === basicReturn,
      ),
    );
    for (const hit of hits) {
      const guard = guards.get(hit);
      if (guard !== undefined) guardStores.push(guard);
      const stored = stores.get(hit);
      if (stored !== undefined)
        (inMain ? trace : afterMain).push(store(stored, await byteAt(monitor, stored)));
      const loaded = loads.get(hit);
      if (loaded !== undefined) {
        trace.push(load(loaded, await loadedValue(monitor, stop, loaded, layout.code)));
        const count = (loadCounts.get(loaded) ?? 0) + 1;
        loadCounts.set(loaded, count);
        if (plan.afterLoad?.address === loaded && plan.afterLoad.occurrence === count)
          await write(monitor, plan.afterLoad.writes);
      }
      if (handBack.has(hit) && (await monitor.readCpuRegisters()).sp >= stack) await endMain();
      if (hit === basicReturn) {
        if (inMain) await endMain();
        returned = true;
      }
    }
  }

  const results: number[][] = [];
  for (const [start, end] of plan.results)
    results.push([...(await monitor.readMemory(start, end))]);
  return { trace, afterMain, atMain, guardStores, results };
}

/** Build one witness in one mode, run it once in the emulator and keep what it showed. */
async function launch(witness: Witness, mode: Mode): Promise<Run> {
  return withProfileProject(witness.source, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization: mode });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const layout = readLayout(await readProfileArtifacts(built), witness.source);
    const runtime = await startVice(
      join(built.generation.directory, built.generation.primaryArtifact),
      100_000_000,
      PROFILE,
      false,
      false,
    );
    if ("kind" in runtime) throw new Error(`VICE observation is Unknown: ${runtime.reason}`);
    try {
      return {
        layout,
        observation: await observe(runtime.monitor, layout, witness.plan(layout)),
      };
    } finally {
      await stopVice(runtime);
    }
  });
}

describe.sequential("known register values in VICE", () => {
  for (const witness of WITNESSES)
    describe.each(MODES)(`${witness.name} in %s`, (mode) => {
      let run: Run | undefined;
      beforeAll(async () => {
        run = await launch(witness, mode);
      }, 240_000);

      for (const { name, verify } of [...common(witness.plan), ...witness.checks])
        it(name, () => verify(required(run, "the run")));
    });
});
