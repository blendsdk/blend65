import { createHash } from "node:crypto";
import { expect } from "vitest";
import { isEvidenceRecord } from "../src/artifacts/evidence-validation.js";

/** The published file, memory map and debug evidence of one build. */
export interface DebugBuild {
  readonly prg: Buffer;
  readonly memory: unknown;
  readonly debug: unknown;
}

type Fields = Record<string, unknown>;

/** One named part of the address space; `end` is the first address behind it. */
interface Part {
  readonly id: string;
  readonly start: number;
  readonly end: number;
}

/** The code that gives the machine back to BASIC. */
const RESTORATION = "code.startup.restore";

/** Bytes of the jump that a build no longer needs once the code it goes to stands behind it. */
const JUMP = 3;

/** One evidence record. */
function fields(value: unknown): Fields {
  if (!isEvidenceRecord(value)) throw new TypeError("Expected an evidence record");
  return value;
}

/** One evidence list of records. */
function rows(value: unknown): Fields[] {
  if (!Array.isArray(value)) throw new TypeError("Expected an evidence list");
  return value.map(fields);
}

/** One address or index. */
function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new TypeError("Expected an address or index");
  return value;
}

/** The two bytes of an address, low byte first. */
const word = (address: number): readonly number[] => [address & 255, address >>> 8];

/** Bytes of a documented 6502 instruction. */
function instructionLength(opcode: number): 1 | 2 | 3 {
  const column = opcode & 15;
  if (opcode === 0x20 || column >= 12 || (opcode & 31) === 25) return 3;
  return column === 8 || column === 10 || [0x00, 0x40, 0x60].includes(opcode) ? 1 : 2;
}

/** The parts that stand in the file, in order and without a gap, and all other parts. */
function parts({ prg, memory }: DebugBuild): { readonly loaded: Part[]; readonly others: Part[] } {
  const first = prg.readUInt16LE(0);
  const last = first + prg.length - 2;
  const all = rows(fields(memory).intervals)
    .filter(({ addressSpaceId }) => addressSpaceId === "cpu16")
    .map(({ id, start, end }) => ({ id: String(id), start: count(start), end: count(end) }))
    .sort((left, right) => left.start - right.start || left.end - right.end);
  const isLoaded = ({ start, end }: Part) => first <= start && start < end && end <= last;
  const loaded = all.filter(isLoaded);
  // Together the parts have to be the whole file; a wrong address could otherwise hide between them.
  expect([first, ...loaded.map(({ end }) => end)]).toEqual([
    ...loaded.map(({ start }) => start),
    last,
  ]);
  expect(new Set(loaded.map(({ id }) => id)).size, "every part has its own name").toBe(
    loaded.length,
  );
  return { loaded, others: all.filter((part) => !isLoaded(part)) };
}

/**
 * Require that the debug evidence of a build placed once more has followed its code.
 *
 * Such a build is another one with its parts in a new order, so that `main` runs straight on into
 * the code that gives the machine back, without the jump that went there. The complete expected
 * evidence is worked out from the other build: every address goes to the new place its part has in
 * the published memory map, the range of the jump is gone, and everything else, positions in the
 * source included, stays as it was. The bytes of every instruction are compared as well, those of the
 * start-up and restoration code included, so that a memory map and debug evidence that are wrong in
 * the same way do not pass.
 * @param actual The build that was placed once more.
 * @param reference The same build at its first place, which still has the jump.
 * @example expectDebugFollowsMove(placedAgain, direct);
 */
export function expectDebugFollowsMove(actual: DebugBuild, reference: DebugBuild): void {
  const [before, after] = [parts(reference), parts(actual)];
  const ids = (list: readonly Part[]) => list.map(({ id }) => id).sort();
  expect(ids(after.loaded)).toEqual(ids(before.loaded));
  expect(after.others).toEqual(before.others);
  const places = new Map(after.loaded.map((part) => [part.id, part]));
  const slice = ({ prg }: DebugBuild, start: number, end: number) => {
    const offset = 2 - prg.readUInt16LE(0);
    return [...prg.subarray(start + offset, end + offset)];
  };

  // One part has lost the three bytes at its end, and those were the jump to the restoration.
  const size = ({ start, end }: Part) => end - start;
  const resized = before.loaded.filter((part) => size(places.get(part.id)!) !== size(part));
  expect(resized, "one part has another size").toHaveLength(1);
  const jumping = resized[0]!;
  const ending = places.get(jumping.id)!;
  const jump = jumping.end - JUMP;
  expect(size(ending)).toBe(size(jumping) - JUMP);
  const restoration = before.loaded.find(({ id }) => id === RESTORATION)!;
  expect(slice(reference, jump, jumping.end)).toEqual([0x4c, ...word(restoration.start)]);
  expect(places.get(RESTORATION)!.start, "main runs on into the restoration").toBe(ending.end);

  /** The new address of a byte; memory outside the file has stayed where it was. */
  const moved = (address: number) => {
    const part = before.loaded.find(({ start, end }) => start <= address && address < end);
    return part === undefined ? address : places.get(part.id)!.start + address - part.start;
  };
  /** The same machine range at its new place. */
  const follow = (machine: Fields) => {
    const [start, end] = [count(machine.start), count(machine.end)];
    const at = moved(start);
    expect(moved(end - 1) - at, "a range lies in one part").toBe(end - 1 - start);
    return { ...machine, start: at, end: at + end - start };
  };

  const old = fields(reference.debug);
  const now = fields(actual.debug);
  const ranges = rows(old.ranges)
    .map((range, index) => ({ range, index, machine: fields(range.machine) }))
    .filter(({ machine }) => machine.start !== jump || machine.end !== jumping.end)
    .map(({ range, index, machine }) => ({ range, index, machine, place: follow(machine) }))
    .sort((left, right) => left.place.start - right.place.start);
  expect(ranges, "only the range of the jump is gone").toHaveLength(rows(old.ranges).length - 1);
  for (const { machine, place } of ranges) {
    const bytes = slice(reference, count(machine.start), count(machine.end));
    const expected: number[] = [];
    while (expected.length < bytes.length) {
      const [opcode, low, high] = bytes.slice(expected.length);
      const length = instructionLength(opcode!);
      expected.push(opcode!);
      if (length === 2) expected.push(low!);
      if (length === 3) expected.push(...word(moved(low! | (high! << 8))));
    }
    expect(slice(actual, place.start, place.end)).toEqual(expected);
  }

  const indexes = new Map(ranges.map(({ index }, at) => [index, at]));
  const renumber = (value: unknown) => {
    if (!Array.isArray(value)) throw new TypeError("Expected range indexes");
    return value
      .flatMap((index) => indexes.get(count(index)) ?? [])
      .sort((left, right) => left - right);
  };
  const symbols = rows(old.symbols);
  const located = (location: Fields) => {
    const availability = fields(location.availability);
    if (availability.kind === "available")
      return {
        ...availability,
        pieces: rows(availability.pieces).map((piece) =>
          piece.kind === "memory" ? { ...piece, machine: follow(fields(piece.machine)) } : piece,
        ),
      };
    // The value of a function is its address, low byte first.
    if (symbols[count(location.symbolIndex)]!.kind !== "function") return availability;
    const address = Buffer.from(String(availability.bytesHex), "hex").readUInt16LE(0);
    return { ...availability, bytesHex: Buffer.from(word(moved(address))).toString("hex") };
  };
  expect(now).toEqual({
    ...old,
    optimization: now.optimization,
    primaryArtifact: {
      ...fields(old.primaryArtifact),
      sha256: createHash("sha256").update(actual.prg).digest("hex"),
    },
    ranges: ranges.map(({ range, place }) => ({ ...range, machine: place })),
    functions: rows(old.functions).map((fn) => ({
      ...fn,
      rangeIndexes: renumber(fn.rangeIndexes),
      entryVariants: rows(fn.entryVariants).map((variant) => ({
        ...variant,
        rangeIndexes: renumber(variant.rangeIndexes),
      })),
    })),
    locations: rows(old.locations).map((location) => ({
      ...location,
      liveRangeIndexes: renumber(location.liveRangeIndexes),
      availability: located(location),
    })),
  });
}
