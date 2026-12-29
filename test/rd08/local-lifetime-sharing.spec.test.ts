import { describe, expect, it } from "vitest";
import { buildProfileSource, profileRecord, profileRecords } from "../rd05/profile-fixture.js";
import type { LibraryArtifacts } from "../rd05/source-library-fixture.js";

/**
 * A local only needs its bytes while its value can still be read. Once a
 * value is finished, nothing in the language can observe its bytes again: a
 * borrowed address lasts only as long as the local, and every use through
 * the address keeps the local alive up to that use. So two locals of one
 * function whose values are never alive at the same time can use the same
 * memory, exactly as an assembly programmer reuses a scratch byte once its
 * value is dead.
 *
 * The language permits this sharing inside one function ("block-scoped
 * locals with non-overlapping lifetimes may share frame memory") but does
 * not require it; it only requires sharing between functions that are never
 * active together. The limits below are therefore the project's expert bar,
 * not a rule of the language. What the language does require is the
 * opposite for values that are alive together: they, and every value an
 * interrupt handler can reach while they are alive, get separate homes.
 *
 * Each program below has one worker function and two hand-derived limits,
 * both counted from the values that are alive at the same moment, using the
 * frame sizes of the language: a byte takes 1 byte, a word 2, a record its
 * full size, and a record parameter its 2-byte address plus, as the
 * language's own call example shows, a 2-byte zero-page pointer to read
 * through. Scalar results return in registers and take no memory. Every
 * expression is written so that an assembly programmer evaluates it in the
 * registers, with the carry flag between the two bytes of a word, so no
 * memory temporary is needed beyond the values counted.
 *
 * - The named limit covers the bytes published as homes of the program's
 *   locals, loop counters and parameters, each address once. A named value
 *   kept in a register has no home and simply uses less.
 * - The total limit covers every private byte, compiler temporaries
 *   included. It adds to the named limit only the unnamed values counted by
 *   hand: a record parameter's pointer, an operand held across a call, and
 *   the word that remembers a replaced interrupt handler.
 *
 * Public output cannot tell a named value kept in a register from one whose
 * bytes live on under a temporary's name without a published home, so the
 * named test alone could pass by losing a home. The total test closes that
 * gap: renaming bytes does not remove them, and the total limit leaves room
 * only for the unnamed values listed above. Each derivation gives a layout
 * that reaches both limits, so neither is below what the program truly
 * needs. Limits count zero page and RAM together, since a value may live in
 * either, and they are limits, not exact addresses.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["none", "size", "speed", "balanced"] as const;
const OPTIMIZED = ["size", "speed", "balanced"] as const;
type Mode = (typeof MODES)[number];

/** A five-byte record: two words and a byte. */
const RECT = "struct Rect { left: word; top: word; colour: byte; }";

/** Every program's worker function runs once from `main`. */
function program(body: string): string {
  return `module Game;\n${body}\nfunction main(): void { work(); }`;
}

/** Fill one record from five consecutive input bytes. */
function rect(name: string, at: number): string {
  const hex = (value: number) => `$${value.toString(16).toUpperCase()}`;
  return `let ${name}: Rect = { left: peekw(${hex(at)}), top: peekw(${hex(at + 2)}), colour: peek(${hex(at + 4)}) };`;
}

/** Private bytes of the program's own functions, counted once per address. */
interface Storage {
  readonly zeroPage: number;
  readonly ram: number;
  readonly total: number;
  /** Every counted address, so published homes can be checked against the count. */
  readonly addresses: ReadonlySet<number>;
}

/**
 * True when the storage belongs to a function of the program itself, either
 * directly or as a shared block that one of its functions is a member of.
 */
function ownedByProgram(value: unknown): boolean {
  const owner = profileRecord(value);
  if (owner.kind !== "function") return false;
  if (typeof owner.id !== "string") throw new TypeError("Missing function storage identity");
  if (!owner.id.startsWith("overlay:")) return owner.id.startsWith("src/game.blend::");
  const members: unknown = JSON.parse(owner.id.slice("overlay:".length));
  if (!Array.isArray(members) || !members.every((member) => typeof member === "string"))
    throw new TypeError("Overlay membership must be a JSON array of function identities");
  return members.some((member) => member.startsWith("src/game.blend::"));
}

/**
 * Count every byte address that holds private storage of the program's
 * functions. Shared blocks are counted once, not once per member function.
 */
function privateStorage(artifacts: LibraryArtifacts): Storage {
  expect(artifacts.memory).toMatchObject({ profileId: PROFILE, acmeReconciled: true });
  const zeroPage = new Set<number>();
  const ram = new Set<number>();
  for (const interval of profileRecords(artifacts.memory.intervals)) {
    if (
      interval.addressSpaceId !== "cpu16" ||
      interval.mutability !== "mutable" ||
      (interval.kind !== "sfa" && interval.kind !== "zeroPage") ||
      !ownedByProgram(interval.owner)
    )
      continue;
    const { start, end, size } = interval;
    if (
      typeof start !== "number" ||
      typeof end !== "number" ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      end - start !== size ||
      end <= start
    )
      throw new TypeError("Private storage requires a positive integral interval");
    for (let address = start; address < end; address += 1)
      (interval.kind === "zeroPage" ? zeroPage : ram).add(address);
  }
  return {
    zeroPage: zeroPage.size,
    ram: ram.size,
    total: zeroPage.size + ram.size,
    addresses: new Set([...zeroPage, ...ram]),
  };
}

/** Render a storage count for a failure message, without the address list. */
function describeStorage({ zeroPage, ram, total }: Storage): string {
  return JSON.stringify({ zeroPage, ram, total });
}

/** One published memory home of a named local or parameter. */
interface Home {
  readonly name: string;
  readonly pieces: readonly (readonly [number, number])[];
}

/**
 * Read every memory home the debug information publishes for the program's
 * own locals and parameters. A value kept in registers or folded away has no
 * memory piece; it cannot overlap anything, so it simply has no home here.
 */
function homes(artifacts: LibraryArtifacts, source: string): Home[] {
  const debug = artifacts.debug;
  const sources = profileRecords(debug.sources);
  const spaces = profileRecords(debug.addressSpaces);
  const locations = profileRecords(debug.locations);
  const found: Home[] = [];
  for (const symbol of profileRecords(debug.symbols)) {
    if (symbol.kind !== "local" && symbol.kind !== "parameter") continue;
    const span = profileRecord(profileRecord(symbol.origin).span);
    const file = sources[span.sourceIndex as number];
    if (file === undefined || file.path !== "src/game.blend") continue;
    const text = source.slice(span.startByte as number, span.endByte as number);
    const name = /^(?:let\s+|const\s+)?([A-Za-z_]\w*)/u.exec(text)?.[1];
    if (name === undefined) throw new TypeError(`Unrecognized declaration: ${text}`);
    if (!Array.isArray(symbol.locationIndexes)) throw new TypeError("Missing symbol locations");
    for (const index of symbol.locationIndexes) {
      const location = locations[index as number];
      if (location === undefined) throw new TypeError("Missing debug location");
      const availability = profileRecord(location.availability);
      const pieces: [number, number][] = [];
      if (availability.kind === "available") {
        for (const piece of profileRecords(availability.pieces)) {
          if (piece.kind !== "memory") continue;
          const machine = profileRecord(piece.machine);
          const space = spaces[machine.addressSpaceIndex as number];
          if (space?.id !== "cpu16") continue;
          pieces.push([machine.start as number, machine.end as number]);
        }
      }
      if (pieces.length === 0) continue;
      found.push({ name, pieces });
    }
  }
  return found;
}

/** True when two homes share at least one byte. */
function overlap(left: Home, right: Home): boolean {
  return left.pieces.some(([leftStart, leftEnd]) =>
    right.pieces.some(([rightStart, rightEnd]) => leftStart < rightEnd && rightStart < leftEnd),
  );
}

/** Render homes for a readable failure message. */
function describeHomes(list: readonly Home[]): string {
  return list
    .map((home) => `${home.name}@${home.pieces.map(([s, e]) => `${s}-${e - 1}`).join("+")}`)
    .join(", ");
}

/** Values that are alive together never share a byte, whatever else is shared. */
function expectApart(found: readonly Home[], pairs: readonly (readonly [string, string])[]): void {
  for (const [left, right] of pairs) {
    const leftHomes = found.filter((home) => home.name === left);
    const rightHomes = found.filter((home) => home.name === right);
    for (const a of leftHomes)
      for (const b of rightHomes)
        expect(
          overlap(a, b),
          `${left} and ${right} are alive together: ${describeHomes([a, b])}`,
        ).toBe(false);
  }
}

/** Bytes covered by the given homes, counted once per address. */
function homeBytes(found: readonly Home[]): number {
  const covered = new Set<number>();
  for (const home of found)
    for (const [start, end] of home.pieces)
      for (let address = start; address < end; address += 1) covered.add(address);
  return covered.size;
}

/**
 * Prove that both measurements see the program. In the unoptimized build
 * every named value is kept in memory, so each must have a published home,
 * each home byte must be among the counted private bytes, and the count
 * cannot be empty. Without this, an unreadable artifact would let every
 * limit and every check that values stay apart pass without measuring.
 */
function expectMeasurable(
  artifacts: LibraryArtifacts,
  source: string,
  names: readonly string[],
  homesPerName: Readonly<Record<string, number>> = {},
): void {
  const storage = privateStorage(artifacts);
  expect(storage.total, "private storage is counted").toBeGreaterThan(0);
  const found = homes(artifacts, source);
  for (const name of names)
    expect(
      found.filter((home) => home.name === name).length,
      `published homes of ${name}: ${describeHomes(found)}`,
    ).toBeGreaterThanOrEqual(homesPerName[name] ?? 1);
  for (const home of found)
    for (const [start, end] of home.pieces)
      for (let address = start; address < end; address += 1)
        expect(storage.addresses.has(address), `${home.name} byte ${address} is counted`).toBe(
          true,
        );
}

/**
 * Check the named limit: bytes published as homes of the named values, each
 * address once. Named values without a home in this build are listed in the
 * message, because the total check is what catches bytes kept under another
 * name.
 */
function expectNamedWithin(
  artifacts: LibraryArtifacts,
  source: string,
  names: readonly string[],
  limit: number,
): void {
  const found = homes(artifacts, source);
  const missing = names.filter((name) => !found.some((home) => home.name === name));
  expect(
    homeBytes(found),
    `named homes ${describeHomes(found)}; without a home: ${missing.join(", ") || "none"}; limit ${limit}`,
  ).toBeLessThanOrEqual(limit);
}

/** Check the total limit: every private byte, temporaries included. */
function expectTotalWithin(artifacts: LibraryArtifacts, limit: number): void {
  const storage = privateStorage(artifacts);
  expect(
    storage.total,
    `private bytes ${describeStorage(storage)}, limit ${limit}`,
  ).toBeLessThanOrEqual(limit);
}

/** Build one program once per mode and keep its artifacts for every check of that mode. */
const builds = new Map<string, Promise<LibraryArtifacts>>();
function build(source: string, mode: Mode): Promise<LibraryArtifacts> {
  const key = `${mode}\0${source}`;
  let built = builds.get(key);
  if (built === undefined) {
    built = buildProfileSource(source, PROFILE, mode);
    builds.set(key, built);
  }
  return built;
}

/** One program of the lifetime table, with its two hand-derived limits. */
interface Case {
  readonly name: string;
  readonly source: string;
  /** Bytes for the named values alive at the same moment. */
  readonly namedLimit: number;
  /** Bytes for every value alive at the same moment, named or not. */
  readonly totalLimit: number;
  /** Every named value, each kept in memory by the unoptimized build. */
  readonly names: readonly string[];
  /** Values alive together, which must never share a byte. */
  readonly apart: readonly (readonly [string, string])[];
}

const CASES: readonly Case[] = [
  {
    // Three window rectangles, each filled, used and finished before the next.
    //
    // Alive at the same moment: one record (5 bytes) at a time. Each record's
    // last read comes before the next record's first field is written.
    // Layout: all three records in the same 5 bytes.
    // Every value alive at the peak is named, so both limits are 5 bytes.
    name: "records used one after another",
    names: ["first", "second", "third"],
    source: program(`${RECT}
function work(): void {
  ${rect("first", 0xc000)}
  pokew($C100, first.left + first.top);
  poke($C102, first.colour + 1);
  ${rect("second", 0xc005)}
  pokew($C103, second.left - second.top);
  poke($C105, second.colour + 2);
  ${rect("third", 0xc00a)}
  pokew($C106, third.top - third.left);
  poke($C108, third.colour + 3);
}`),
    namedLimit: 5,
    totalLimit: 5,
    apart: [],
  },
  {
    // Four consecutive loops: byte counter, word counter, byte counter, word counter.
    // Each counter is created by its loop header and finished when its loop ends.
    //
    // Alive at the same moment: one counter at a time, at most a word (2 bytes).
    // The loop bodies add constants to memory in place and need nothing else.
    // Layout: every counter in the same 2 bytes (the byte counters in the first).
    // Every value alive at the peak is a named counter, so both limits are 2 bytes.
    name: "consecutive byte and word loop counters",
    names: ["i", "n", "k", "m"],
    source: program(`function work(): void {
  for (let i: byte = 0; i < 8; i += 1) { poke($C100 + i, peek($C000 + i) + 1); }
  for (let n: word = 0; n < 300; n += 1) { pokew($C110, peekw($C110) + 3); }
  for (let k: byte = 0; k < 8; k += 1) { poke($C108 + k, peek($C008 + k) + k); }
  for (let m: word = 0; m < 260; m += 1) { poke($C112, peek($C112) + 1); }
}`),
    namedLimit: 2,
    totalLimit: 2,
    apart: [],
  },
  {
    // A byte loop, then a record that is filled, used and finished, then a word loop.
    //
    // Alive at the same moment: the byte counter (1), then the record (5), then
    // the word counter (2). Peak 5 bytes.
    // Layout: counter, record and word counter all starting at the same byte.
    // Every value alive at the peak is named, so both limits are 5 bytes.
    name: "loop counters with a record between them",
    names: ["i", "spot", "n"],
    source: program(`${RECT}
function work(): void {
  for (let i: byte = 0; i < 8; i += 1) { poke($C100 + i, peek($C000 + i) + 1); }
  ${rect("spot", 0xc010)}
  pokew($C108, spot.left + spot.top);
  poke($C10A, spot.colour + 1);
  for (let n: word = 0; n < 300; n += 1) { pokew($C110, peekw($C110) + 3); }
}`),
    namedLimit: 5,
    totalLimit: 5,
    apart: [],
  },
  {
    // A path from one point to another needs both points at once; a record
    // before them and one after them are finished on their own.
    //
    // Alive at the same moment: `early` alone (5); then `here` and `there`
    // together (10), since both are read by the same three statements; then
    // `late` alone (5). Peak 10 bytes.
    // Layout: `early`, `here` and `late` in bytes 0-4, `there` in bytes 5-9.
    // Every value alive at the peak is named, so both limits are 10 bytes, and
    // `here` and `there` never share a byte.
    name: "two records alive together beside two that are not",
    names: ["early", "here", "there", "late"],
    source: program(`${RECT}
function work(): void {
  ${rect("early", 0xc000)}
  pokew($C100, early.left + early.top);
  poke($C102, early.colour + 1);
  ${rect("here", 0xc005)}
  ${rect("there", 0xc00a)}
  pokew($C103, there.left - here.left);
  pokew($C105, there.top - here.top);
  poke($C107, there.colour + here.colour);
  ${rect("late", 0xc00f)}
  pokew($C108, late.left + late.top);
  poke($C10A, late.colour + 4);
}`),
    namedLimit: 10,
    totalLimit: 10,
    apart: [["here", "there"]],
  },
  {
    // A value read again after the next one is defined, once for records and
    // once for scalars.
    //
    // Alive at the same moment: `first` and `second` (5 + 5 = 10) until the
    // colour sum; then `speed` and `lives` (2 + 1 = 3). Peak 10 bytes.
    // Layout: `first` in bytes 0-4, `second` in bytes 5-9; `speed` and `lives`
    // in bytes 0-2.
    // Every value alive at the peak is named, so both limits are 10 bytes, and
    // neither pair shares a byte.
    name: "a value used again after the next one is defined",
    names: ["first", "second", "speed", "lives"],
    source: program(`${RECT}
function work(): void {
  ${rect("first", 0xc000)}
  ${rect("second", 0xc005)}
  pokew($C100, second.left + second.top);
  pokew($C102, first.left - first.top);
  poke($C104, first.colour + second.colour);
  let speed: word = peekw($C00A) + 1;
  let lives: byte = peek($C00C) + 2;
  pokew($C105, speed);
  poke($C107, lives);
  pokew($C108, speed + lives);
}`),
    namedLimit: 10,
    totalLimit: 10,
    apart: [
      ["first", "second"],
      ["speed", "lives"],
    ],
  },
  {
    // Differences between neighbouring samples: the previous sample is carried
    // into the next round, and a running word total is carried through all rounds.
    //
    // Alive at the same moment, inside the loop body: the counter `i` (1),
    // `previous` (1, read in this round and the next), `current` (1) and `sum`
    // (2). All four are read by the statements of one round. Peak 5 bytes.
    // Layout: five separate bytes.
    // Every value alive at the peak is named, so both limits are 5 bytes, and
    // no two of the four share a byte.
    name: "a value a loop carries into the next round",
    names: ["previous", "sum", "i", "current"],
    source: program(`function work(): void {
  let previous: byte = peek($C000);
  let sum: word = 0;
  for (let i: byte = 1; i < 8; i += 1) {
    let current: byte = peek($C000 + i);
    poke($C100 + i, current - previous);
    sum = sum + current;
    previous = current;
  }
  pokew($C110, sum);
  poke($C112, previous);
}`),
    namedLimit: 5,
    totalLimit: 5,
    apart: [
      ["previous", "current"],
      ["previous", "sum"],
      ["previous", "i"],
      ["current", "sum"],
      ["current", "i"],
      ["sum", "i"],
    ],
  },
  {
    // A record passed to a function and still needed afterwards.
    //
    // Alive at the same moment, during the second call: `frame` (5, read after
    // the call), `other` (5) and the callee's parameter: its 2-byte address and
    // a 2-byte zero-page pointer to read through. The word result returns in
    // registers. Peak 5 + 5 + 2 + 2 = 14 bytes. An assembly programmer who
    // keeps the address directly in the zero-page pointer needs 12; the limit
    // uses the language's own call example instead of assuming that choice.
    // Layout: `frame`, `other`, parameter and pointer in separate bytes.
    // Named: `frame`, `other` and the parameter `r`, 5 + 5 + 2 = 12 bytes.
    // Total: 14 bytes, adding the pointer, which has no name of its own.
    // `frame` and `other` never share a byte, and the parameter shares none
    // with either record.
    name: "a record passed to a function and needed after the call",
    names: ["r", "frame", "other"],
    source: program(`${RECT}
function spread(r: const Rect): word { return r.left - r.top; }
function work(): void {
  ${rect("frame", 0xc000)}
  pokew($C100, spread(frame));
  ${rect("other", 0xc005)}
  pokew($C102, spread(other));
  pokew($C104, frame.left + other.top);
  poke($C106, frame.colour + other.colour);
}`),
    namedLimit: 12,
    totalLimit: 14,
    apart: [
      ["frame", "other"],
      ["r", "frame"],
      ["r", "other"],
    ],
  },
  {
    // A function called in the middle while the caller's record is alive.
    //
    // Inside `scale`: `v` (2) is finished by `v + v`, so `doubled` (2) can take
    // its bytes; `extra` (1) is alive together with `doubled`. Callee peak 3.
    // In `work`: during the first call `first` (5) is still needed, so 5 + 3 = 8.
    // After it, `gain` (2) and `first` (5) are alive together: 7, and `gain` can
    // take the callee's bytes because the callee has returned. During the second
    // call `second` (5) is read after the call returns: 5 + 3 = 8. Peak 8 bytes.
    // Layout: records in bytes 0-4, the callee's frame and `gain` in bytes 5-7.
    // Every value alive at the peak is named, so both limits are 8 bytes. The
    // callee's values never share a byte with a record that
    // is alive across the call, and `gain` never shares one with `first`.
    name: "a call in the middle whose locals must not touch the caller's",
    names: ["v", "doubled", "extra", "first", "gain", "second"],
    source: program(`${RECT}
function scale(v: word): word {
  let doubled: word = v + v;
  let extra: byte = peek($C020);
  return doubled + extra;
}
function work(): void {
  ${rect("first", 0xc000)}
  let gain: word = scale(first.left);
  pokew($C100, gain + first.top);
  poke($C102, first.colour + 1);
  ${rect("second", 0xc005)}
  pokew($C103, scale(second.top) - second.left);
  poke($C105, second.colour + 2);
}`),
    namedLimit: 8,
    totalLimit: 8,
    apart: [
      ["v", "first"],
      ["doubled", "first"],
      ["extra", "first"],
      ["v", "second"],
      ["doubled", "second"],
      ["extra", "second"],
      ["doubled", "extra"],
      ["gain", "first"],
    ],
  },
];

// Mainline values stay alive while an interrupt handler runs between their
// definition and their use, and a helper is called from both.
//
// Mainline: `held` (2) and `start` (1) are alive from their definitions to
// the end of `work`, through every interrupt that arrives while it waits.
// Its call to `mix` adds the helper's frame: `v` (1) is finished by `v + 5`,
// so `t` (1) can take its byte. Mainline peak 2 + 1 + 1 = 4.
// Handler: a binary expression reads its left operand first, so the word
// read from `$C020` (2) is held while `mix(count)` runs, together with
// `count` (1) and the helper's byte (1): 4. Then `count` and `mark` (2) are
// alive together: 3. Handler peak max(1 + 2 + 1, 1 + 2) = 4.
// The handler can interrupt mainline at any point after installation, so the
// two peaks add: 4 + 4 = 8. Installing the handler keeps the previous handler
// in one 2-byte word of private storage, which the language requires.
// Layout: mainline 4 bytes, handler 4 bytes, saved handler 2 bytes.
// Total: 10 bytes.
// Named: the held operand and the saved handler have no names. Mainline
// keeps 4 named bytes (`held`, `start`, the helper's byte). In the handler
// `count` (1) is alive with the helper's byte (1), then with `mark` (2),
// which can take the helper's byte once the call has returned: 3. Named
// 4 + 3 = 7 bytes.
// No handler value shares a byte with `held` or `start`,
// `count` shares none with the helper, and a helper reached from both
// domains keeps a separate home for each.
const INTERRUPT_SOURCE = program(`import { setIRQ, restoreIRQ } from c64.system;
function mix(v: byte): byte { let t: byte = v + 5; return t + peek($C021); }
interrupt function tick(): void {
  let count: byte = peek($C1F0) + 1;
  let mark: word = peekw($C020) + mix(count);
  pokew($C120, mark);
  poke($C1F0, count);
}
function work(): void {
  setIRQ(&tick);
  let held: word = peekw($C000) + 1;
  let start: byte = peek($C1F0);
  poke($C102, mix(start));
  while (peek($C1F0) - start < 3) { }
  pokew($C100, held);
  poke($C103, start);
  restoreIRQ();
}`);
const INTERRUPT_NAMED_LIMIT = 7;
const INTERRUPT_TOTAL_LIMIT = 10;
/** Named values of the interrupt program; the helper's two have one home per domain. */
const INTERRUPT_NAMES = ["held", "start", "count", "mark", "v", "t"] as const;

/**
 * Functions reached through published call sites, grouped by the root of
 * each call chain, so a helper called from both the handler and mainline is
 * recognized from the debug information alone.
 */
function callRoots(artifacts: LibraryArtifacts, callee: string): Set<string> {
  const functions = profileRecords(artifacts.debug.functions);
  const contexts = profileRecords(artifacts.debug.contexts);
  const roots = new Set<string>();
  const rootOf = (index: number): string => {
    let context = contexts[index];
    while (context !== undefined && context.kind === "call")
      context = contexts[context.parentContextIndex as number];
    return String(functions[context?.functionIndex as number]?.qualifiedName);
  };
  contexts.forEach((context, index) => {
    if (context.kind !== "call") return;
    if (functions[context.functionIndex as number]?.qualifiedName !== callee) return;
    roots.add(rootOf(context.parentContextIndex as number));
  });
  return roots;
}

describe("locals with separate lifetimes", () => {
  for (const { name, names, source, namedLimit, totalLimit, apart } of CASES) {
    it(`should publish measurable homes for ${name}`, async () => {
      expectMeasurable(await build(source, "none"), source, names);
    }, 120_000);
    it.each(OPTIMIZED)(
      `should fit the named values of ${name} in the bytes alive at one moment in %s`,
      async (mode) => {
        expectNamedWithin(await build(source, mode), source, names, namedLimit);
      },
      120_000,
    );
    it.each(OPTIMIZED)(
      `should fit all private storage of ${name} in the bytes alive at one moment in %s`,
      async (mode) => {
        expectTotalWithin(await build(source, mode), totalLimit);
      },
      120_000,
    );
    if (apart.length > 0)
      it.each(MODES)(
        `should keep values alive together apart for ${name} in %s`,
        async (mode) => {
          expectApart(homes(await build(source, mode), source), apart);
        },
        120_000,
      );
  }

  it("should publish measurable homes for the interrupt program", async () => {
    expectMeasurable(await build(INTERRUPT_SOURCE, "none"), INTERRUPT_SOURCE, INTERRUPT_NAMES, {
      v: 2,
      t: 2,
    });
  }, 120_000);

  it.each(OPTIMIZED)(
    "should fit the named mainline and interrupt values in the bytes alive at one moment in %s",
    async (mode) => {
      expectNamedWithin(
        await build(INTERRUPT_SOURCE, mode),
        INTERRUPT_SOURCE,
        INTERRUPT_NAMES,
        INTERRUPT_NAMED_LIMIT,
      );
    },
    120_000,
  );

  it.each(OPTIMIZED)(
    "should fit all private storage of mainline and interrupt code in the bytes alive at one moment in %s",
    async (mode) => {
      expectTotalWithin(await build(INTERRUPT_SOURCE, mode), INTERRUPT_TOTAL_LIMIT);
    },
    120_000,
  );

  it.each(MODES)(
    "should keep every value an interrupt can reach apart from live mainline values in %s",
    async (mode) => {
      const artifacts = await build(INTERRUPT_SOURCE, mode);
      const found = homes(artifacts, INTERRUPT_SOURCE);
      expectApart(found, [
        ["held", "count"],
        ["held", "mark"],
        ["start", "count"],
        ["start", "mark"],
        ["held", "start"],
        ["count", "mark"],
        ["held", "v"],
        ["held", "t"],
        ["start", "v"],
        ["start", "t"],
        ["count", "v"],
        ["count", "t"],
      ]);
      const roots = callRoots(artifacts, "src/game.blend::Game.mix");
      if (roots.has("src/game.blend::Game.tick") && roots.size > 1) {
        // Called from both domains: each helper value needs one home per domain.
        for (const helperValue of ["v", "t"]) {
          const helperHomes = found.filter((home) => home.name === helperValue);
          if (helperHomes.length === 0) continue;
          expect(
            helperHomes.length,
            `${helperValue}: ${describeHomes(helperHomes)}`,
          ).toBeGreaterThanOrEqual(2);
          for (const a of helperHomes)
            for (const b of helperHomes)
              if (a !== b)
                expect(
                  overlap(a, b),
                  `${helperValue} per domain: ${describeHomes(helperHomes)}`,
                ).toBe(false);
        }
      }
    },
    120_000,
  );
});
