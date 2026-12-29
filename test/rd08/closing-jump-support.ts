import { expect } from "vitest";
import { profileRecord, profileRecords } from "../rd05/profile-fixture.js";
import { instructions } from "./instruction-walk-support.js";

/** The published file, memory map and costs of one build. */
interface Build {
  readonly prg: Buffer;
  readonly memory: Record<string, unknown>;
  readonly costs: Record<string, unknown>;
}

/** One named part of the address space; `end` is the first address behind it. */
interface Part {
  readonly id: string;
  readonly start: number;
  readonly end: number;
}

const RESTORATION = "code.startup.restore";

/** JMP, JMP through a pointer, RTI and RTS: behind these the code does not run on. */
const LEAVES: ReadonlySet<number> = new Set([0x4c, 0x6c, 0x40, 0x60]);

/** The parts that stand in the file, in order and without a gap, and all other parts. */
function parts({ prg, memory }: Build): { readonly loaded: Part[]; readonly others: Part[] } {
  const first = prg.readUInt16LE(0);
  const last = first + prg.length - 2;
  const all = profileRecords(memory.intervals)
    .filter(({ addressSpaceId }) => addressSpaceId === "cpu16")
    .map(({ id, start, end }) => ({ id: String(id), start: Number(start), end: Number(end) }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const isLoaded = ({ start, end }: Part) => first <= start && start < end && end <= last;
  const loaded = all.filter(isLoaded);
  // Together the parts have to be the whole file; otherwise a difference could hide between them.
  expect([first, ...loaded.map(({ end }) => end)]).toEqual([
    ...loaded.map(({ start }) => start),
    last,
  ]);
  return { loaded, others: all.filter((part) => !isLoaded(part)) };
}

/** Zero-page bytes the program needs. */
function zeroPage({ costs }: Build): number {
  const rows = profileRecords(profileRecord(costs.totals).resources);
  const [row, ...more] = rows.filter(({ kind, id }) => kind === "standard" && id === "zeroPage");
  expect(more).toEqual([]);
  if (typeof row?.value !== "number") throw new TypeError("Missing zero-page cost");
  return row.value;
}

/** Best and worst cycles of each path through the program; `undefined` when the time is unknown. */
function pathTimes({ costs }: Build): Map<string, readonly [number, number] | undefined> {
  const times = new Map<string, readonly [number, number] | undefined>();
  for (const { pathId, cycles } of profileRecords(profileRecord(costs.totals).pathCycles)) {
    const { kind, value, minimum = value, maximum = value } = profileRecord(cycles);
    if (kind === "unknown") times.set(String(pathId), undefined);
    else if (typeof minimum === "number" && typeof maximum === "number")
      times.set(String(pathId), [minimum, maximum]);
    else throw new TypeError(`Unexpected cycle cost of ${String(pathId)}`);
  }
  return times;
}

/** Require that no path is slower than in the reference, and that a time known there stays known. */
function expectNoSlowerPath(actual: Build, reference: Build): void {
  const [times, limits] = [pathTimes(actual), pathTimes(reference)];
  expect(limits.size).toBeGreaterThan(0);
  expect([...times.keys()].sort()).toEqual([...limits.keys()].sort());
  for (const [path, limit] of limits) {
    if (limit === undefined) continue;
    const time = times.get(path);
    expect(time, `the time of ${path} stays known`).toBeDefined();
    expect(time![0], `best cycles of ${path}`).toBeLessThanOrEqual(limit[0]);
    expect(time![1], `worst cycles of ${path}`).toBeLessThanOrEqual(limit[1]);
  }
}

/**
 * Require that a build is exactly another one without the jump that ends its `main`.
 *
 * That jump goes to the code that gives the machine back to BASIC. Directly behind `main` that code
 * needs no jump, so parts of the program may stand in another order. The complete expected file is
 * worked out here from the reference: the same parts without those three bytes, at their new places,
 * with every address into a moved part following it. The code that gives the machine back has to
 * start exactly where `main` now ends; anywhere else `main` would run into other code. Any other part
 * that runs on into the next one keeps that neighbour. All other memory stays where it is, the build
 * needs no more zero page, and no path takes more cycles.
 * @param actual The build under test.
 * @param reference The build that still has the jump.
 * @example expectOnlyClosingJumpGone(balanced, none);
 */
export function expectOnlyClosingJumpGone(actual: Build, reference: Build): void {
  const [before, after] = [parts(reference), parts(actual)];
  const ids = (list: readonly Part[]) => list.map(({ id }) => id).sort();
  expect(ids(after.loaded)).toEqual(ids(before.loaded));
  expect(after.others).toEqual(before.others);
  expect(zeroPage(actual)).toBeLessThanOrEqual(zeroPage(reference));
  expectNoSlowerPath(actual, reference);

  expect(new Set(ids(before.loaded)).size, "every part has its own name").toBe(
    before.loaded.length,
  );
  const places = new Map(after.loaded.map((part) => [part.id, part.start]));
  const moved = (address: number) => {
    const part = before.loaded.find(({ start, end }) => start <= address && address < end);
    return part === undefined ? address : places.get(part.id)! + address - part.start;
  };
  const restoration = before.loaded.find(({ id }) => id === RESTORATION)!.start;
  const code = instructions(reference);
  const word = (bytes: readonly number[]) => bytes[1]! | (bytes[2]! << 8);
  const closing = code.filter(
    ({ at, bytes }) =>
      bytes[0] === 0x4c &&
      word(bytes) === restoration &&
      before.loaded.some(({ end }) => end === at + 3),
  );
  expect(closing, "one function ends by jumping to the restoration").toHaveLength(1);
  // Without its jump that function has to run straight on into the restoration.
  const jumping = before.loaded.find(({ end }) => end === closing[0]!.at + 3)!;
  const ending = after.loaded.find(({ id }) => id === jumping.id)!;
  expect(ending.end - ending.start).toBe(jumping.end - jumping.start - 3);
  expect(places.get(RESTORATION), `the restoration directly follows ${ending.id}`).toBe(ending.end);
  // Other code that runs on into the next part, such as start-up into main, keeps that neighbour.
  const behind = (list: readonly Part[], id: string) =>
    list[list.findIndex((part) => part.id === id) + 1]?.id;
  for (const { id, end } of before.loaded) {
    const last = code.find(({ at, bytes }) => at + bytes.length === end);
    if (last === undefined || LEAVES.has(last.bytes[0]!)) continue;
    expect(behind(after.loaded, id), `the part behind ${id}`).toBe(behind(before.loaded, id));
  }

  const load = reference.prg.readUInt16LE(0);
  const expected = Buffer.alloc(reference.prg.length - 3);
  const put = (address: number, bytes: readonly number[]) =>
    bytes.forEach((byte, offset) => expected.writeUInt8(byte, 2 + address - load + offset));
  expected.writeUInt16LE(load, 0);
  const decoded = new Set(code.flatMap(({ at, bytes }) => bytes.map((_, offset) => at + offset)));
  for (let at = load; at < load + reference.prg.length - 2; at++)
    if (!decoded.has(at)) put(moved(at), [reference.prg[2 + at - load]!]);
  for (const { at, bytes } of code) {
    if (at === closing[0]!.at) continue;
    const to = bytes.length === 3 ? moved(word(bytes)) : undefined;
    put(moved(at), to === undefined ? bytes : [bytes[0]!, to & 0xff, to >> 8]);
  }
  expect(actual.prg).toEqual(expected);
}
