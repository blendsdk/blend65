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
 * A loop that writes one literal value to every element of an array, a
 * literal number of times, must leave exactly the same memory in every
 * optimization mode: every element written with the value, nothing written
 * before, after or between the arrays, and every other value the program
 * still needs intact.
 *
 * Five programs check it in the emulator, in all four modes:
 * - two fills with the same value directly after each other;
 * - fills of zero, one, two, 255, 256 and 257 elements;
 * - 300 elements filled with $D4;
 * - a fill inside a counted outer loop, while an interrupt counts;
 * - a fill inside a function called from two places.
 *
 * The programs are ordinary code: the functions that fill contain no raw
 * memory access. Inputs and results live in placed variables that the test
 * writes and reads through the monitor. Every array starts with a value the
 * fill never writes and has a guard on both sides that nothing in the
 * program writes, so a missed element or one written too many shows. The
 * largest array has no initializer; the test writes its starting value
 * when `main` starts. Stores
 * to the guards are counted from the start of `main`, after start-up has
 * evaluated the initializers; any such store fails. A passing run is
 * evidence from VICE only, not from real hardware.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["none", "size", "speed", "balanced"] as const;
type Mode = (typeof MODES)[number];

/** The BASIC stub's `SYS 2061` enters generated start-up here. */
const PROGRAM_ENTRY = 0x080d;
/** BASIC's SYS handler continues here, at the first instruction after the program returns. */
const BASIC_SYS_RETURN = 0xe147;

type Range = readonly [start: number, end: number];

/** Where the build put `main` and the program's unplaced globals. */
interface Layout {
  readonly main: number;
  readonly globals: ReadonlyMap<string, number>;
}

/** What to watch while a program runs from `main` until it returns. */
interface Plan {
  /** Memory written when `main` starts, after start-up has finished. */
  readonly writes?: readonly (readonly [address: number, bytes: readonly number[]])[];
  /** Inclusive store ranges that must stay untouched once `main` starts. */
  readonly guards: readonly Range[];
  /** RAM addresses the program writes for the test; each write stops the run. */
  readonly markers?: readonly number[];
  /** Memory read at every marker write. */
  readonly snapshot?: Range;
  /** A RAM address whose stores are counted without stopping the run. */
  readonly counted?: number;
  /** Memory read after the program has returned to BASIC. */
  readonly results: readonly Range[];
}

/** One marker write and what memory held at that moment. */
interface Mark {
  readonly address: number;
  readonly value: number;
  readonly snapshot?: readonly number[];
  /** Stores to the counted address made before this marker write. */
  readonly countedStores: number;
}

interface Observation {
  /** Start of each guard range that received a store, in order. */
  readonly guardStores: readonly number[];
  readonly marks: readonly Mark[];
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

function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`Missing ${what}`);
  return value;
}

/** `count` copies of `value`. */
const repeat = (value: number, count: number) => Array.from({ length: count }, () => value);

/** The bytes read back for result range `index`. */
const result = (run: Run, index: number) =>
  required(run.observation.results[index], `result range ${index}`);

const noGuardStores = {
  name: "should store nothing outside the filled elements once main starts",
  verify: (run: Run) =>
    expect(run.observation.guardStores.map((address) => hex(address, 4))).toEqual([]),
};

const LEAD = 0x3ff0;
/** Guard arrays hold $DD; arrays to be filled start with $EE. */
const GUARD = 0xdd;
const START = 0xee;

const FRONT = 0x4000;
const GAP = FRONT + 256;
const BACK = GAP + 16;
const TAIL = BACK + 300;

// Two fills with the same value directly after each other: 256 bytes and
// then 300 bytes of $20, with guard arrays before, between and after them.
// A value computed from an input before the fills must still be right
// after them: with $40 in `seed`, `kept` ends as $43.
const TWO_FILLS: Witness = {
  name: "two fills with the same value after each other",
  source: `module Game;
place(at: $3FF0) let lead: byte[16] = [; $DD];
place(at: $4000) let front: byte[256] = [; $EE];
place(at: $4100) let gap: byte[16] = [; $DD];
place(at: $4110) let back: byte[300] = [; $EE];
place(at: $423C) let tail: byte[16] = [; $DD];
place(at: $C010) let seed: byte;
place(at: $C000) let kept: byte;

function main(): void {
  let keep: byte = seed + 3;
  for (let i: word = 0; i < 256; i += 1) {
    front[i] = $20;
  }
  for (let j: word = 0; j < 300; j += 1) {
    back[j] = $20;
  }
  kept = keep;
}`,
  plan: () => ({
    writes: [
      [0xc000, [0xff]],
      [0xc010, [0x40]],
    ],
    guards: [
      [LEAD, FRONT - 1],
      [GAP, GAP + 15],
      [TAIL, TAIL + 15],
    ],
    results: [
      [LEAD, TAIL + 15],
      [0xc000, 0xc000],
    ],
  }),
  checks: [
    {
      name: "should hold $20 in both arrays and leave the guards unchanged",
      verify: (run) =>
        expect(result(run, 0)).toEqual([
          ...repeat(GUARD, 16),
          ...repeat(0x20, 256),
          ...repeat(GUARD, 16),
          ...repeat(0x20, 300),
          ...repeat(GUARD, 16),
        ]),
    },
    {
      name: "should keep the value computed before the fills",
      verify: (run) => expect(result(run, 1)).toEqual([0x43]),
    },
    noGuardStores,
  ],
};

const EMPTY = 0x4000;
const ONE = EMPTY + 4;
const TWO = ONE + 3;
const FILL255 = TWO + 4;
const FILL256 = FILL255 + 258;
const FILL257 = FILL256 + 258;
const FINISH = FILL257 + 258;

// Fills of zero, one, two, 255, 256 and 257 elements, each with a literal
// bound, its own array and its own value. Around 256 a byte-sized counter
// wraps, so the two largest fills count in a word. The zero fill's
// condition is false from the start. The arrays sit back to back between
// two guard arrays, each with at least one element more than its fill, so
// every guarded byte belongs to the program.
const EDGE_COUNTS: Witness = {
  name: "fills of zero, one, two, 255, 256 and 257 elements",
  source: `module Game;
place(at: $3FF0) let lead: byte[16] = [; $DD];
place(at: $4000) let empty: byte[4] = [; $EE];
place(at: $4004) let one: byte[3] = [; $EE];
place(at: $4007) let two: byte[4] = [; $EE];
place(at: $400B) let fill255: byte[258] = [; $EE];
place(at: $410D) let fill256: byte[258] = [; $EE];
place(at: $420F) let fill257: byte[258] = [; $EE];
place(at: $4311) let finish: byte[16] = [; $DD];

function main(): void {
  for (let i: byte = 0; i < 0; i += 1) {
    empty[i] = $30;
  }
  for (let i: byte = 0; i < 1; i += 1) {
    one[i] = $31;
  }
  for (let i: byte = 0; i < 2; i += 1) {
    two[i] = $32;
  }
  for (let i: byte = 0; i < 255; i += 1) {
    fill255[i] = $33;
  }
  for (let i: word = 0; i < 256; i += 1) {
    fill256[i] = $34;
  }
  for (let i: word = 0; i < 257; i += 1) {
    fill257[i] = $35;
  }
}`,
  plan: () => ({
    // Every byte from the lead guard to the final guard except the elements a fill writes.
    guards: [
      [LEAD, ONE - 1],
      [ONE + 1, TWO - 1],
      [TWO + 2, FILL255 - 1],
      [FILL255 + 255, FILL256 - 1],
      [FILL256 + 256, FILL257 - 1],
      [FILL257 + 257, FINISH + 15],
    ],
    results: [[LEAD, FINISH + 15]],
  }),
  checks: [
    {
      name: "should write exactly the counted elements of each array",
      verify: (run) =>
        expect(result(run, 0)).toEqual([
          ...repeat(GUARD, 16),
          ...repeat(START, 4),
          0x31,
          ...repeat(START, 2),
          0x32,
          0x32,
          ...repeat(START, 2),
          ...repeat(0x33, 255),
          ...repeat(START, 3),
          ...repeat(0x34, 256),
          ...repeat(START, 2),
          ...repeat(0x35, 257),
          START,
          ...repeat(GUARD, 16),
        ]),
    },
    noGuardStores,
  ],
};

const CELLS = 0x4000;
const CELLS_AFTER = CELLS + 300;

// 300 elements filled with $D4. The value is 212, which is 256 - 44, so a
// counter running up from it reaches zero after 44 steps; the result must
// not depend on how the loop counts.
const VALUE_D4: Witness = {
  name: "300 elements filled with $D4",
  source: `module Game;
place(at: $3FF0) let lead: byte[16] = [; $DD];
place(at: $4000) let cells: byte[300] = [; $EE];
place(at: $412C) let tail: byte[16] = [; $DD];

function main(): void {
  for (let i: word = 0; i < 300; i += 1) {
    cells[i] = $D4;
  }
}`,
  plan: () => ({
    guards: [
      [LEAD, CELLS - 1],
      [CELLS_AFTER, CELLS_AFTER + 15],
    ],
    results: [[LEAD, CELLS_AFTER + 15]],
  }),
  checks: [
    {
      name: "should hold $D4 in all 300 elements and leave the guards unchanged",
      verify: (run) =>
        expect(result(run, 0)).toEqual([
          ...repeat(GUARD, 16),
          ...repeat(0xd4, 300),
          ...repeat(GUARD, 16),
        ]),
    },
    noGuardStores,
  ],
};

const BIG = 0x4000;
const BIG_COUNT = 5000;
const BIG_AFTER = BIG + BIG_COUNT;
const ROUNDS = 3;
const MIDDLE = 2500;
const LAST = BIG_COUNT - 1;
const FILLED = 0x5e;

/** The array as it must be at a record: two records per round, before and after the fill. */
function expectedCells(step: number): number[] {
  if (step % 2 === 1) return repeat(FILLED, BIG_COUNT);
  const round = step / 2;
  const cells = repeat(round === 0 ? START : FILLED, BIG_COUNT);
  cells[MIDDLE] = round + 1;
  cells[LAST] = round + 7;
  return cells;
}

// A fill of 5,000 elements inside an outer loop of three rounds, while the
// system interrupt runs a handler that only counts in its own variable.
// Before each fill the program changes one element in the middle and the
// last one, then records the step through a helper; after the fill it
// records again, and the whole array must be filled once more. At the end
// `main` copies the counter into a placed result, so the handler's stores
// are part of what the program computes and cannot be left out.
//
// Only the first fill is work that no correct program can skip: later
// rounds change just two elements, so a program may restore only those.
// The array has no initializer and the test writes $EE into it when `main`
// starts, so its contents are not known when the program is built and the
// first fill must store each of the 5,000 elements at least once. The
// array lies outside zero page, so the cheapest store that reaches it is a
// written-out `STA` to an absolute address, four cycles, and that fill alone keeps `main` busy for at least 20,000 cycles
// between the first and the second record. The slowest system timer among
// the four profiles that keep the KERNAL is NTSC's: it reloads 17,045 and
// so fires every 17,046 cycles. Entering the handler adds at most 7 cycles
// to finish the current instruction, 7 for the interrupt sequence and 29
// for the KERNAL's entry code up to its jump through the vector. Counting
// all 43 as if the fill had to cover them is generous, because `main` is
// paused while they run; the total is 17,089 cycles, still well below
// 20,000. So the handler must have stored to its counter between the first
// and the last record in every profile, however fast the program is.
const FILL_IN_OUTER_LOOP: Witness = {
  name: "a fill inside a counted outer loop while an interrupt counts",
  source: `module Game;
import {setIRQ, restoreIRQ} from c64.system;

place(at: $3FF0) let below: byte[16] = [; $DD];
place(at: $4000) let cells: byte[5000];
place(at: $5388) let above: byte[16] = [; $DD];
place(at: $C001) let seen: byte;
let ticks: byte = 0;

interrupt function tick(): void {
  ticks = ticks + 1;
}

function record(step: byte): void {
  poke($C000, step);
}

function main(): void {
  asm_sei();
  setIRQ(&tick);
  asm_cli();
  for (let round: byte = 0; round < 3; round += 1) {
    cells[2500] = round + 1;
    cells[4999] = round + 7;
    record(round * 2);
    for (let i: word = 0; i < 5000; i += 1) {
      cells[i] = $5E;
    }
    record(round * 2 + 1);
  }
  asm_sei();
  restoreIRQ();
  asm_cli();
  seen = ticks;
}`,
  plan: (layout) => ({
    writes: [[BIG, repeat(START, BIG_COUNT)]],
    guards: [
      [LEAD, BIG - 1],
      [BIG_AFTER, BIG_AFTER + 15],
    ],
    markers: [0xc000],
    snapshot: [BIG, BIG_AFTER - 1],
    counted: required(layout.globals.get("ticks"), "address of ticks"),
    results: [[LEAD, BIG_AFTER + 15]],
  }),
  checks: [
    {
      name: "should record every step in order",
      verify: (run) =>
        expect(run.observation.marks.map((mark) => mark.value)).toEqual(
          Array.from({ length: ROUNDS * 2 }, (_, step) => step),
        ),
    },
    {
      name: "should show both changes before each fill and the whole array filled after it",
      verify: (run) => {
        const marks = run.observation.marks;
        expect(marks).toHaveLength(ROUNDS * 2);
        marks.forEach((mark, step) =>
          expect(required(mark.snapshot, `array at step ${step}`)).toEqual(expectedCells(step)),
        );
      },
    },
    {
      name: "should end with the array filled and the guards unchanged",
      verify: (run) =>
        expect(result(run, 0)).toEqual([
          ...repeat(GUARD, 16),
          ...repeat(FILLED, BIG_COUNT),
          ...repeat(GUARD, 16),
        ]),
    },
    {
      name: "should let the interrupt store to its counter while the fills run",
      verify: (run) => {
        const marks = run.observation.marks;
        const first = required(marks[0], "first record");
        const last = required(marks[ROUNDS * 2 - 1], "last record");
        expect(last.countedStores - first.countedStores).toBeGreaterThanOrEqual(1);
      },
    },
    noGuardStores,
  ],
};

const TOP = 0x4000;
const ROW_GAP = TOP + 40;
const BOTTOM = ROW_GAP + 16;
const ROW_TAIL = BOTTOM + 40;

// A function fills the borrowed row it is given with $A0 and then returns
// a calculation from its other argument, `line * 3 + 1`. It is called from
// two places with two different rows. With $10 in `seed` the two results
// are $31 and $40.
const FILL_IN_FUNCTION: Witness = {
  name: "a fill inside a function called from two places",
  source: `module Game;
place(at: $3FF0) let lead: byte[16] = [; $DD];
place(at: $4000) let top: byte[40] = [; $EE];
place(at: $4028) let gap: byte[16] = [; $DD];
place(at: $4038) let bottom: byte[40] = [; $EE];
place(at: $4060) let tail: byte[16] = [; $DD];
place(at: $C010) let seed: byte;
place(at: $C000) let results: byte[2];

function clear(row: byte[40], line: byte): byte {
  for (let i: byte = 0; i < 40; i += 1) {
    row[i] = $A0;
  }
  return line * 3 + 1;
}

function main(): void {
  results[0] = clear(top, seed);
  results[1] = clear(bottom, seed + 5);
}`,
  plan: () => ({
    writes: [
      [0xc000, [0xff, 0xff]],
      [0xc010, [0x10]],
    ],
    guards: [
      [LEAD, TOP - 1],
      [ROW_GAP, ROW_GAP + 15],
      [ROW_TAIL, ROW_TAIL + 15],
    ],
    results: [
      [LEAD, ROW_TAIL + 15],
      [0xc000, 0xc001],
    ],
  }),
  checks: [
    {
      name: "should fill both rows and leave the guards unchanged",
      verify: (run) =>
        expect(result(run, 0)).toEqual([
          ...repeat(GUARD, 16),
          ...repeat(0xa0, 40),
          ...repeat(GUARD, 16),
          ...repeat(0xa0, 40),
          ...repeat(GUARD, 16),
        ]),
    },
    {
      name: "should return the calculation from each call's own argument",
      verify: (run) => expect(result(run, 1)).toEqual([0x31, 0x40]),
    },
    noGuardStores,
  ],
};

const WITNESSES = [TWO_FILLS, EDGE_COUNTS, VALUE_D4, FILL_IN_OUTER_LOOP, FILL_IN_FUNCTION] as const;

/** Read `main`'s entry and the program's unplaced globals from the public build output. */
function readLayout(
  artifacts: Awaited<ReturnType<typeof readProfileArtifacts>>,
  source: string,
): Layout {
  const { debug } = artifacts;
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
  return { main: required(main, "entry of main"), globals };
}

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
    const { stop } = await resumeToHit(monitor, (hits) => hits.includes(checkpoint));
    expect(stop).toBe(address);
  } finally {
    await monitor.deleteCheckpoint(checkpoint);
  }
}

/** Run a program from `main` until it returns to BASIC and record what the plan asks for. */
async function observe(monitor: ViceMonitor, layout: Layout, plan: Plan): Promise<Observation> {
  await stopAt(monitor, PROGRAM_ENTRY);
  await stopAt(monitor, layout.main);
  for (const [address, bytes] of plan.writes ?? [])
    await monitor.writeMemory(address, Uint8Array.from(bytes));
  const guards = new Map<number, number>();
  for (const [start, end] of plan.guards)
    guards.set(await monitor.setAccessTracepointRange(start, end, "store"), start);
  const markers = new Map<number, number>();
  for (const address of plan.markers ?? [])
    markers.set(await monitor.setStoreCheckpoint(address), address);
  const counted =
    plan.counted === undefined
      ? undefined
      : await monitor.setAccessTracepoint(plan.counted, "store");
  const basicReturn = await monitor.setExecuteCheckpoint(BASIC_SYS_RETURN);
  monitor.takeCheckpointHits();

  const guardStores: number[] = [];
  const marks: Mark[] = [];
  let countedStores = 0;
  let returned = false;
  while (!returned) {
    const { hits } = await resumeToHit(monitor, (taken) =>
      taken.some((hit) => hit === basicReturn || markers.has(hit)),
    );
    // The run stopped at the marker write, so every counted store reported
    // with it happened before that write.
    countedStores += hits.filter((hit) => hit === counted).length;
    for (const hit of hits) {
      const guard = guards.get(hit);
      if (guard !== undefined) guardStores.push(guard);
      const marker = markers.get(hit);
      if (marker !== undefined) {
        const [value] = await monitor.readMemory(marker, marker);
        marks.push({
          address: marker,
          value: required(value, "marker value"),
          countedStores,
          ...(plan.snapshot === undefined
            ? {}
            : { snapshot: [...(await monitor.readMemory(...plan.snapshot))] }),
        });
      }
      if (hit === basicReturn) returned = true;
    }
  }
  const results: number[][] = [];
  for (const [start, end] of plan.results)
    results.push([...(await monitor.readMemory(start, end))]);
  return { guardStores, marks, results };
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

describe.sequential("constant fill loops in VICE", () => {
  for (const witness of WITNESSES)
    describe.each(MODES)(`${witness.name} in %s`, (mode) => {
      let run: Run | undefined;
      beforeAll(async () => {
        run = await launch(witness, mode);
      }, 240_000);

      for (const { name, verify } of witness.checks)
        it(name, () => verify(required(run, "the run")));
    });
});
