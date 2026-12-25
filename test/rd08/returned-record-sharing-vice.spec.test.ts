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
import type { LibraryArtifacts } from "../rd05/source-library-fixture.js";

/**
 * A function that returns a record or an array builds it in storage its
 * caller owns. Once the caller is done with the result, that storage may be
 * shared with later values, and the callee's own locals, and those of the
 * helpers it calls, may share memory with values the caller no longer
 * needs. None of this may change a value: a result the caller still needs
 * keeps its bytes until its last use, and a result assigned over a record
 * that is read in the same statement sees the record's old value.
 *
 * One program runs each case in its own function and logs every value it
 * observes, in order. Two small programs then create returned records and
 * arrays whose lifetimes never overlap; for those, the same build's
 * published memory homes must show that at least two of them share a byte,
 * so the value checks exercise real sharing. Only sound evidence counts: a
 * home that covers no byte, a location claimed by the wrong symbol or by two
 * symbols, or a home live in no code cannot make two objects look shared.
 *
 * Inputs are written into memory before each program starts, so nothing can
 * be worked out while compiling. Objects that meet in one program hold
 * different values at every position, so an object stored over another
 * cannot hide behind equal values. Every expected value below is computed
 * from the source's own arithmetic: words wrap at 65536, bytes at 256, and
 * `>>` drops the bits shifted out.
 *
 * An array local that is never initialized holds indeterminate bytes, and so
 * do the elements a function leaves unfilled before returning the array.
 * Only the elements it filled are checked.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["none", "size", "speed", "balanced"] as const;
type Mode = (typeof MODES)[number];

/** `RUN` executes the program's `SYS 2061`, so its first instruction is at `$080D`. */
const PROGRAM_ENTRY = 0x080d;
/** BASIC's SYS handler continues here, at the first instruction after the program returns. */
const BASIC_SYS_RETURN = 0xe147;
const INPUT_ADDRESS = 0xc000;
const LOG_ADDRESS = 0xc200;
const LOG_CAPACITY = 64;
const COUNT_ADDRESS = 0xc280;

const SOURCE = `module Game;
struct Point { x: word; y: word; }
struct Box { left: word; top: word; colour: byte; }
place(at: $C200) let log: word[64];
place(at: $C280) let count: byte = 0;
function note(value: word): void { log[count] = value; count += 1; }

function blend(a: word, b: word): word {
  let half: word = a >> 1;
  let rest: word = b - half;
  return rest + (a & 3);
}
function makeBox(at: byte): Box {
  let base: word = peekw($C000 + at);
  let other: word = peekw($C002 + at);
  let mixed: word = blend(base, other);
  let shade: byte = peek($C004 + at) + 1;
  return { left: mixed, top: other + base, colour: shade };
}
function makePoint(at: byte): Point {
  let px: word = peekw($C010 + at);
  let py: word = blend(px, peekw($C012 + at));
  return { x: px + 1, y: py };
}
function step(p: const Point): Point {
  let nx: word = p.y + 3;
  let ny: word = blend(p.x, p.y);
  return { x: nx, y: ny };
}
function find(limit: word): Point {
  for (let k: byte = 0; k < 8; k += 2) {
    let candidate: word = peekw($C020 + k);
    if (candidate > limit) { return { x: candidate, y: k }; }
  }
  return { x: limit, y: 255 };
}
function scores(filled: byte, start: byte): byte[8] {
  let table: byte[8];
  for (let i: byte = 0; i < filled; i += 1) { table[i] = peek($C040 + start + i) + i; }
  return table;
}

function sequence(): void {
  let first: Box = makeBox(0);
  note(first.left);
  note(first.top);
  note(first.colour);
  let second: Box = makeBox(5);
  note(second.left);
  note(second.top);
  note(second.colour);
  let third: Box = makeBox(10);
  note(third.left);
  note(third.top);
  note(third.colour);
}
function keep(): void {
  let early: Box = makeBox(0);
  let later: Box = makeBox(5);
  note(later.left);
  note(early.left);
  note(early.top + later.top);
  note(early.colour);
  note(later.colour);
}
function reassign(): void {
  let p: Point = makePoint(0);
  note(p.x);
  note(p.y);
  p = makePoint(4);
  note(p.x);
  note(p.y);
  p = step(p);
  note(p.x);
  note(p.y);
  p = { x: p.y, y: p.x };
  note(p.x);
  note(p.y);
}
function walk(): void {
  let total: word = 0;
  let previous: Point = makePoint(0);
  for (let i: byte = 0; i < 4; i += 1) {
    let moved: Point = step(previous);
    total = total + moved.x;
    previous = moved;
  }
  note(total);
  note(previous.x);
  note(previous.y);
}
function skip(): void {
  let sum: word = 0;
  let last: Point = makePoint(4);
  for (let i: byte = 0; i < 8; i += 1) {
    let moved: Point = step(last);
    last = moved;
    if ((moved.x & 1) == 0) { continue; }
    sum = sum + moved.y;
    if (i == 5) { break; }
  }
  note(sum);
  note(last.x);
  note(last.y);
}
function search(): void {
  let found: Point = find(peekw($C030));
  note(found.x);
  note(found.y);
  let missing: Point = find($FFFF);
  note(missing.x);
  note(missing.y);
  for (let r: byte = 0; r < 3; r += 1) {
    let hit: Point = find(peekw($C032 + r + r));
    note(hit.y);
    if (hit.y == 255) { return; }
  }
  note(9999);
}
function arrays(): void {
  let filled: byte = peek($C048);
  let low: byte[8] = scores(3, 0);
  let high: byte[8] = scores(filled, 10);
  note(low[0]);
  note(low[1]);
  note(low[2]);
  for (let j: byte = 0; j < filled; j += 1) { note(high[j]); }
  note(low[2] + high[0]);
}
function main(): void {
  sequence();
  keep();
  reassign();
  walk();
  skip();
  search();
  arrays();
}`;

/**
 * Eighty input bytes. Most follow an odd step, so every byte differs from
 * its neighbours. The search candidates and limits are chosen so that the
 * search finds a candidate, finds none, and then leaves its caller's loop
 * by the early return in the second round. The third round of that loop and
 * the `note(9999)` after it are therefore never reached, on purpose.
 */
const INPUT = (() => {
  const bytes = Array.from({ length: 0x50 }, (_, index) => (index * 0x47 + 0x1d) & 0xff);
  const words: readonly (readonly [number, number])[] = [
    // Candidates `find` visits in order.
    [0x20, 0x1200],
    [0x22, 0x3400],
    [0x24, 0x5600],
    [0x26, 0x7800],
    // First limit: the second candidate is the first one above it.
    [0x30, 0x3000],
    // Loop limits: the first finds a candidate, the second finds none and returns early.
    [0x32, 0x0100],
    [0x34, 0x9000],
    [0x36, 0x0000],
  ];
  for (const [offset, value] of words) {
    bytes[offset] = value & 0xff;
    bytes[offset + 1] = value >>> 8;
  }
  // `scores` fills five of the eight elements of the second array.
  bytes[0x48] = 5;
  return Uint8Array.from(bytes);
})();

const b = (offset: number) => INPUT[offset]!;
const w = (offset: number) => INPUT[offset]! | (INPUT[offset + 1]! << 8);
const byte = (value: number) => value & 0xff;
const word = (value: number) => value & 0xffff;

interface Point {
  readonly x: number;
  readonly y: number;
}
interface Box {
  readonly left: number;
  readonly top: number;
  readonly colour: number;
}

/** The source's helpers, one statement at a time. */
const blend = (a: number, value: number) => word(word(value - (a >> 1)) + (a & 3));
function makeBox(at: number): Box {
  const base = w(at);
  const other = w(2 + at);
  return { left: blend(base, other), top: word(other + base), colour: byte(b(4 + at) + 1) };
}
function makePoint(at: number): Point {
  const px = w(0x10 + at);
  return { x: word(px + 1), y: blend(px, w(0x12 + at)) };
}
const step = (p: Point): Point => ({ x: word(p.y + 3), y: blend(p.x, p.y) });
function find(limit: number): Point {
  for (let k = 0; k < 8; k += 2) if (w(0x20 + k) > limit) return { x: w(0x20 + k), y: k };
  return { x: limit, y: 255 };
}
function scores(filled: number, start: number): number[] {
  return Array.from({ length: filled }, (_, index) => byte(b(0x40 + start + index) + index));
}

/** What `skip` logs, and which of its exits the inputs reach. */
function skip(): {
  readonly values: number[];
  readonly continued: boolean;
  readonly broke: boolean;
} {
  let sum = 0;
  let last = makePoint(4);
  let continued = false;
  let broke = false;
  for (let i = 0; i < 8; i += 1) {
    last = step(last);
    if ((last.x & 1) === 0) {
      continued = true;
      continue;
    }
    sum = word(sum + last.y);
    if (i === 5) {
      broke = true;
      break;
    }
  }
  return { values: [sum, last.x, last.y], continued, broke };
}

/** What `search` logs, and whether its loop ends by the early return. */
function search(): { readonly values: number[]; readonly returnedEarly: boolean } {
  const found = find(w(0x30));
  const missing = find(0xffff);
  const values = [found.x, found.y, missing.x, missing.y];
  for (let r = 0; r < 3; r += 1) {
    const hit = find(w(0x32 + 2 * r));
    values.push(hit.y);
    if (hit.y === 255) return { values, returnedEarly: true };
  }
  values.push(9999);
  return { values, returnedEarly: false };
}

/** Every value each case logs, in call order, from the source's own rules. */
const CASES: readonly { readonly name: string; readonly values: () => number[] }[] = [
  {
    name: "records returned one after another, each finished before the next call",
    values: () => [0, 5, 10].flatMap((at) => Object.values(makeBox(at))),
  },
  {
    name: "a returned record still needed after the next call",
    values: () => {
      const early = makeBox(0);
      const later = makeBox(5);
      return [later.left, early.left, word(early.top + later.top), early.colour, later.colour];
    },
  },
  {
    name: "results assigned by declaration, over old values, and over themselves",
    values: () => {
      const declared = makePoint(0);
      const assigned = makePoint(4);
      const stepped = step(assigned);
      return [
        declared.x,
        declared.y,
        assigned.x,
        assigned.y,
        stepped.x,
        stepped.y,
        stepped.y,
        stepped.x,
      ];
    },
  },
  {
    name: "a record returned in a loop and carried into the next round",
    values: () => {
      let total = 0;
      let previous = makePoint(0);
      for (let i = 0; i < 4; i += 1) {
        previous = step(previous);
        total = word(total + previous.x);
      }
      return [total, previous.x, previous.y];
    },
  },
  {
    name: "a record returned in a loop that continues and breaks",
    values: () => skip().values,
  },
  {
    name: "records returned from inside a loop, with an early return in the caller's loop",
    values: () => search().values,
  },
  {
    name: "partly filled arrays returned by a function",
    values: () => {
      const low = scores(3, 0);
      const high = scores(b(0x48), 10);
      // Two bytes add as a byte, so the sum wraps before it is widened for the log.
      return [...low, ...high, byte(low[2]! + high[0]!)];
    },
  },
];

/**
 * Small programs in which returned objects really share memory. A large
 * program with many cases is laid out differently from a small one, so the
 * sharing cases each get a program of their own: one `main` with three
 * shapes of returned records, and one with two returned arrays. Every field
 * is written out in its own type, so no byte is passed where a word is
 * expected.
 */
const BOX_FUNCTIONS = `struct Box { left: word; top: word; colour: byte; }
function blend(a: word, b: word): word {
  let half: word = a >> 1;
  let rest: word = b - half;
  return rest + (a & 3);
}
function makeBox(at: byte): Box {
  let base: word = peekw($C000 + at);
  let other: word = peekw($C002 + at);
  let mixed: word = blend(base, other);
  let shade: byte = peek($C004 + at) + 1;
  return { left: mixed, top: other + base, colour: shade };
}`;

/** Write one record's fields to five output bytes, each in its own type. */
function store(name: string, at: number): string {
  const hex = (value: number) => `$${value.toString(16).toUpperCase()}`;
  return `  pokew(${hex(at)}, ${name}.left);
  pokew(${hex(at + 2)}, ${name}.top);
  poke(${hex(at + 4)}, ${name}.colour);`;
}

/**
 * Where each returned record of the record program reads its input. Every
 * call reads different bytes, so no two records the program returns agree
 * in any field: a record left over from an earlier call cannot pass for a
 * later one.
 */
const AT = { first: 0, second: 5, third: 10, p: 15, q: 20, again: 25, loop: 36, after: 60 };

/**
 * Three shapes in one `main`:
 * - `first`, `second` and `third` are returned one after another, each
 *   written out before the next call;
 * - `p` is returned and written out, then `q`, then `p` is assigned a new
 *   returned record and written out again;
 * - `moved` is returned in every round of a loop that continues and breaks,
 *   and `after` is returned once the loop is over.
 */
const RECORD_SOURCE = `module Game;
${BOX_FUNCTIONS}
function main(): void {
  let first: Box = makeBox(${AT.first});
${store("first", 0xc100)}
  let second: Box = makeBox(${AT.second});
${store("second", 0xc105)}
  let third: Box = makeBox(${AT.third});
${store("third", 0xc10a)}
  let p: Box = makeBox(${AT.p});
${store("p", 0xc110)}
  let q: Box = makeBox(${AT.q});
${store("q", 0xc115)}
  p = makeBox(${AT.again});
${store("p", 0xc11a)}
  let sum: word = 0;
  for (let i: byte = 0; i < 8; i += 1) {
    let moved: Box = makeBox(${AT.loop} + i);
    if ((moved.left & 1) == 0) { continue; }
    sum = sum + moved.top;
    if (i == 6) { break; }
  }
  pokew($C120, sum);
  let after: Box = makeBox(${AT.after});
${store("after", 0xc122)}
}`;

/** Two arrays returned one after another; the first is finished before the second. */
const ARRAY_SOURCE = `module Game;
function scores(filled: byte, start: byte): byte[8] {
  let table: byte[8];
  for (let i: byte = 0; i < filled; i += 1) { table[i] = peek($C040 + start + i) + i; }
  return table;
}
function main(): void {
  let low: byte[8] = scores(3, 0);
  poke($C130, low[0]);
  poke($C131, low[1]);
  poke($C132, low[2]);
  let count: byte = peek($C048);
  let high: byte[8] = scores(count, 9);
  for (let j: byte = 0; j < count; j += 1) { poke($C133 + j, high[j]); }
}`;

const OUTPUT_ADDRESS = 0xc100;
const OUTPUT_LENGTH = 0x40;
/** Output bytes a program never writes keep this value. */
const UNTOUCHED = 0xee;

/** The output region after the given stores, little-endian. */
function region(writes: readonly (readonly [address: number, value: number, width: 1 | 2])[]) {
  const bytes = new Array<number>(OUTPUT_LENGTH).fill(UNTOUCHED);
  for (const [address, value, width] of writes) {
    bytes[address - OUTPUT_ADDRESS] = value & 0xff;
    if (width === 2) bytes[address - OUTPUT_ADDRESS + 1] = (value >>> 8) & 0xff;
  }
  return bytes;
}

/** A record's three stores, as the program writes them. */
const stored = (box: Box, at: number) =>
  [
    [at, box.left, 2],
    [at + 2, box.top, 2],
    [at + 4, box.colour, 1],
  ] as const;

/** The loop in the record program, and which of its exits the inputs reach. */
function loop(): { readonly sum: number; readonly continued: boolean; readonly broke: boolean } {
  let sum = 0;
  let continued = false;
  let broke = false;
  for (let i = 0; i < 8; i += 1) {
    const moved = makeBox(AT.loop + i);
    if ((moved.left & 1) === 0) {
      continued = true;
      continue;
    }
    sum = word(sum + moved.top);
    if (i === 6) {
      broke = true;
      break;
    }
  }
  return { sum, continued, broke };
}

const SHARING_PROGRAMS: readonly {
  readonly name: string;
  readonly source: string;
  readonly expected: () => number[];
  /** Returned objects with separate lifetimes, at least two of which must share a byte. */
  readonly groups: readonly (readonly string[])[];
  /** Modes in which the sharing is required. */
  readonly sharingModes: readonly Mode[];
}[] = [
  {
    name: "returned records with separate lifetimes",
    source: RECORD_SOURCE,
    expected: () =>
      region([
        ...stored(makeBox(AT.first), 0xc100),
        ...stored(makeBox(AT.second), 0xc105),
        ...stored(makeBox(AT.third), 0xc10a),
        ...stored(makeBox(AT.p), 0xc110),
        ...stored(makeBox(AT.q), 0xc115),
        ...stored(makeBox(AT.again), 0xc11a),
        [0xc120, loop().sum, 2],
        ...stored(makeBox(AT.after), 0xc122),
      ]),
    groups: [
      ["first", "second", "third"],
      ["p", "q"],
      ["moved", "after"],
    ],
    sharingModes: MODES,
  },
  {
    // Only the filled elements are written out; the rest are indeterminate.
    name: "returned arrays with separate lifetimes",
    source: ARRAY_SOURCE,
    expected: () =>
      region([
        ...scores(3, 0).map((value, index) => [0xc130 + index, value, 1] as const),
        ...scores(b(0x48), 9).map((value, index) => [0xc133 + index, value, 1] as const),
      ]),
    groups: [["low", "high"]],
    sharingModes: ["none", "size", "balanced"],
  },
];

/** One published memory home of a named local. */
interface Home {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  /** True when the home's location is live in at least one non-empty code range. */
  readonly live: boolean;
}

/** A whole number from 0 to `limit`; anything else is malformed evidence. */
function bound(value: unknown, limit: number, what: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > limit)
    throw new TypeError(`Malformed ${what}: ${String(value)}`);
  return value;
}

/** A machine extent whose bounds are whole numbers inside its address space. */
function extent(
  machine: Record<string, unknown>,
  spaces: readonly Record<string, unknown>[],
  what: string,
): { readonly space: Record<string, unknown>; readonly start: number; readonly end: number } {
  const space = spaces[bound(machine.addressSpaceIndex, spaces.length - 1, `${what} space`)]!;
  const size = bound(space.sizeBytes, Number.MAX_SAFE_INTEGER, "address space size");
  return {
    space,
    start: bound(machine.start, size, `${what} start`),
    end: bound(machine.end, size, `${what} end`),
  };
}

/**
 * Read every memory home the debug information publishes for the program's
 * own locals, as the storage tests do. A value kept in registers has none.
 *
 * Evidence that could make two homes look shared when they are not is
 * refused: a home must cover at least one byte, every location must belong
 * to the symbol that refers to it, no two symbols may rely on the same
 * location, and every live range a location names must exist.
 */
function homes(debug: Record<string, unknown>, source: string): Home[] {
  const sources = profileRecords(debug.sources);
  const spaces = profileRecords(debug.addressSpaces);
  const symbols = profileRecords(debug.symbols);
  const locations = profileRecords(debug.locations);
  const ranges = profileRecords(debug.ranges);
  const claimed = new Set<number>();
  for (const symbol of symbols) {
    if (!Array.isArray(symbol.locationIndexes)) continue;
    for (const reference of symbol.locationIndexes) {
      const index = bound(reference, locations.length - 1, "location reference");
      if (claimed.has(index)) throw new TypeError(`Location ${index} is used by two symbols`);
      claimed.add(index);
    }
  }
  const found: Home[] = [];
  symbols.forEach((symbol, symbolIndex) => {
    if (symbol.kind !== "local" && symbol.kind !== "parameter") return;
    const span = profileRecord(profileRecord(symbol.origin).span);
    if (sources[span.sourceIndex as number]?.path !== "src/game.blend") return;
    const text = source.slice(span.startByte as number, span.endByte as number);
    const name = /^(?:let\s+|const\s+)?([A-Za-z_]\w*)/u.exec(text)?.[1];
    if (name === undefined) throw new TypeError(`Unrecognized declaration: ${text}`);
    if (!Array.isArray(symbol.locationIndexes)) throw new TypeError("Missing symbol locations");
    for (const reference of symbol.locationIndexes) {
      const location = locations[reference as number]!;
      if (location.symbolIndex !== symbolIndex)
        throw new TypeError(`Location ${String(reference)} of ${name} belongs to another symbol`);
      if (!Array.isArray(location.liveRangeIndexes)) throw new TypeError("Missing live ranges");
      let live = false;
      for (const rangeReference of location.liveRangeIndexes) {
        const range = ranges[bound(rangeReference, ranges.length - 1, "live range reference")]!;
        if (range.contextIndex !== location.contextIndex)
          throw new TypeError(`A live range of ${name} belongs to another context`);
        const { start, end } = extent(profileRecord(range.machine), spaces, "live range");
        if (end > start) live = true;
      }
      const availability = profileRecord(location.availability);
      if (availability.kind !== "available") continue;
      for (const piece of profileRecords(availability.pieces)) {
        if (piece.kind !== "memory") continue;
        const { space, start, end } = extent(profileRecord(piece.machine), spaces, "memory home");
        if (space.id !== "cpu16") continue;
        if (end <= start) throw new TypeError(`Empty memory home of ${name}: [${start}, ${end})`);
        found.push({ name, start, end, live });
      }
    }
  });
  return found;
}

/**
 * True when two differently named objects of the group share at least one
 * byte. A home that is live in no code proves nothing, so it never counts.
 */
function shares(found: readonly Home[], group: readonly string[]): boolean {
  const members = found.filter((home) => home.live && group.includes(home.name));
  return members.some((left) =>
    members.some(
      (right) => left.name < right.name && left.start < right.end && right.start < left.end,
    ),
  );
}

/** Render homes for a readable failure message. */
function describeHomes(found: readonly Home[], group: readonly string[]): string {
  return (
    found
      .filter((home) => group.includes(home.name))
      .map(
        (home) =>
          `${home.name}@${home.start}-${home.end - 1}${home.live ? "" : " (live in no code)"}`,
      )
      .join(", ") || "no published homes"
  );
}

/** True when two objects differ at every position both of them have. */
function differsEverywhere(left: readonly number[], right: readonly number[]): boolean {
  return left.every((value, index) => index >= right.length || value !== right[index]);
}

/**
 * Made-up debug evidence for two byte locals, `a` and `b`, that share
 * address 100 and are live in separate code. Each check changes one detail.
 */
const MADE_UP_SOURCE = "let a: byte; let b: byte;";
function madeUpDebug() {
  const symbol = (startByte: number, endByte: number, locationIndex: number) => ({
    kind: "local",
    origin: { kind: "source", span: { sourceIndex: 0, startByte, endByte } },
    locationIndexes: [locationIndex],
  });
  const location = (symbolIndex: number, rangeIndex: number) => ({
    symbolIndex,
    contextIndex: 0,
    liveRangeIndexes: [rangeIndex],
    availability: {
      kind: "available",
      pieces: [{ kind: "memory", machine: { addressSpaceIndex: 0, start: 100, end: 102 } }],
    },
  });
  const range = (start: number, end: number) => ({
    contextIndex: 0,
    machine: { addressSpaceIndex: 0, start, end },
  });
  return {
    sources: [{ path: "src/game.blend" }],
    addressSpaces: [{ id: "cpu16", sizeBytes: 0x10000 }],
    symbols: [symbol(0, 12, 0), symbol(13, 25, 1)],
    locations: [location(0, 0), location(1, 1)],
    ranges: [range(0x0810, 0x0818), range(0x0818, 0x0820)],
  };
}

/** Stop before a named instruction; arm the listener before allowing execution. */
async function stopAt(monitor: ViceMonitor, address: number): Promise<void> {
  const checkpoint = await monitor.setExecuteCheckpoint(address);
  try {
    const stopped = monitor.waitForStop(30_000);
    await monitor.resume();
    expect(await stopped).toBe(address);
  } finally {
    await monitor.deleteCheckpoint(checkpoint);
  }
}

/**
 * Build one program, keep its published artifacts, run it once from seeded
 * inputs with the given memory cleared, and read the result.
 */
async function launch<T>(
  source: string,
  mode: Mode,
  clear: readonly [address: number, length: number],
  read: (monitor: ViceMonitor) => Promise<T>,
): Promise<{ readonly artifacts: LibraryArtifacts; readonly result: T }> {
  return withProfileProject(source, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization: mode });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const artifacts = await readProfileArtifacts(built);
    const runtime = await startVice(
      join(built.generation.directory, built.generation.primaryArtifact),
      100_000_000,
      PROFILE,
      false,
      false,
    );
    if ("kind" in runtime) throw new Error(`VICE observation is Unknown: ${runtime.reason}`);
    const { monitor } = runtime;
    try {
      await stopAt(monitor, PROGRAM_ENTRY);
      await monitor.writeMemory(INPUT_ADDRESS, INPUT);
      await monitor.writeMemory(clear[0], new Uint8Array(clear[1]).fill(UNTOUCHED));
      await stopAt(monitor, BASIC_SYS_RETURN);
      return { artifacts, result: await read(monitor) };
    } finally {
      await stopVice(runtime);
    }
  });
}

/** Read every word the large program logged. */
async function readLog(monitor: ViceMonitor): Promise<number[]> {
  const [logged] = await monitor.readMemory(COUNT_ADDRESS, COUNT_ADDRESS);
  const bytes = await monitor.readMemory(LOG_ADDRESS, LOG_ADDRESS + LOG_CAPACITY * 2 - 1);
  return Array.from({ length: logged! }, (_, index) =>
    index < LOG_CAPACITY ? bytes[index * 2]! | (bytes[index * 2 + 1]! << 8) : -1,
  );
}

/** Read the output region of a sharing program. */
async function readOutput(monitor: ViceMonitor): Promise<number[]> {
  return Array.from(await monitor.readMemory(OUTPUT_ADDRESS, OUTPUT_ADDRESS + OUTPUT_LENGTH - 1));
}

/** Format values for a readable failure message. */
function hex(values: readonly number[]): string[] {
  return values.map((value) => `$${value.toString(16)}`);
}

describe("returned-record inputs", () => {
  it("should drive the looping cases through continue, break and the early return", () => {
    // The inputs are fixed, so this only proves that the chosen bytes drive
    // the programs through `continue`, `break` and the early `return`.
    expect(skip().continued, "skip continues at least once").toBe(true);
    expect(skip().broke, "skip leaves by break").toBe(true);
    expect(search().returnedEarly, "search returns early").toBe(true);
    expect(loop().continued, "the record program's loop continues at least once").toBe(true);
    expect(loop().broke, "the record program's loop leaves by break").toBe(true);
  });

  it("should give objects that meet in one program different values at every position", () => {
    // If one object were wrongly stored over another, equal values at the
    // same position would hide it. Every pair checked here differs everywhere.
    const fields = (value: Box | Point) => Object.values(value);
    const pairs: [string, number[], number[]][] = [
      ["early and later", fields(makeBox(0)), fields(makeBox(5))],
      ["declared and reassigned p", fields(makePoint(0)), fields(makePoint(4))],
      ["p before and after its step", fields(makePoint(4)), fields(step(makePoint(4)))],
      ["the fields p swaps", [step(makePoint(4)).x], [step(makePoint(4)).y]],
      ["low and high", scores(3, 0), scores(b(0x48), 10)],
      ["the array program's low and high", scores(3, 0), scores(b(0x48), 9)],
    ];
    // `walk` runs four rounds; `skip` leaves by break in its sixth.
    for (const [name, start, rounds] of [
      ["walk", 0, 4],
      ["skip", 4, 6],
    ] as const) {
      let previous = makePoint(start);
      for (let round = 0; round < rounds; round += 1) {
        const moved = step(previous);
        pairs.push([
          `${name}: previous and moved in round ${round}`,
          fields(previous),
          fields(moved),
        ]);
        previous = moved;
      }
    }
    // The record program's loop leaves by break in its seventh round.
    const records = [
      ...Object.entries(AT)
        .filter(([name]) => name !== "loop")
        .map(([name, at]) => [name, at] as const),
      ...Array.from({ length: 7 }, (_, round) => [`moved ${round}`, AT.loop + round] as const),
    ];
    for (const [index, [left, leftAt]] of records.entries())
      for (const [right, rightAt] of records.slice(index + 1))
        pairs.push([`${left} and ${right}`, fields(makeBox(leftAt)), fields(makeBox(rightAt))]);
    for (const [name, left, right] of pairs)
      expect(differsEverywhere(left, right), `${name}: ${hex(left)} / ${hex(right)}`).toBe(true);
  });
});

describe("evidence of shared memory", () => {
  // Made-up records, no emulator: the sharing check must count only sound
  // evidence, and must still accept it when it is sound.
  const group = ["a", "b"];

  it("should accept two well-formed homes that share a byte", () => {
    expect(shares(homes(madeUpDebug(), MADE_UP_SOURCE), group)).toBe(true);
  });

  it.each([
    ["an empty interval", 101, 101],
    ["a negative start", -1, 101],
    ["a fractional start", 100.5, 102],
    ["an end past the address space", 0xffff, 0x10001],
  ])("should refuse a memory home with %s", (_, start, end) => {
    const debug = madeUpDebug();
    debug.locations[1]!.availability.pieces[0]!.machine = { addressSpaceIndex: 0, start, end };
    expect(() => homes(debug, MADE_UP_SOURCE)).toThrow(/Malformed memory home|Empty memory home/u);
  });

  it("should refuse a location record that two symbols rely on", () => {
    const debug = madeUpDebug();
    debug.symbols[1]!.locationIndexes = [0];
    expect(() => homes(debug, MADE_UP_SOURCE)).toThrow(/used by two symbols/u);
  });

  it("should refuse a location that belongs to another symbol", () => {
    const debug = madeUpDebug();
    debug.locations[1]!.symbolIndex = 0;
    expect(() => homes(debug, MADE_UP_SOURCE)).toThrow(/belongs to another symbol/u);
  });

  it("should not count a home that is live in no code", () => {
    const missing = madeUpDebug();
    missing.locations[1]!.liveRangeIndexes = [];
    expect(shares(homes(missing, MADE_UP_SOURCE), group), "no live range").toBe(false);
    const empty = madeUpDebug();
    empty.ranges[1] = {
      contextIndex: 0,
      machine: { addressSpaceIndex: 0, start: 0x0818, end: 0x0818 },
    };
    expect(shares(homes(empty, MADE_UP_SOURCE), group), "only an empty live range").toBe(false);
  });

  it("should refuse a live range that does not resolve", () => {
    const dangling = madeUpDebug();
    dangling.locations[1]!.liveRangeIndexes = [7];
    expect(() => homes(dangling, MADE_UP_SOURCE)).toThrow(/Malformed live range reference/u);
    const elsewhere = madeUpDebug();
    elsewhere.ranges[1]!.contextIndex = 1;
    expect(() => homes(elsewhere, MADE_UP_SOURCE)).toThrow(/another context/u);
  });
});

describe.sequential("returned-record values in PAL 6581 VICE", () => {
  describe.each(MODES)("%s", (mode) => {
    let logged: number[] = [];
    beforeAll(async () => {
      ({ result: logged } = await launch(SOURCE, mode, [LOG_ADDRESS, LOG_CAPACITY * 2], readLog));
    }, 180_000);

    it("should log exactly as many values as the source notes", () => {
      expect(logged.length).toBe(CASES.reduce((total, entry) => total + entry.values().length, 0));
    });

    CASES.forEach(({ name, values }, index) => {
      const offset = CASES.slice(0, index).reduce(
        (total, entry) => total + entry.values().length,
        0,
      );
      it(`should deliver ${name}`, () => {
        const expected = values();
        expect(hex(logged.slice(offset, offset + expected.length))).toEqual(hex(expected));
      });
    });
  });

  for (const { name, source, expected, groups, sharingModes } of SHARING_PROGRAMS) {
    describe.each(MODES)(`${name} in %s`, (mode) => {
      let observed: { artifacts: LibraryArtifacts; result: number[] } | undefined;
      beforeAll(async () => {
        observed = await launch(source, mode, [OUTPUT_ADDRESS, OUTPUT_LENGTH], readOutput);
      }, 180_000);

      it("should produce exactly the values the source defines", () => {
        expect(hex(observed?.result ?? [])).toEqual(hex(expected()));
      });

      if (sharingModes.includes(mode))
        it.each(groups.map((group) => [group.join(", "), group] as const))(
          "should let returned objects that are never alive together share memory: %s",
          (_, group) => {
            // This proves the build really shares, so the value check above
            // exercises sharing. Which bytes are shared is not fixed.
            if (observed === undefined) throw new Error("The program did not run");
            const found = homes(observed.artifacts.debug, source);
            expect(shares(found, group), describeHomes(found, group)).toBe(true);
          },
        );
    });
  }
});
