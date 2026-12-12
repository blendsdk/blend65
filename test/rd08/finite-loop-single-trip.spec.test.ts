import { describe, expect, it } from "vitest";
import { buildProfileSource, profileRecord, profileRecords } from "../rd05/profile-fixture.js";
import {
  libraryEntry,
  libraryGlobalAddress,
  libraryStartup,
} from "../rd05/source-library-fixture.js";
import { isIndirectYStore, namedRoutine } from "./word-update-support.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const SOURCE_ID = "src/game.blend";
const WORK = `${SOURCE_ID}::Game.work`;

const destinations = [
  {
    name: "byte array",
    types: "",
    declaration: "let rows: byte[8] = [;0];",
    target: "rows",
    extent: 8,
    displacement: 0,
  },
  {
    name: "displaced struct member",
    types: "struct Sheet { pad: byte[9]; row: byte[8]; }",
    declaration: "let sheet: Sheet;",
    target: "sheet.row",
    extent: 17,
    displacement: 9,
  },
] as const;

/** Find the end of the machine ranges owned by the entry that executes the work. */
function workEnd(debug: Record<string, unknown>, entry: number): number {
  const work = profileRecords(debug.functions).find(({ qualifiedName }) => qualifiedName === WORK);
  const ranges = debug.ranges;
  if (!work || !Array.isArray(ranges)) throw new Error(`Missing debug ranges for ${WORK}`);

  for (const { rangeIndexes } of profileRecords(work.entryVariants)) {
    if (!Array.isArray(rangeIndexes)) throw new Error(`Missing range indexes for ${WORK}`);
    const machineRanges = rangeIndexes.map((index: unknown) => {
      if (typeof index !== "number" || !Number.isInteger(index) || index < 0) {
        throw new Error(`Invalid range index for ${WORK}`);
      }
      const { start, end } = profileRecord(profileRecord(ranges[index]).machine);
      if (typeof start !== "number" || typeof end !== "number" || end <= start) {
        throw new Error(`Invalid machine range for ${WORK}`);
      }
      return { start, end };
    });
    if (machineRanges.some(({ start }) => start === entry)) {
      return Math.max(...machineRanges.map(({ end }) => end));
    }
  }
  throw new Error(`No machine range starts at the entry for ${WORK}`);
}

describe.each(["size"] as const)("single-trip work bytes with %s", (optimization) => {
  it.each(destinations)("directly stores at the placed $name", async (destination) => {
    const source = `module Game;
${destination.types}
${destination.declaration}
function work(): void {
  for (let i: word = 0; i < 1; i += 1) { ${destination.target}[i] = 7; }
}
function main(): void { work(); }`;
    const artifacts = await buildProfileSource(source, PROFILE, optimization);
    const home = libraryGlobalAddress(
      artifacts,
      source,
      destination.declaration,
      destination.extent,
      SOURCE_ID,
    );
    const address = home + destination.displacement;
    const entry = libraryEntry(artifacts, WORK);
    const end = workEnd(artifacts.debug, entry);
    const restore = libraryStartup(artifacts, "startup.restore");
    const offset = 2 + entry - artifacts.prg.readUInt16LE(0);
    const length = end - entry;
    expect(offset).toBeGreaterThanOrEqual(2);
    expect(offset + length).toBeLessThanOrEqual(artifacts.prg.length);

    // Element zero needs only an immediate load and an absolute store. Neither a counter
    // nor an indexed store contributes to the work of writing this known byte.
    const expected = [0xa9, 7, 0x8d, address & 0xff, address >> 8];
    expect(Array.from(artifacts.prg.subarray(offset, offset + length))).toEqual(
      length === expected.length ? expected : [...expected, 0x60],
    );
    if (length === expected.length) {
      // Omitting RTS is only valid when the next byte belongs to the restoration code.
      expect(end).toBe(restore);
    }
  });
});

describe("balanced single-trip work", () => {
  it.each(destinations)(
    "retains the canonical loaded pointer store for $name",
    async (destination) => {
      const source = `module Game;
${destination.types}
${destination.declaration}
function work(): void {
  for (let i: word = 0; i < 1; i += 1) { ${destination.target}[i] = 7; }
}
function main(): void { work(); }`;
      const direct = await buildProfileSource(source, PROFILE, "none");
      const balanced = await buildProfileSource(source, PROFILE, "balanced");
      expect(balanced.costs.mode).toBe("balanced");
      const expected = namedRoutine(direct, "work");
      const actual = namedRoutine(balanced, "work");
      expect(
        expected.decoded.filter(({ instruction }) => isIndirectYStore(instruction)),
        "the direct form really uses a loaded indirect pointer",
      ).toHaveLength(1);
      expect(actual.decoded.map(({ instruction }) => instruction.text)).toEqual(
        expected.decoded.map(({ instruction }) => instruction.text),
      );
    },
  );
});
