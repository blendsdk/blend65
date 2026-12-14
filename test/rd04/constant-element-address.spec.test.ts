import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import {
  profileRecord,
  profileRecords,
  profileSpan,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import type { LibraryArtifacts } from "../rd05/source-library-fixture.js";
import {
  expectLibraryAccounting,
  libraryBytes,
  libraryEntry,
  libraryFunctionBytes,
  libraryGlobalAddress,
} from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const READY = 0xc001;
const DONE = 0xc002;
const RESULT = 0xc010;
const INPUT = 0xc060;
/** Isolate constant-access allocation from borrowed controls that legitimately need address pairs. */
function sourceProgram(includeBorrowed: boolean): string {
  return `module Game;
struct Pair { lo: byte; hi: byte; }
place(at: $C100) let table: byte[16];
place(at: $C120) let words: word[8];
place(at: $C130) let wordGuard: byte;
place(at: $C140) let pair: Pair;
place(at: $C160) let other: byte[16];
place(at: $C180) let otherPair: Pair;
let buf: byte[8];

function r0(): byte { return peek(&table[0]); }
function r3(): byte { return peek(&table[3]); }
function r15(): byte { return peek(&table[15]); }
function rw(): word { return peekw(&words[2]); }
function rb(): byte { return peek(&buf[6]); }
function rf(): byte { return peek(&pair.hi); }
function wb(v: byte): void { poke(&table[5], v); }
function ww(v: word): void { pokew(&words[7], v); }
${
  includeBorrowed
    ? `function borrowedArray(a: byte[16]): byte { return peek(&a[3]); }
function borrowedField(p: Pair): byte { return peek(&p.hi); }`
    : ""
}

function main(): void {
  asm_sei();
  poke(&wordGuard, 0);
  poke($C001, 1);
  poke($C010, r0());
  poke($C011, r3());
  poke($C012, r15());
  pokew($C013, rw());
  poke($C015, rb());
  poke($C016, rf());
  wb(peek($C060));
  ww(peekw($C061));
${
  includeBorrowed
    ? `  poke($C017, borrowedArray(table));
  poke($C018, borrowedArray(other));
  poke($C019, borrowedField(pair));
  poke($C01A, borrowedField(otherPair));`
    : ""
}
  poke($C002, 1);
}`;
}
const SOURCE = sourceProgram(true);
const DIRECT_SOURCE = sourceProgram(false);
const DIRECT_ROUTINES = ["r0", "r3", "r15", "rw", "rb", "rf", "wb", "ww"];
const qualified = (name: string) => `src/game.blend::Game.${name}`;

/** Retain the successful public generation until byte inspection or emulator teardown finishes. */
async function withBuild(
  source: string,
  optimization: "none" | "size",
  inspect: (artifacts: LibraryArtifacts, prg: string) => Promise<void>,
): Promise<void> {
  await withProfileProject(source, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const artifacts = await readProfileArtifacts(built);
    expect(artifacts.memory).toMatchObject({ profileId: PROFILE, acmeReconciled: true });
    await inspect(artifacts, join(built.generation.directory, built.generation.primaryArtifact));
  });
}

/** Resolve the unplaced object's complete storage through source provenance, not label spelling. */
function bufferAddress(artifacts: LibraryArtifacts, source: string): number {
  return libraryGlobalAddress(artifacts, source, "let buf: byte[8];", 8, "src/game.blend");
}

/** Encode the documented direct load, selecting zero page only for an address below $0100. */
function load(address: number, register: "a" | "x" = "a"): number[] {
  const opcode = register === "a" ? [0xa5, 0xad] : [0xa6, 0xae];
  return address < 0x100 ? [opcode[0]!, address] : [opcode[1]!, address & 0xff, address >>> 8];
}

/** Inspect the complete leaf and independently reconcile its physical entry with the PRG. */
function leaf(artifacts: LibraryArtifacts, name: string): number[] {
  const routine = qualified(name);
  const bytes = libraryFunctionBytes(artifacts, routine);
  expect(libraryBytes(artifacts, libraryEntry(artifacts, routine), bytes.length), name).toEqual(
    bytes,
  );
  return bytes;
}

/** Decode every write-leaf instruction; pointer setup, indirect modes and hidden stores fail closed. */
function expectDirectStores(bytes: readonly number[], destinations: readonly number[]): void {
  const writes: number[] = [];
  let reads = 0;
  for (let offset = 0; offset < bytes.length; ) {
    const opcode = bytes[offset]!;
    if (opcode === 0x60) {
      expect(offset, "RTS ends the complete leaf").toBe(bytes.length - 1);
      offset += 1;
      continue;
    }
    if ([0x8a, 0x98, 0xaa, 0xa8].includes(opcode)) {
      offset += 1;
      continue;
    }
    // A zero-page value home is not an address pointer; only indirect access needs a pointer.
    const reading = [0xad, 0xae, 0xac, 0xa5, 0xa6, 0xa4].includes(opcode);
    const storing = [0x8d, 0x8e, 0x8c, 0x85, 0x86, 0x84].includes(opcode);
    if (!reading && !storing)
      throw new Error(`Not a direct parameter-to-memory leaf instruction: $${opcode.toString(16)}`);
    const width = [0x85, 0x86, 0x84, 0xa5, 0xa6, 0xa4].includes(opcode) ? 2 : 3;
    expect(offset + width, "Complete instruction operand").toBeLessThanOrEqual(bytes.length);
    const address = bytes[offset + 1]! + (width === 3 ? 256 * bytes[offset + 2]! : 0);
    if (reading) reads += 1;
    else writes.push(address);
    offset += width;
  }
  expect(bytes.at(-1), "Leaf returns normally").toBe(0x60);
  expect(reads, "One parameter load per value byte").toBe(destinations.length);
  expect(
    writes.sort((a, b) => a - b),
    "Only the exact destination bytes are stored",
  ).toEqual([...destinations].sort((a, b) => a - b));
}

/** Reject incomplete public location coordinates before they can exempt an allocation byte. */
function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value))
    throw new TypeError("Expected an integral machine evidence field");
  return value;
}

/** Resolve each parameter byte through its source declaration and published memory locations. */
function parameterHomes(
  artifacts: LibraryArtifacts,
  source: string,
  declaration: string,
  width: number,
): ReadonlySet<number> {
  const wanted = profileSpan(source, declaration);
  const sourceIndex = profileRecords(artifacts.debug.sources).findIndex(
    ({ path }) => path === wanted.sourceId,
  );
  expect(sourceIndex, "Published parameter source").toBeGreaterThanOrEqual(0);
  const locations = profileRecords(artifacts.debug.locations);
  const lanes = Array.from({ length: width }, () => new Set<number>());
  let matches = 0;
  for (const [symbolIndex, symbol] of profileRecords(artifacts.debug.symbols).entries()) {
    const origin = profileRecord(symbol.origin);
    if (origin.kind !== "source") continue;
    const span = profileRecord(origin.span);
    if (
      span.sourceIndex !== sourceIndex ||
      integer(span.startByte) < wanted.start ||
      integer(span.endByte) > wanted.end
    )
      continue;
    matches += 1;
    if (!Array.isArray(symbol.locationIndexes)) throw new TypeError("Missing parameter locations");
    for (const index of symbol.locationIndexes) {
      const location = profileRecord(locations[integer(index)]);
      expect(location.symbolIndex).toBe(symbolIndex);
      const availability = profileRecord(location.availability);
      if (availability.kind !== "available") continue;
      for (const piece of profileRecords(availability.pieces)) {
        if (piece.kind !== "memory") continue;
        const machine = profileRecord(piece.machine);
        const start = integer(machine.start);
        const length = integer(piece.byteLength);
        const valueOffset = integer(piece.valueOffset);
        expect(start).toBeGreaterThanOrEqual(0);
        expect(integer(machine.end)).toBeLessThanOrEqual(0x10000);
        expect(integer(machine.end) - start).toBe(length);
        expect(length).toBeGreaterThan(0);
        expect(valueOffset).toBeGreaterThanOrEqual(0);
        expect(valueOffset + length).toBeLessThanOrEqual(width);
        for (let lane = 0; lane < length; lane += 1) lanes[valueOffset + lane]!.add(start + lane);
      }
    }
  }
  expect(matches, "One source symbol identifies the parameter").toBe(1);
  expect(
    lanes.map((lane) => lane.size),
    "Unique home for each parameter byte",
  ).toEqual(Array.from({ length: width }, () => 1));
  return new Set(lanes.flatMap((lane) => [...lane]));
}

/** Charge overlays to each routine, exempting only that routine's source-proven parameter bytes. */
function expectNoPointerStorage(artifacts: LibraryArtifacts, source: string): void {
  const routines = new Set(DIRECT_ROUTINES.map(qualified));
  const parameters = new Map([
    [qualified("wb"), parameterHomes(artifacts, source, "v: byte", 1)],
    [qualified("ww"), parameterHomes(artifacts, source, "v: word", 2)],
  ]);
  let bytes = 0;
  for (const interval of profileRecords(artifacts.memory.intervals)) {
    if (interval.addressSpaceId !== "cpu16" || interval.mutability !== "mutable") continue;
    const owner = profileRecord(interval.owner);
    if (owner.kind !== "function") continue;
    if (typeof owner.id !== "string") throw new TypeError("Function storage requires an owner id");
    const owners: unknown = owner.id.startsWith("overlay:")
      ? JSON.parse(owner.id.slice("overlay:".length))
      : [owner.id];
    if (!Array.isArray(owners) || !owners.every((id) => typeof id === "string"))
      throw new TypeError("Overlay owners must be complete function identities");
    const relevantOwners = owners.filter((id) => routines.has(id));
    if (relevantOwners.length === 0) continue;
    const { start, end, size } = interval;
    if (typeof start !== "number" || typeof end !== "number" || typeof size !== "number")
      throw new TypeError("Function storage requires physical bounds and a byte count");
    expect(end - start).toBe(size);
    for (let address = start; address < Math.min(end, 0x100); address += 1) {
      if (!relevantOwners.some((id) => parameters.get(id)?.has(address) === true)) bytes += 1;
    }
  }
  expect
    .soft(
      bytes,
      "Constant-address routines contribute zero function-owned ZP bytes beyond parameters",
    )
    .toBe(0);
}

// Fixed global elements and fields need only the consuming CPU access, even without optimization.
it.each(["none", "size"] as const)(
  "links direct element and field accesses with %s",
  async (mode) => {
    await withBuild(DIRECT_SOURCE, mode, async (artifacts) => {
      const buf = bufferAddress(artifacts, DIRECT_SOURCE);
      for (const [name, address] of [
        ["r0", 0xc100],
        ["r3", 0xc103],
        ["r15", 0xc10f],
        ["rb", buf + 6],
        ["rf", 0xc141],
      ] as const) {
        // MOS-PGM-1976: absolute LDA is 3 bytes/4 cycles and RTS is 1 byte/6 cycles.
        // Zero-page LDA instead costs 2 bytes/3 cycles, with the same register result.
        expect
          .soft(leaf(artifacts, name), `${name}: one direct load and RTS`)
          .toEqual([...load(address), 0x60]);
      }
      // Two absolute loads return low in A and high in X: 7 bytes and 14 nominal cycles.
      expect
        .soft(leaf(artifacts, "rw"), "Word index 2 adds four bytes, not two")
        .toEqual([...load(0xc124), ...load(0xc125, "x"), 0x60]);
      expectNoPointerStorage(artifacts, DIRECT_SOURCE);
      expectDirectStores(leaf(artifacts, "wb"), [0xc105]);
      expectDirectStores(leaf(artifacts, "ww"), [0xc12e, 0xc12f]);
      expectLibraryAccounting(artifacts);
    });
  },
  30_000,
);

/** Resume to one expected checkpoint, preserving the exact ordered access trace before it. */
async function observe(monitor: ViceMonitor, checkpoint: number): Promise<readonly number[]> {
  await Promise.all([monitor.waitForStop(), monitor.resume()]);
  const hits = monitor.takeCheckpointHits();
  expect(hits.at(-1), "Expected stopping checkpoint").toBe(checkpoint);
  return hits.slice(0, -1);
}

// Each source access touches exactly its own bytes; borrowed bases still follow each caller's object.
it("preserves values, neighbours and ordered per-byte accesses in serial VICE", async () => {
  await withBuild(SOURCE, "none", async (artifacts, prg) => {
    const buf = bufferAddress(artifacts, SOURCE);
    const runtime = await startVice(prg, 100_000_000, PROFILE);
    if ("kind" in runtime) throw new Error(`VICE observation is Unknown: ${runtime.reason}`);
    const { monitor } = runtime;
    try {
      const ready = await monitor.setStoreCheckpoint(READY);
      expect(await observe(monitor, ready)).toEqual([]);
      await monitor.deleteCheckpoint(ready);
      const value = (address: number) => (0x59 + address * 37) & 0xff;
      // Only seed source-owned objects; padding may contain compiler-owned homes.
      // The explicit guard after words protects the neighbour beyond its final element.
      const regions = [
        [0xc100, 16],
        [0xc120, 17],
        [0xc140, 2],
        [0xc160, 16],
        [0xc180, 2],
      ] as const;
      for (const [start, size] of regions)
        await monitor.writeMemory(
          start,
          Uint8Array.from({ length: size }, (_, i) => value(start + i)),
        );
      const buffer = Uint8Array.from({ length: 8 }, (_, i) => 0x80 + i * 11);
      await monitor.writeMemory(buf, buffer);
      await monitor.writeMemory(INPUT, Uint8Array.of(0x6b, 0x3c, 0xa7));
      await monitor.writeMemory(RESULT, new Uint8Array(11).fill(0xee));
      const checkpoints = new Map<string, number>();
      for (const [start, size] of [...regions, [buf, 8] as const]) {
        for (let address = start; address < start + size; address += 1) {
          for (const operation of ["load", "store"] as const) {
            checkpoints.set(
              `${operation}:${address}`,
              await monitor.setAccessTracepoint(address, operation),
            );
          }
        }
      }
      const done = await monitor.setStoreCheckpoint(DONE);
      monitor.takeCheckpointHits();
      const trace = await observe(monitor, done);
      /** Require a real tracepoint so a missing witness cannot silently drop an access. */
      const hit = (operation: "load" | "store", address: number): number => {
        const checkpoint = checkpoints.get(`${operation}:${address}`);
        if (checkpoint === undefined) throw new Error("Missing byte-access witness");
        return checkpoint;
      };
      expect(trace.slice(0, 8), "Reads precede writes, with exactly one load per byte").toEqual([
        ...[0xc100, 0xc103, 0xc10f, 0xc124, 0xc125, buf + 6, 0xc141].map((a) => hit("load", a)),
        hit("store", 0xc105),
      ]);
      expect(
        [...trace.slice(8, 10)].sort((a, b) => a - b),
        "Exactly two word destination stores",
      ).toEqual([hit("store", 0xc12e), hit("store", 0xc12f)].sort((a, b) => a - b));
      expect(
        trace.slice(10),
        "Both borrowed array and struct bases follow the current argument",
      ).toEqual([0xc103, 0xc163, 0xc141, 0xc181].map((a) => hit("load", a)));
      expect(
        await monitor.readMemory(RESULT, RESULT + 10),
        "All returned bytes, including A/X word lanes",
      ).toEqual(
        Uint8Array.of(
          ...[0xc100, 0xc103, 0xc10f, 0xc124, 0xc125].map(value),
          buffer[6]!,
          ...[0xc141, 0xc103, 0xc163, 0xc141, 0xc181].map(value),
        ),
      );
      for (const [start, size] of regions) {
        const expected = Uint8Array.from({ length: size }, (_, i) => value(start + i));
        if (start === 0xc100) expected[5] = 0x6b;
        if (start === 0xc120) expected.set([0x3c, 0xa7], 14);
        expect(
          await monitor.readMemory(start, start + size - 1),
          "Only intended bytes change",
        ).toEqual(expected);
      }
      expect(
        await monitor.readMemory(buf, buf + 7),
        "The unplaced global is read without modification",
      ).toEqual(buffer);
    } finally {
      await stopVice(runtime);
    }
  });
}, 120_000);
