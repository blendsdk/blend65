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
 * A loop that fills an array with one value must leave exactly the same
 * memory in every optimization mode, whatever compact form the compiler
 * picks for it: every element written with the value, nothing written
 * before, after or between, and every value the program still needs after
 * the loop intact.
 *
 * Four programs check it in the emulator, in all four modes:
 * - 8,000 bytes of a placed array, with guard arrays on both sides;
 * - 300 `word` elements whose two bytes are equal, next to a `word` fill
 *   whose bytes differ;
 * - a fill inside an outer loop, with a different value each round, while
 *   an interrupt counts in its own variable;
 * - fills of zero, one, 255, 256 and 257 elements, each followed by code
 *   that uses the loop's bound or a value computed just before the fill.
 *
 * Every array starts with a value the fill never writes, from its
 * initializer or written by the test when `main` starts, so an element the
 * loop misses keeps it. Stores to the guards are counted from the start of
 * `main`, after start-up has evaluated the initializers; any such store
 * fails. Values the program writes for the test are read back from memory.
 * A passing run is evidence from VICE only, not from real hardware.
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

const BEFORE = 0x5ff0;
const BITMAP = 0x6000;
const BITMAP_BYTES = 8000;
const AFTER = BITMAP + BITMAP_BYTES;

// 8,000 bytes of a placed array, the size of a hires bitmap, filled with
// $A5. Sixteen-byte guard arrays sit directly before and after it. The
// bitmap has no initializer, so the test writes $00 into all of it when
// `main` starts.
const LARGE_FILL: Witness = {
  name: "8,000 bytes of a placed array",
  source: `module Game;
place(at: $5FF0) let before: byte[16] = [; $11];
place(at: $6000) let bitmap: byte[8000];
place(at: $7F40) let after: byte[16] = [; $22];

function main(): void {
  for (let i: word = 0; i < 8000; i += 1) {
    bitmap[i] = $A5;
  }
}`,
  plan: () => ({
    writes: [[BITMAP, repeat(0x00, BITMAP_BYTES)]],
    guards: [
      [BEFORE, BITMAP - 1],
      [AFTER, AFTER + 15],
    ],
    results: [[BEFORE, AFTER + 15]],
  }),
  checks: [
    {
      name: "should hold $A5 in all 8,000 bytes and the guards unchanged",
      verify: (run) =>
        expect(result(run, 0)).toEqual([
          ...repeat(0x11, 16),
          ...repeat(0xa5, BITMAP_BYTES),
          ...repeat(0x22, 16),
        ]),
    },
    noGuardStores,
  ],
};

const LEAD = 0x3ff0;
const TABLE = 0x4000;
const GAP = TABLE + 600;
const OTHER = GAP + 16;
const TAIL = OTHER + 16;

// 300 `word` elements of $0101, whose two bytes are equal, and after them
// eight `word` elements of $1234, whose bytes differ: the second fill must
// store $34 then $12 in each element, little-endian. Guard arrays sit before
// the first fill, between the two and after the second, so an overrun of the
// first fill cannot be hidden by the second.
const WORD_FILL: Witness = {
  name: "word fills with equal and with different bytes",
  source: `module Game;
place(at: $3FF0) let lead: byte[16] = [; $77];
place(at: $4000) let table: word[300] = [; 0];
place(at: $4258) let gap: byte[16] = [; $99];
place(at: $4268) let other: word[8] = [; 0];
place(at: $4278) let tail: byte[16] = [; $88];

function main(): void {
  for (let i: word = 0; i < 300; i += 1) {
    table[i] = $0101;
  }
  for (let j: byte = 0; j < 8; j += 1) {
    other[j] = $1234;
  }
}`,
  plan: () => ({
    guards: [
      [LEAD, TABLE - 1],
      [GAP, GAP + 15],
      [TAIL, TAIL + 15],
    ],
    results: [[LEAD, TAIL + 15]],
  }),
  checks: [
    {
      name: "should hold $0101 in every table element and $1234 in every other element",
      verify: (run) =>
        expect(result(run, 0)).toEqual([
          ...repeat(0x77, 16),
          ...repeat(0x01, 600),
          ...repeat(0x99, 16),
          ...Array.from({ length: 8 }, () => [0x34, 0x12]).flat(),
          ...repeat(0x88, 16),
        ]),
    },
    noGuardStores,
  ],
};

const CELLS = 0x4000;
const CELL_COUNT = 2000;
const BELOW = CELLS - 16;
const ABOVE = CELLS + CELL_COUNT;
const ROUNDS = 8;
/** The fill value of each round: 11, then 37 more each round, wrapping at 256. */
const roundValue = (round: number) => (11 + 37 * round) & 0xff;

// A fill of 2,000 bytes inside an outer loop of eight rounds, with a new
// value each round, while the system interrupt runs a handler that only
// counts in its own variable. After each round the program writes the round
// number to $C000, and at that moment the whole array must hold that
// round's value. Guard arrays sit directly before and after the array. Each
// round stores 2,000 bytes at four cycles or more per store, so the seven
// rounds between the first and the last marker take at least 56,000 cycles,
// more than three periods of the 16,422-cycle system timer: the handler must
// have stored to its counter between them. The stores themselves are
// watched, because a one-byte counter that went round exactly once would
// show the same value.
const FILL_UNDER_INTERRUPT: Witness = {
  name: "a fill inside an outer loop while an interrupt counts",
  source: `module Game;
import {setIRQ, restoreIRQ} from c64.system;

place(at: $3FF0) let below: byte[16] = [; $33];
place(at: $4000) let cells: byte[2000] = [; 0];
place(at: $47D0) let above: byte[16] = [; $44];
let ticks: byte = 0;
let rounds: byte = 0;

interrupt function tick(): void {
  ticks = ticks + 1;
}

function main(): void {
  asm_sei();
  setIRQ(&tick);
  asm_cli();
  let value: byte = 11;
  for (let round: byte = 0; round < 8; round += 1) {
    for (let i: word = 0; i < 2000; i += 1) {
      cells[i] = value;
    }
    rounds = rounds + 1;
    poke($C000, round);
    value = value + 37;
  }
  poke($C001, rounds);
  asm_sei();
  restoreIRQ();
  asm_cli();
}`,
  plan: (layout) => {
    const ticks = required(layout.globals.get("ticks"), "address of ticks");
    const rounds = required(layout.globals.get("rounds"), "address of rounds");
    return {
      guards: [
        [BELOW, CELLS - 1],
        [ABOVE, ABOVE + 15],
      ],
      markers: [0xc000, 0xc001],
      snapshot: [CELLS, CELLS + CELL_COUNT - 1],
      counted: ticks,
      results: [
        [rounds, rounds],
        [BELOW, ABOVE + 15],
      ],
    };
  },
  checks: [
    {
      name: "should mark every round in order, then the round count",
      verify: (run) =>
        expect(
          run.observation.marks.map((mark) => `${hex(mark.address, 4)}=${mark.value}`),
        ).toEqual([
          ...Array.from({ length: ROUNDS }, (_, round) => `$c000=${round}`),
          `$c001=${ROUNDS}`,
        ]),
    },
    {
      name: "should hold that round's value in the whole array after every round",
      verify: (run) => {
        const rounds = run.observation.marks.filter((mark) => mark.address === 0xc000);
        expect(rounds).toHaveLength(ROUNDS);
        rounds.forEach((mark, round) =>
          expect(required(mark.snapshot, `array after round ${round}`)).toEqual(
            repeat(roundValue(round), CELL_COUNT),
          ),
        );
        expect(result(run, 1)).toEqual([
          ...repeat(0x33, 16),
          ...repeat(roundValue(ROUNDS - 1), CELL_COUNT),
          ...repeat(0x44, 16),
        ]);
      },
    },
    {
      name: "should end with the outer counter at eight",
      verify: (run) => expect(result(run, 0)).toEqual([ROUNDS]),
    },
    {
      name: "should let the interrupt store to its counter while the fills run",
      verify: (run) => {
        const rounds = run.observation.marks.filter((mark) => mark.address === 0xc000);
        const first = required(rounds[0], "marker after the first round");
        const last = required(rounds[ROUNDS - 1], "marker after the last round");
        expect(last.countedStores - first.countedStores).toBeGreaterThanOrEqual(1);
      },
    },
    noGuardStores,
  ],
};

const SEED = 0x40;
const LEAD_GUARD = 0x3ff0;
const ZERO = 0x4000;
const SINGLE = 0x4004;
const FILL255 = 0x4008;
const FILL256 = FILL255 + 258;
const FILL257 = FILL256 + 258;
const FINISH = FILL257 + 258;
const RESULTS = 0xc020;

// Fills of zero, one, 255, 256 and 257 elements: around 256 a byte-sized
// counter wraps. Each fill writes a value computed just before it from a
// runtime seed, into an array two or more elements longer than the fill,
// and is followed by a write of the loop's bound plus that value. The zero
// fill takes its bound from memory, so it is not known at compile time.
// With the seed $40 the results are $41, $43, $0142, $0144 and $0146.
// The arrays sit back to back between two guard arrays, so every guarded
// byte belongs to the program and no other storage may lie there.
const EDGE_COUNTS: Witness = {
  name: "fills of zero, one, 255, 256 and 257 elements",
  source: `module Game;
place(at: $3FF0) let lead: byte[16] = [; $DD];
place(at: $4000) let zero: byte[4] = [; $EE];
place(at: $4004) let single: byte[4] = [; $EE];
place(at: $4008) let fill255: byte[258] = [; $EE];
place(at: $410A) let fill256: byte[258] = [; $EE];
place(at: $420C) let fill257: byte[258] = [; $EE];
place(at: $430E) let finish: byte[16] = [; $DD];

function main(): void {
  let seed: byte = peek($C010);

  let none: byte = peek($C011);
  let v0: byte = seed + 1;
  for (let i: byte = 0; i < none; i += 1) {
    zero[i] = v0;
  }
  poke($C020, none + v0);

  let n1: byte = 1;
  let v1: byte = seed + 2;
  for (let i: byte = 0; i < n1; i += 1) {
    single[i] = v1;
  }
  poke($C021, n1 + v1);

  let n255: word = 255;
  let v255: byte = seed + 3;
  for (let i: word = 0; i < n255; i += 1) {
    fill255[i] = v255;
  }
  pokew($C022, n255 + v255);

  let n256: word = 256;
  let v256: byte = seed + 4;
  for (let i: word = 0; i < n256; i += 1) {
    fill256[i] = v256;
  }
  pokew($C024, n256 + v256);

  let n257: word = 257;
  let v257: byte = seed + 5;
  for (let i: word = 0; i < n257; i += 1) {
    fill257[i] = v257;
  }
  pokew($C026, n257 + v257);
}`,
  plan: () => ({
    writes: [
      [0xc010, [SEED, 0]],
      [RESULTS, repeat(0x00, 8)],
    ],
    // Every byte from the lead guard to the final guard except the elements a fill writes.
    guards: [
      [LEAD_GUARD, SINGLE - 1],
      [SINGLE + 1, FILL255 - 1],
      [FILL255 + 255, FILL256 - 1],
      [FILL256 + 256, FILL257 - 1],
      [FILL257 + 257, FINISH + 15],
    ],
    results: [
      [LEAD_GUARD, ZERO - 1],
      [ZERO, ZERO + 3],
      [SINGLE, SINGLE + 3],
      [FILL255, FILL255 + 257],
      [FILL256, FILL256 + 257],
      [FILL257, FILL257 + 257],
      [FINISH, FINISH + 15],
      [RESULTS, RESULTS + 7],
    ],
  }),
  checks: [
    {
      name: "should write nothing for zero elements and only the first element for one",
      verify: (run) => {
        expect(result(run, 1)).toEqual(repeat(0xee, 4));
        expect(result(run, 2)).toEqual([SEED + 2, ...repeat(0xee, 3)]);
      },
    },
    {
      name: "should write exactly 255, 256 and 257 elements",
      verify: (run) => {
        expect(result(run, 3)).toEqual([...repeat(SEED + 3, 255), ...repeat(0xee, 3)]);
        expect(result(run, 4)).toEqual([...repeat(SEED + 4, 256), ...repeat(0xee, 2)]);
        expect(result(run, 5)).toEqual([...repeat(SEED + 5, 257), 0xee]);
      },
    },
    {
      name: "should leave both guard arrays unchanged",
      verify: (run) => {
        expect(result(run, 0)).toEqual(repeat(0xdd, 16));
        expect(result(run, 6)).toEqual(repeat(0xdd, 16));
      },
    },
    {
      name: "should keep each bound and each value computed before its fill",
      verify: (run) =>
        expect(result(run, 7)).toEqual([0x41, 0x43, 0x42, 0x01, 0x44, 0x01, 0x46, 0x01]),
    },
    noGuardStores,
  ],
};

const WITNESSES = [LARGE_FILL, WORD_FILL, FILL_UNDER_INTERRUPT, EDGE_COUNTS] as const;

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

describe.sequential("constant fill values in VICE", () => {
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
