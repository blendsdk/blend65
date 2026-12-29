import { describe, expect, it } from "vitest";
import { buildProfileSource, profileRecord, profileRecords } from "../rd05/profile-fixture.js";
import type { LibraryArtifacts } from "../rd05/source-library-fixture.js";

/**
 * Taking a local's address does not pin its home for the rest of the
 * function. The address is a borrow that lasts only as long as the local,
 * and every use through it keeps the local alive up to that use. Once the
 * last use is done, nothing can observe the bytes again. So two locals whose
 * addresses are each used up before the next local is defined can share one
 * home, exactly as an assembly programmer reuses a scratch byte. When the
 * address of the first is kept in a word and read after the second is
 * defined, both are alive together and must stay apart.
 *
 * The language permits this sharing inside one function ("block-scoped
 * locals with non-overlapping lifetimes may share frame memory", and SFA
 * "may reuse the same home" once the source lifetime and every borrow end)
 * but does not require it. The one-home expectation and the limits below are
 * therefore the project's expert bar, not a rule of the language.
 *
 * Published debug homes must agree with the sharing: when two locals use
 * the same byte, the code ranges the debug information marks them live in
 * must never meet, or a debugger would claim both values at once.
 *
 * Two limits, both derived from the values alive at the same moment:
 * - named: bytes published as homes of the two locals, each address once. A
 *   local kept in a register has no home and simply uses less;
 * - total: every private byte, temporaries included.
 * Public output cannot tell a value kept in a register from one whose bytes
 * live on under a temporary's name without a published home, so the named
 * test alone could pass by losing a home. The total test closes that gap,
 * because renaming bytes does not remove them.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["none", "size", "speed", "balanced"] as const;
const OPTIMIZED = ["size", "speed", "balanced"] as const;
type Mode = (typeof MODES)[number];

/** Every program's worker function runs once from `main`. */
function program(body: string): string {
  return `module Game;\n${body}\nfunction main(): void { work(); }`;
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

/** One published memory home of a named local, with the code ranges it is live in. */
interface Home {
  readonly name: string;
  readonly pieces: readonly (readonly [number, number])[];
  readonly liveRanges: readonly number[];
}

/**
 * Read every memory home the debug information publishes for the program's
 * own locals. A value kept in registers or folded away has no memory piece;
 * it cannot overlap anything, so it simply has no home here.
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
      found.push({
        name,
        pieces,
        liveRanges: Array.isArray(location.liveRangeIndexes)
          ? (location.liveRangeIndexes as number[])
          : [],
      });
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

/** Bytes covered by the given homes, counted once per address. */
function homeBytes(found: readonly Home[]): number {
  const covered = new Set<number>();
  for (const home of found)
    for (const [start, end] of home.pieces)
      for (let address = start; address < end; address += 1) covered.add(address);
  return covered.size;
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

/**
 * Prove that both measurements see the program. In the unoptimized build
 * every local is kept in memory, so each must have a published home, each
 * home byte must be among the counted private bytes, and the count cannot be
 * empty. Without this, an unreadable artifact would let every limit and
 * every check that values stay apart pass without measuring.
 */
function expectMeasurable(
  artifacts: LibraryArtifacts,
  source: string,
  names: readonly string[],
): void {
  const storage = privateStorage(artifacts);
  expect(storage.total, "private storage is counted").toBeGreaterThan(0);
  const found = homes(artifacts, source);
  for (const name of names)
    expect(
      found.some((home) => home.name === name),
      `published home of ${name}: ${describeHomes(found)}`,
    ).toBe(true);
  for (const home of found)
    for (const [start, end] of home.pieces)
      for (let address = start; address < end; address += 1)
        expect(storage.addresses.has(address), `${home.name} byte ${address} is counted`).toBe(
          true,
        );
}

// Two byte locals, each read back once through its own address right after it is
// computed. The first is finished before the second is defined.
//
// Alive at the same moment: `first` (1 byte) until its address is read back, then
// `second` (1 byte). Peak 1 byte. Both values are named and nothing else needs
// memory, so the named and the total limit are both 1 byte.
// Layout: both in one byte. The assembly programmer writes
//   lda $C000 / clc / adc #1 / sta home / lda home / sta $C100
//   lda $C001 / clc / adc #2 / sta home / lda home / sta $C101
const SHARED_ADDRESSES = program(`function work(): void {
  let first: byte = peek($C000) + 1;
  poke($C100, peek(&first));
  let second: byte = peek($C001) + 2;
  poke($C101, peek(&second));
}`);
const SHARED_NAMES = ["first", "second"] as const;
const SHARED_NAMED_LIMIT = 1;
const SHARED_TOTAL_LIMIT = 1;

// The same two locals, but the address of the first is kept in a word and read
// only after the second is defined, so both are alive together.
const STORED_ADDRESS = program(`function work(): void {
  let first: byte = peek($C000) + 1;
  let where: word = &first;
  let second: byte = peek($C001) + 2;
  poke($C101, peek(&second));
  poke($C100, peek(where));
}`);

describe("locals whose address is used", () => {
  it("should publish measurable homes for both address programs", async () => {
    expectMeasurable(await build(SHARED_ADDRESSES, "none"), SHARED_ADDRESSES, SHARED_NAMES);
    expectMeasurable(await build(STORED_ADDRESS, "none"), STORED_ADDRESS, [
      "first",
      "where",
      "second",
    ]);
  }, 120_000);

  it.each(MODES)(
    "should give two address-formed locals that are never alive together one home in %s",
    async (mode) => {
      const found = homes(await build(SHARED_ADDRESSES, mode), SHARED_ADDRESSES);
      const first = found.filter((home) => home.name === "first");
      const second = found.filter((home) => home.name === "second");
      for (const a of first)
        for (const b of second)
          expect(a.pieces, `one shared home: ${describeHomes([a, b])}`).toEqual(b.pieces);
    },
    120_000,
  );

  it.each(MODES)(
    "should never publish two locals live in the same code while they share a byte in %s",
    async (mode) => {
      const found = homes(await build(SHARED_ADDRESSES, mode), SHARED_ADDRESSES);
      for (const a of found)
        for (const b of found)
          if (a.name < b.name && overlap(a, b))
            expect(
              a.liveRanges.filter((range) => b.liveRanges.includes(range)),
              `${describeHomes([a, b])} are both live in these code ranges`,
            ).toEqual([]);
    },
    120_000,
  );

  it.each(OPTIMIZED)(
    "should fit the named address-formed locals in one byte in %s",
    async (mode) => {
      const found = homes(await build(SHARED_ADDRESSES, mode), SHARED_ADDRESSES);
      const missing = SHARED_NAMES.filter((name) => !found.some((home) => home.name === name));
      expect(
        homeBytes(found),
        `named homes ${describeHomes(found)}; without a home: ${missing.join(", ") || "none"}`,
      ).toBeLessThanOrEqual(SHARED_NAMED_LIMIT);
    },
    120_000,
  );

  it.each(OPTIMIZED)(
    "should fit all private storage of the address-formed locals in one byte in %s",
    async (mode) => {
      const { zeroPage, ram, total } = privateStorage(await build(SHARED_ADDRESSES, mode));
      expect(
        total,
        `private bytes ${JSON.stringify({ zeroPage, ram, total })}`,
      ).toBeLessThanOrEqual(SHARED_TOTAL_LIMIT);
    },
    120_000,
  );

  it.each(MODES)(
    "should keep a local whose stored address is read later apart from the next local in %s",
    async (mode) => {
      const found = homes(await build(STORED_ADDRESS, mode), STORED_ADDRESS);
      for (const [left, right] of [
        ["first", "second"],
        ["first", "where"],
        ["second", "where"],
      ] as const)
        for (const a of found.filter((home) => home.name === left))
          for (const b of found.filter((home) => home.name === right))
            expect(
              overlap(a, b),
              `${left} and ${right} are alive together: ${describeHomes([a, b])}`,
            ).toBe(false);
    },
    120_000,
  );
});
