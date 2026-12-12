import { beforeAll, expect, test } from "vitest";
import {
  buildProfileSource,
  profileRecord,
  profileRecords,
  profileSpan,
} from "../rd05/profile-fixture.js";
import {
  libraryBytes,
  libraryEntry,
  libraryGlobalAddress,
} from "../rd05/source-library-fixture.js";
import type { LibraryArtifacts } from "../rd05/source-library-fixture.js";

const SOURCE_PATH = "src/game.blend";
const WORK_QUALIFIED_NAME = `${SOURCE_PATH}::Game.work`;
const ROWS_DECLARATION = "let rows: byte[8] = [;0];";
const SOURCE = [
  "module Game;",
  "",
  ROWS_DECLARATION,
  "function work(): void {",
  "  for (let i: word = 0; i < 1; i += 1) { rows[i] = 7; }",
  "}",
  "function main(): void { work(); }",
].join("\n");
const WORK_BODY_BYTES = 5;

let artifacts: LibraryArtifacts;

beforeAll(async () => {
  artifacts = await buildProfileSource(SOURCE, "c64-pal-prg-kernal-6581", "size");
}, 60_000);

test("entry-to-return cycles include the linked single-trip store and restoration", () => {
  const work = libraryEntry(artifacts, WORK_QUALIFIED_NAME);
  const rows = libraryGlobalAddress(artifacts, SOURCE, ROWS_DECLARATION, 8, SOURCE_PATH);

  // The linked body performs LDA #7 followed by STA rows, with no loop overhead.
  expect(libraryBytes(artifacts, work, WORK_BODY_BYTES)).toEqual([
    0xa9,
    0x07,
    0x8d,
    rows & 0xff,
    rows >> 8,
  ]);
  const restores = profileRecords(artifacts.memory.intervals).filter(
    ({ id }) => id === "code.startup.restore",
  );
  expect(restores).toHaveLength(1);
  const { start, end } = restores[0]!;
  if (typeof start !== "number" || typeof end !== "number" || end <= start)
    throw new TypeError("Startup restoration requires a nonempty CPU interval");
  expect(libraryBytes(artifacts, end - 1, 1)).toEqual([0x60]);

  const paths = profileRecords(profileRecord(artifacts.costs.totals).pathCycles).filter(
    ({ pathId }) => pathId === "program.entry-to-return",
  );
  expect(paths).toHaveLength(1);
  const cycles = profileRecord(paths[0]!.cycles);

  // Startup entry (100), the immediate load and absolute store (6), and
  // restoration through RTS (47) give the nominal path without IRQ or VIC stalls.
  const linkedPathCycles = 100 + 6 + 47;
  if (cycles.kind === "exact") {
    expect(cycles.value).toBe(linkedPathCycles);
  } else {
    expect(cycles.kind).toBe("range");
    expect(cycles.minimum).toBe(linkedPathCycles);
    expect(Number.isInteger(cycles.maximum)).toBe(true);
    expect(cycles.maximum).toBeGreaterThanOrEqual(linkedPathCycles);
    // Both indexed reads use the page-aligned base $0100. A conservative
    // encoder may still allow one extra cycle per read in the upper bound.
    expect(cycles.maximum).toBeLessThanOrEqual(linkedPathCycles + 2);
  }
});

test("single-trip completion links the exact source comparison to the emitted work", () => {
  const comparison = profileSpan(SOURCE, "i < 1", 0, SOURCE_PATH);
  const sourceIndex = profileRecords(artifacts.debug.sources).findIndex(
    ({ path }) => path === comparison.sourceId,
  );
  expect(sourceIndex, SOURCE_PATH).toBeGreaterThanOrEqual(0);

  const evidence = profileRecords(artifacts.debug.optimizations).filter(({ sourceSpans }) =>
    profileRecords(sourceSpans).some(
      (span) =>
        span.sourceIndex === sourceIndex &&
        span.startByte === comparison.start &&
        span.endByte === comparison.end,
    ),
  );
  const completion = evidence.find(({ rule }) => rule === "fixed-counter:single-trip-completed");
  expect(completion, "completion evidence for i < 1").toBeDefined();
  expect(evidence.map(({ rule }) => rule)).not.toContain("fixed-counter:x");

  const indexes = completion!.outputRangeIndexes;
  if (!Array.isArray(indexes) || indexes.length === 0)
    throw new TypeError("Single-trip completion requires linked output ranges");

  const work = libraryEntry(artifacts, WORK_QUALIFIED_NAME);
  const ranges = profileRecords(artifacts.debug.ranges);
  const machineRanges = indexes.map((index) => {
    if (typeof index !== "number" || !Number.isInteger(index) || ranges[index] === undefined)
      throw new TypeError("Completion output range indexes must resolve");
    const { start, end } = profileRecord(ranges[index].machine);
    if (typeof start !== "number" || typeof end !== "number" || end <= start)
      throw new TypeError("Completion output ranges require physical endpoints");
    return { start, end };
  });
  expect(machineRanges.some(({ start, end }) => start < work + WORK_BODY_BYTES && work < end)).toBe(
    true,
  );
});
