import { createHash } from "node:crypto";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  profileSpan,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import { libraryBytes, libraryEntry, libraryStartup } from "../rd05/source-library-fixture.js";
import type { LibraryArtifacts } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const SOURCE = `module Game;
struct Snapshot { rows: byte[8]; raw1: byte; raw2: byte; quality: byte; }
function sample(): Snapshot {
  return { rows: [$13, $27, $3B, $4F, $63, $77, $8B, $9F], raw1: $42, raw2: $68, quality: $AC };
}
function query(snapshot: const Snapshot, column: byte): byte {
  return snapshot.rows[column & 7];
}
place(at: $3300) let qualityOut: byte;
place(at: $3301) let queryOut: byte;
place(at: $3302) let marker: byte;
place(at: $3303) let markerOut: byte;
function main(): void {
  markerOut = peek($3302);
  let snapshot: Snapshot = sample();
  qualityOut = snapshot.quality;
  queryOut = query(snapshot, 0);
}`;

const NONE_SHA256 = "0040589c7aceee88595c0a1c5a54aa41017bfe7bcb7780b1f3632e6a9232029b";
const RAW_PREFIX = [0xad, 0x02, 0x33, 0x8d, 0x03, 0x33];
const MAIN = "src/game.blend::Game.main";
const SAMPLE = "src/game.blend::Game.sample";
const QUERY = "src/game.blend::Game.query";

/** Resolve the independently published home of a declaration, not a caller operand. */
function storageStart(
  artifacts: LibraryArtifacts,
  declaration: string,
  kind: "local" | "parameter",
  width: number,
  minimum = 0x100,
): number {
  const wanted = profileSpan(SOURCE, declaration);
  const sourceIndex = profileRecords(artifacts.debug.sources).findIndex(
    (source) => source.path === wanted.sourceId,
  );
  expect(sourceIndex).toBeGreaterThanOrEqual(0);
  const [symbol] = profileRecords(artifacts.debug.symbols).filter((item) => {
    if (item.kind !== kind) return false;
    const origin = profileRecord(item.origin);
    if (origin.kind !== "source") return false;
    const span = profileRecord(origin.span);
    return (
      span.sourceIndex === sourceIndex &&
      span.startByte === wanted.start &&
      span.endByte === wanted.end
    );
  });
  const indexes = symbol?.locationIndexes;
  if (!Array.isArray(indexes) || indexes.length !== 1)
    throw new Error(`Expected the location of ${declaration}`);
  const location = profileRecords(artifacts.debug.locations)[indexes[0]];
  const memory = profileRecords(profileRecord(location?.availability).pieces);
  expect(memory).toHaveLength(1);
  const [piece] = memory;
  expect(piece?.kind).toBe("memory");
  expect(piece?.byteLength).toBe(width);
  const { start, end } = profileRecord(piece?.machine);
  if (typeof start !== "number" || !Number.isSafeInteger(start) || start < minimum)
    throw new Error(`Expected a stored address for ${declaration}`);
  expect(end).toBe(start + width);
  return start;
}

/** Nominal caller instruction costs, excluding execution inside either callee. */
const FORMATS = new Map<number, readonly [bytes: number, cycles: number]>([
  [0xa9, [2, 2]],
  [0xa2, [2, 2]],
  [0xad, [3, 4]],
  [0x85, [2, 3]],
  [0x86, [2, 3]],
  [0x8d, [3, 4]],
  [0x8e, [3, 4]],
  [0x20, [3, 6]],
  [0x4c, [3, 3]],
]);

/** Decode the straight-line two-call window through its restoration jump. */
function callerWindow(artifacts: LibraryArtifacts, start: number) {
  const instructions: [opcode: number, operand: number][] = [];
  let bytes = 0;
  let cycles = 0;
  while (bytes < 40) {
    const opcode = libraryBytes(artifacts, start + bytes, 1)[0]!;
    const format = FORMATS.get(opcode);
    if (!format) throw new Error(`Unexpected opcode $${opcode.toString(16)}`);
    const [width, cost] = format;
    const [low, high = 0] = libraryBytes(artifacts, start + bytes + 1, width - 1);
    instructions.push([opcode, low! + 256 * high]);
    bytes += width;
    cycles += cost;
    if (opcode === 0x4c) return { instructions, bytes, cycles };
  }
  throw new Error("Missing terminal jump in the two-call window");
}

/** Build through the public API and detach the artifact evidence from its fixture. */
async function build(optimization: "none" | "balanced" | "size" | "speed") {
  return withProfileProject(SOURCE, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization, boundsChecks: false });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    return readProfileArtifacts(built);
  });
}

it("keeps the unoptimized fixed-snapshot caller byte-identical", async () => {
  const { prg } = await build("none");
  expect(createHash("sha256").update(prg).digest("hex")).toBe(NONE_SHA256);
});

it("retains the direct fixed-snapshot caller in balanced mode without a proved timing win", async () => {
  const artifacts = await build("balanced");
  const reference = await build("none");
  expect(artifacts.prg).toEqual(reference.prg);
  expect(createHash("sha256").update(artifacts.prg).digest("hex")).toBe(NONE_SHA256);
  const main = libraryEntry(artifacts, MAIN);
  expect(libraryBytes(artifacts, main, RAW_PREFIX.length)).toEqual(RAW_PREFIX);
});

it.each(["size", "speed"] as const)(
  "%s retains the same high address in X across the two deliveries",
  async (mode) => {
    const artifacts = await build(mode);
    const main = libraryEntry(artifacts, MAIN);
    expect(libraryBytes(artifacts, main, RAW_PREFIX.length)).toEqual(RAW_PREFIX);
    const { instructions, bytes, cycles } = callerWindow(artifacts, main + RAW_PREFIX.length);
    expect.soft({ bytes, cycles }).toEqual({ bytes: 38, cycles: 52 });
    expect.soft(artifacts.prg.length).toBeLessThanOrEqual(914);
    const snapshot = storageStart(artifacts, "let snapshot: Snapshot = sample();", "local", 11);
    const borrowed = storageStart(artifacts, "snapshot: const Snapshot", "parameter", 2);
    const low = snapshot & 0xff;
    const high = snapshot >>> 8;
    const column = storageStart(artifacts, "column: byte", "parameter", 1, 2);
    expect(column).toBeLessThan(0x100);
    expect(instructions).toEqual([
      [0xa9, low],
      [0x85, 0x06],
      [0xa2, high],
      [0x86, 0x07],
      [0x20, libraryEntry(artifacts, SAMPLE)],
      [0xad, snapshot + 10],
      [0x8d, 0x3300],
      [0xa9, low],
      [0x8d, borrowed],
      [0x8e, borrowed + 1],
      [0xa9, 0],
      [0x85, column],
      [0x20, libraryEntry(artifacts, QUERY)],
      [0x8d, 0x3301],
      [0x4c, libraryStartup(artifacts, "startup.restore")],
    ]);
  },
  120_000,
);
