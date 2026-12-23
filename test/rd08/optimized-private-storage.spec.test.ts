import { describe, expect, it } from "vitest";
import { buildProfileSource, profileRecord, profileRecords } from "../rd05/profile-fixture.js";
import type { LibraryArtifacts } from "../rd05/source-library-fixture.js";

/**
 * An optimized build starts from the same values as the unoptimized one, so
 * it never needs more private memory to hold them. What may change is where
 * they live. Each goal promises something different:
 *
 * - `balanced` may not be worse than the unoptimized build in any measure.
 *   Zero-page use and RAM use are separate measures, so each one, on its
 *   own, is at most that of the unoptimized build.
 * - `size` puts program bytes first and `speed` puts cycles first. Moving a
 *   value from RAM to zero page makes every access shorter and faster, so
 *   trading RAM for zero page is what these goals are for, and it leaves the
 *   total unchanged. Spending an extra zero-page byte is also a legitimate
 *   trade when it pays for itself in the goal's own first measure: fewer
 *   program bytes for `size`, a faster worst case for `speed`. So RAM is at
 *   most that of the unoptimized build, and the total is too, unless the
 *   goal's first measure strictly improved. Cycles that cannot be compared
 *   never count as an improvement.
 *
 * The six programs cover locals alive across calls, word arithmetic, an
 * array read through a computed index, records passed by reference, calls
 * nested inside calls, and functions called one after another. In each, every value is stored once by the
 * unoptimized build and none needs to be recomputed, so the only trade
 * open to an optimized build is the one described above.
 *
 * Private storage counts every byte address that the program's own
 * functions use for parameters, locals and temporaries, once per address.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const OPTIMIZED = ["size", "speed", "balanced"] as const;
type Mode = "none" | (typeof OPTIMIZED)[number];

interface Storage {
  readonly zeroPage: number;
  readonly ram: number;
  readonly total: number;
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

/** Count private bytes once per address, split by zero page and RAM. */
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
  return { zeroPage: zeroPage.size, ram: ram.size, total: zeroPage.size + ram.size };
}

/** Published program bytes of one build. */
function programBytes(artifacts: LibraryArtifacts): number {
  const value = profileRecord(artifacts.costs.totals).programBytes;
  if (typeof value !== "number") throw new TypeError("Missing published program bytes");
  return value;
}

/**
 * Worst-case cycles of every published path, worst first, or undefined when
 * any path's cycles are unknown.
 */
function worstCycles(artifacts: LibraryArtifacts): Map<string, number> | undefined {
  const paths = profileRecords(profileRecord(artifacts.costs.totals).pathCycles);
  const result = new Map<string, number>();
  for (const path of paths) {
    const cycles = profileRecord(path.cycles);
    if (cycles.kind === "exact" && typeof cycles.value === "number")
      result.set(String(path.pathId), cycles.value);
    else if (cycles.kind === "range" && typeof cycles.maximum === "number")
      result.set(String(path.pathId), cycles.maximum);
    else return undefined;
  }
  return result;
}

/**
 * True only when the speed goal's first measure is strictly better: the same
 * paths, compared worst first, with the first difference in favour of the
 * optimized build.
 */
function fasterWorstCase(selected: LibraryArtifacts, baseline: LibraryArtifacts): boolean {
  const mine = worstCycles(selected);
  const theirs = worstCycles(baseline);
  if (mine === undefined || theirs === undefined || mine.size !== theirs.size) return false;
  if ([...theirs.keys()].some((path) => !mine.has(path))) return false;
  const order = (map: Map<string, number>) => [...map.values()].sort((a, b) => b - a);
  const [left, right] = [order(mine), order(theirs)];
  for (let index = 0; index < left.length; index += 1)
    if (left[index] !== right[index]) return left[index]! < right[index]!;
  return false;
}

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

function program(body: string): string {
  return `module Game;\n${body}\nfunction main(): void { work(); }`;
}

const PROGRAMS: readonly { readonly name: string; readonly source: string }[] = [
  {
    // A byte and a word alive across two calls. Both must survive the calls,
    // which have no storage of their own; moving them to zero page is the only
    // trade on offer.
    name: "locals alive across calls",
    source: program(`function note(): void { poke($C1FF, peek($C1FF) + 1); }
function work(): void {
  let lives: byte = peek($C000) + 1;
  let score: word = peekw($C001) + 250;
  note();
  poke($C100, lives);
  pokew($C101, score);
  note();
  poke($C103, lives + 3);
}`),
  },
  {
    // Word arithmetic with four word locals, two of them finished early. A
    // word shift and subtraction are done a byte at a time with the carry, so
    // no extra storage helps either goal beyond holding the words in zero page.
    name: "word arithmetic",
    source: program(`function work(): void {
  let x: word = peekw($C000);
  let y: word = peekw($C002);
  let total: word = x + y;
  let shifted: word = total - (y << 1);
  pokew($C100, shifted);
  pokew($C102, total & x);
  pokew($C104, (x | y) >> 2);
}`),
  },
  {
    // An eight-byte table filled in a loop and read through a computed index
    // and a reversed index. The table and the counters are the whole need.
    name: "an array read through an index",
    source: program(`function work(): void {
  let table: byte[8];
  for (let i: byte = 0; i < 8; i += 1) { table[i] = peek($C000 + i) + i; }
  let pick: byte = peek($C010) & 7;
  poke($C100, table[pick]);
  for (let j: byte = 0; j < 8; j += 1) { poke($C101 + j, table[7 - j]); }
}`),
  },
  {
    // A record changed twice through a reference parameter, then copied. The
    // callee's parameter and its zero-page pointer are the only extra need,
    // and a goal may keep the parameter in the pointer itself.
    name: "records passed by reference",
    source: program(`struct Rect { left: word; top: word; colour: byte; }
function grow(r: Rect): void { r.left = r.left + 1; r.top = r.top + 2; }
function work(): void {
  let box: Rect = { left: peekw($C000), top: peekw($C002), colour: peek($C004) };
  grow(box);
  grow(box);
  pokew($C100, box.left);
  pokew($C102, box.top);
  poke($C104, box.colour);
  let copy: Rect = box;
  copy.colour = copy.colour + 9;
  poke($C105, copy.colour + box.colour);
}`),
  },
  {
    // Calls nested inside calls, with one result held while another call runs.
    // Each frame is one or two bytes; a goal may inline or move them, never
    // needs more of them.
    name: "nested calls",
    source: program(`function inner(v: byte): byte { let t: byte = v + 1; return t + t; }
function outer(v: byte): byte { let s: byte = inner(v) + 3; return inner(s); }
function work(): void {
  poke($C100, outer(peek($C000)));
  poke($C101, outer(peek($C001)) + inner(peek($C002)));
}`),
  },
  {
    // Three functions called one after another, each with a byte and a word.
    // They are never active together, so their frames can share one block;
    // a goal that moves some of them to zero page can share those bytes too.
    name: "functions called one after another",
    source: program(`function readInput(): void {
  let keys: byte = peek($C000) + 1;
  let delay: word = peekw($C001) + 2;
  poke($C100, keys);
  pokew($C101, delay + keys);
}
function moveShip(): void {
  let speed: word = peekw($C003) << 1;
  let turn: byte = peek($C005) + 3;
  pokew($C103, speed);
  poke($C105, turn);
  pokew($C106, speed + turn);
}
function drawScore(): void {
  let score: word = peekw($C006) + 100;
  let digit: byte = peek($C008) & 15;
  pokew($C108, score);
  poke($C10A, digit + 48);
}
function work(): void { readInput(); moveShip(); drawScore(); }`),
  },
];

describe("optimized private storage against the unoptimized build", () => {
  for (const { name, source } of PROGRAMS) {
    it.each(OPTIMIZED)(
      `should use no more private storage for ${name} than the unoptimized build in %s`,
      async (mode) => {
        const [baseline, selected] = await Promise.all([
          build(source, "none"),
          build(source, mode),
        ]);
        const before = privateStorage(baseline);
        const after = privateStorage(selected);
        const report = `${mode} ${JSON.stringify(after)} against none ${JSON.stringify(before)}`;
        // Every program keeps values in memory without optimization, so an empty
        // count means the storage evidence was not read, not that it is small.
        expect(before.total, `unoptimized private storage is counted: ${report}`).toBeGreaterThan(
          0,
        );
        expect(after.ram, `RAM: ${report}`).toBeLessThanOrEqual(before.ram);
        if (mode === "balanced") {
          expect(after.zeroPage, `zero page: ${report}`).toBeLessThanOrEqual(before.zeroPage);
          return;
        }
        const improved =
          mode === "size"
            ? programBytes(selected) < programBytes(baseline)
            : fasterWorstCase(selected, baseline);
        if (!improved)
          expect(
            after.total,
            `total without a gain in the goal's first measure: ${report}`,
          ).toBeLessThanOrEqual(before.total);
      },
      120_000,
    );
  }
});
