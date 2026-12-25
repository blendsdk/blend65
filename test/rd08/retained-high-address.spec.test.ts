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
import { decodeLine } from "./emitted-routine-support.js";
import { evaluate, namedRoutine } from "./word-update-support.js";
import type { RoutineView } from "./word-update-support.js";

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
/** The eleven record bytes the source literal constructs, in field order. */
const CONSTRUCTED = [0x13, 0x27, 0x3b, 0x4f, 0x63, 0x77, 0x8b, 0x9f, 0x42, 0x68, 0xac];

/** The zero-page pointer of an indirect-indexed operand, or undefined for any other form. */
function pointerOperand(view: RoutineView, position: number): number | undefined {
  const match = /\(([^()]+)\)\s*,\s*y\s*$/iu.exec(view.decoded[position]!.instruction.text);
  if (match === null) return undefined;
  const pointer = decodeLine(`lda ${match[1]!}`, view.labels)?.address;
  if (pointer === undefined || pointer < 0 || pointer > 0xfe)
    throw new Error("An indirect-indexed pointer must resolve inside zero page");
  return pointer;
}

/**
 * Evaluate the constructor and prove its staging: the eight row bytes are first
 * written to a contiguous temporary disjoint from the snapshot, then exactly
 * eight indirect stores copy them from that temporary into snapshot offsets
 * 0 to 7, and every other store lands in the snapshot. The only exempt stores
 * are the routine's own copy pointers, which must lie outside both ranges and
 * finally hold the temporary's and the snapshot's addresses.
 */
function expectStagedConstruction(view: RoutineView, snapshot: number): void {
  const { memory, writes } = evaluate(view, new Map());
  const loads = new Set<number>();
  const stores = new Set<number>();
  view.decoded.forEach((entry, position) => {
    const pointer = pointerOperand(view, position);
    if (pointer === undefined) return;
    (entry.instruction.mnemonic === "sta" ? stores : loads).add(pointer);
  });
  expect([...loads], "one copy source pointer").toHaveLength(1);
  expect([...stores], "one copy destination pointer").toHaveLength(1);
  const [source] = [...loads] as [number];
  const [destination] = [...stores] as [number];
  const pointerHomes = new Set([source, source + 1, destination, destination + 1]);
  const pointerValue = (pointer: number) =>
    (memory.get(pointer) ?? -1) + 256 * (memory.get(pointer + 1) ?? -1);

  const data = writes
    .map((write, order) => ({ ...write, order }))
    .filter((write) => !pointerHomes.has(write.address));
  const copies = data.filter((write) => pointerOperand(view, write.position) !== undefined);
  expect(copies, "exactly eight copied row bytes").toHaveLength(8);
  const firstCopy = copies[0]!.order;
  const staged = data
    .filter((write) => write.order < firstCopy)
    .sort((left, right) => left.address - right.address);
  expect(staged, "eight row bytes staged before the copy").toHaveLength(8);
  const temporary = staged[0]!.address;
  expect(staged.map(({ address, value }) => ({ address, value }))).toEqual(
    CONSTRUCTED.slice(0, 8).map((value, index) => ({ address: temporary + index, value })),
  );
  const inRange = (address: number, start: number, length: number) =>
    address >= start && address < start + length;
  for (let offset = 0; offset < 8; offset += 1)
    expect(inRange(temporary + offset, snapshot, 11), "temporary is disjoint").toBe(false);
  for (const home of pointerHomes) {
    expect(inRange(home, temporary, 8), "pointer outside the temporary").toBe(false);
    expect(inRange(home, snapshot, 11), "pointer outside the snapshot").toBe(false);
  }
  expect(pointerValue(source), "copy reads the temporary").toBe(temporary);
  expect(pointerValue(destination), "copy writes the snapshot").toBe(snapshot);
  expect(
    copies
      .map(({ address, value }) => ({ address, value }))
      .sort((left, right) => left.address - right.address),
  ).toEqual(CONSTRUCTED.slice(0, 8).map((value, index) => ({ address: snapshot + index, value })));
  const stray = data.filter(
    ({ address }) => !inRange(address, temporary, 8) && !inRange(address, snapshot, 11),
  );
  expect(stray, "no store outside the temporary and the snapshot").toEqual([]);
  expect(
    Array.from({ length: CONSTRUCTED.length }, (_, index) => memory.get(snapshot + index)),
  ).toEqual(CONSTRUCTED);
}

/** Published debug symbols whose source origin is exactly this declaration. */
function declarationSymbols(
  artifacts: LibraryArtifacts,
  declaration: string,
  kind: "local" | "parameter",
) {
  const wanted = profileSpan(SOURCE, declaration);
  const sourceIndex = profileRecords(artifacts.debug.sources).findIndex(
    (source) => source.path === wanted.sourceId,
  );
  expect(sourceIndex).toBeGreaterThanOrEqual(0);
  return profileRecords(artifacts.debug.symbols).filter((item) => {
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
}

/** Count every published storage location of a declaration; zero means it has no home. */
function locationCount(
  artifacts: LibraryArtifacts,
  declaration: string,
  kind: "local" | "parameter",
): number {
  return declarationSymbols(artifacts, declaration, kind).reduce((total, symbol) => {
    const indexes = symbol.locationIndexes;
    if (!Array.isArray(indexes)) throw new Error(`Malformed locations of ${declaration}`);
    return total + indexes.length;
  }, 0);
}

/** Resolve the independently published home of a declaration, not a caller operand. */
function storageStart(
  artifacts: LibraryArtifacts,
  declaration: string,
  kind: "local" | "parameter",
  width: number,
  minimum = 0x100,
): number {
  const [symbol] = declarationSymbols(artifacts, declaration, kind);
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
]);

/** Decode the straight-line two-call window up to the restoration, which must follow it directly. */
function callerWindow(artifacts: LibraryArtifacts, start: number, end: number) {
  const instructions: [opcode: number, operand: number][] = [];
  let bytes = 0;
  let cycles = 0;
  while (bytes < 40 && start + bytes < end) {
    const opcode = libraryBytes(artifacts, start + bytes, 1)[0]!;
    const format = FORMATS.get(opcode);
    if (!format) throw new Error(`Unexpected opcode $${opcode.toString(16)}`);
    const [width, cost] = format;
    const [low, high = 0] = libraryBytes(artifacts, start + bytes + 1, width - 1);
    instructions.push([opcode, low! + 256 * high]);
    bytes += width;
    cycles += cost;
  }
  if (start + bytes !== end) throw new Error("The restoration must follow the two-call window");
  return { instructions, bytes, cycles };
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
  "%s uses the fixed snapshot directly without either ABI address delivery",
  async (mode) => {
    const artifacts = await build(mode);
    const main = libraryEntry(artifacts, MAIN);
    expect(libraryBytes(artifacts, main, RAW_PREFIX.length)).toEqual(RAW_PREFIX);
    const { instructions, bytes, cycles } = callerWindow(
      artifacts,
      main + RAW_PREFIX.length,
      libraryStartup(artifacts, "startup.restore"),
    );
    expect.soft({ bytes, cycles }).toEqual({ bytes: 19, cycles: 29 });
    expect.soft(artifacts.prg.length).toBeLessThanOrEqual(799);
    const snapshot = storageStart(artifacts, "let snapshot: Snapshot = sample();", "local", 11);
    // The record is constructed in its fixed home and the callee reads it by
    // absolute address, so the borrowed parameter needs no home of its own.
    expect(locationCount(artifacts, "snapshot: const Snapshot", "parameter")).toBe(0);
    const column = storageStart(artifacts, "column: byte", "parameter", 1, 2);
    expect(column).toBeLessThan(0x100);
    // LDA column; AND #7; TAY; LDA snapshot,Y; RTS, with the snapshot's own
    // published base rather than an address inferred from the operand.
    expect(libraryBytes(artifacts, libraryEntry(artifacts, QUERY), 9)).toEqual([
      0xa5,
      column,
      0x29,
      0x07,
      0xa8,
      0xb9,
      snapshot & 0xff,
      snapshot >>> 8,
      0x60,
    ]);
    // Without a delivered pointer, only the construction itself can prove that
    // the whole record, not a dropped, partial or overlapping copy, lands there.
    expectStagedConstruction(namedRoutine(artifacts, "sample"), snapshot);
    expect(instructions).toEqual([
      [0x20, libraryEntry(artifacts, SAMPLE)],
      [0xad, snapshot + 10],
      [0x8d, 0x3300],
      [0xa9, 0],
      [0x85, column],
      [0x20, libraryEntry(artifacts, QUERY)],
      [0x8d, 0x3301],
    ]);
  },
  120_000,
);
