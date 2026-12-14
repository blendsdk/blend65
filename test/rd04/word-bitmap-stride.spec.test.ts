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
  libraryBytes,
  libraryEntry,
  libraryFunctionBytes,
  libraryStartup,
} from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const INPUTS = [
  0x0000, 0x0001, 0x0002, 0x0003, 0x0004, 0x001f, 0x0020, 0x00cc, 0x00cd, 0x00ff, 0x0100, 0x0200,
  0x03ff, 0x0400, 0x8001, 0xffff,
];
const LEAVES = ["scale", "commuted"] as const;
const READY = 0xc001;
const DONE = 0xc002;
const FIRST_GUARD = 0xc003;
const RAW = 0xc004;
const RESULT = 0xc008;
const COMMUTED_RESULT = 0xc00c;
const LAST_GUARD = 0xc00e;
const JSR = 0x20;
const SOURCE = `module Game;
place(at: $C008) let result: word;
place(at: $C00C) let commutedResult: word;

function scale(value: word): word { return value * 320; }
function commuted(value: word): word { return 320 * value; }

function main(): void {
${INPUTS.map(
  () => `  poke($C001, 1);
  result = scale(peekw($C004));
  commutedResult = commuted(peekw($C004));
  poke($C002, 1);`,
).join("\n")}
}`;

const qualified = (name: string) => `src/game.blend::Game.${name}`;

/** Build the ordinary source using real ACME and keep its specific PRG alive for inspection. */
async function withBuild(inspect: (artifacts: LibraryArtifacts, prg: string) => Promise<void>) {
  await withProfileProject(SOURCE, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization: "none" });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const artifacts = await readProfileArtifacts(built);
    expect(artifacts.memory).toMatchObject({ profileId: PROFILE, acmeReconciled: true });
    await inspect(artifacts, join(built.generation.directory, built.generation.primaryArtifact));
  });
}

function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value))
    throw new TypeError("Expected an integral machine evidence field");
  return value;
}

/** Identify the two argument bytes by their source declaration, not by generated label spelling. */
function parameterHome(artifacts: LibraryArtifacts, occurrence: number): number {
  const wanted = profileSpan(SOURCE, "value: word", occurrence);
  const sourceIndex = profileRecords(artifacts.debug.sources).findIndex(
    ({ path }) => path === wanted.sourceId,
  );
  expect(sourceIndex).toBeGreaterThanOrEqual(0);
  const locations = profileRecords(artifacts.debug.locations);
  const lanes = [new Set<number>(), new Set<number>()];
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
    if (!Array.isArray(symbol.locationIndexes)) throw new TypeError("Missing argument locations");
    for (const index of symbol.locationIndexes) {
      const location = locations[integer(index)]!;
      expect(location.symbolIndex).toBe(symbolIndex);
      const availability = profileRecord(location.availability);
      if (availability.kind !== "available") continue;
      for (const piece of profileRecords(availability.pieces)) {
        if (piece.kind !== "memory") continue;
        const machine = profileRecord(piece.machine);
        const start = integer(machine.start);
        const width = integer(piece.byteLength);
        const valueOffset = integer(piece.valueOffset);
        expect(integer(machine.end) - start).toBe(width);
        for (let lane = 0; lane < width; lane += 1) lanes[valueOffset + lane]!.add(start + lane);
      }
    }
  }
  expect(
    lanes.map((lane) => lane.size),
    "Unique memory home for each argument byte",
  ).toEqual([1, 1]);
  const low = [...lanes[0]!][0]!;
  expect([...lanes[1]!]).toEqual([low + 1]);
  return low;
}

type Effect = "read" | "write" | "update" | "branch" | "return";
type Form = readonly [opcodes: readonly number[], bytes: number, cycles: number, effect?: Effect];
type Instruction = { next: number; cycles: number; effect: Effect | undefined; operand: number };

// Official NMOS forms for register arithmetic and direct scalar storage. Indexed and
// indirect data access cannot prove a private home by inspecting the encoded address.
const FORMS: readonly Form[] = [
  [
    [
      0x0a, 0x18, 0x2a, 0x38, 0x4a, 0x6a, 0x88, 0x8a, 0x98, 0xa8, 0xaa, 0xb8, 0xc8, 0xca, 0xd8,
      0xe8, 0xea,
    ],
    1,
    2,
  ],
  [[0x09, 0x29, 0x49, 0x69, 0xa0, 0xa2, 0xa9, 0xc0, 0xc9, 0xe0, 0xe9], 2, 2],
  [[0x05, 0x24, 0x25, 0x45, 0x65, 0xa4, 0xa5, 0xa6, 0xc4, 0xc5, 0xe4, 0xe5], 2, 3, "read"],
  [[0x0d, 0x2c, 0x2d, 0x4d, 0x6d, 0xac, 0xad, 0xae, 0xcc, 0xcd, 0xec, 0xed], 3, 4, "read"],
  [[0x84, 0x85, 0x86], 2, 3, "write"],
  [[0x8c, 0x8d, 0x8e], 3, 4, "write"],
  [[0x06, 0x26, 0x46, 0x66, 0xc6, 0xe6], 2, 5, "update"],
  [[0x0e, 0x2e, 0x4e, 0x6e, 0xce, 0xee], 3, 6, "update"],
  [[0x10, 0x30, 0x50, 0x70, 0x90, 0xb0, 0xd0, 0xf0], 2, 2, "branch"],
  [[0x60], 1, 6, "return"],
];

/** Account for the entire linked leaf, not just the arithmetic attributed to the expression. */
function measureLeaf(bytes: readonly number[], entry: number, home: number) {
  const argument = new Set([home, home + 1]);
  const scratch = new Set<number>();
  const instructions = new Map<number, Instruction>();
  for (let pc = entry; pc < entry + bytes.length; ) {
    const offset = pc - entry;
    const opcode = bytes[offset]!;
    const form = FORMS.find(([opcodes]) => opcodes.includes(opcode));
    if (form === undefined || offset + form[1] > bytes.length)
      throw new Error(`Not a complete, table-free NMOS leaf instruction: $${opcode.toString(16)}`);
    const [, width, cycles, effect] = form;
    const operand =
      width === 1 ? 0 : bytes[offset + 1]! + (width === 3 ? 256 * bytes[offset + 2]! : 0);
    if (effect === "read" || effect === "write" || effect === "update") {
      const ordinaryRam =
        (operand >= 0x02 && operand < 0x100) ||
        (operand >= 0x200 && operand < 0xa000) ||
        (operand >= 0xc000 && operand < 0xd000);
      expect(ordinaryRam, "Data access is ordinary RAM, not the stack or a device").toBe(true);
      if (!argument.has(operand)) scratch.add(operand);
    }
    const next = pc + width;
    instructions.set(pc, { next, cycles, effect, operand });
    pc = next;
  }

  // Charge the more expensive branch path, including any page crossing. A private
  // scratch byte must be written on the path before it can supply an input.
  const cost = (pc: number, written: ReadonlySet<number>): number => {
    const instruction = instructions.get(pc);
    if (instruction === undefined) throw new Error("Leaf path left the linked instruction ranges");
    const { next, cycles, effect, operand } = instruction;
    if (effect === "return") return cycles;
    if (effect === "branch") {
      const target = next + (operand < 0x80 ? operand : operand - 256);
      if (target < next) throw new Error("Cannot establish a bounded nominal cost for a leaf loop");
      const taken = next >>> 8 === target >>> 8 ? 1 : 2;
      return cycles + Math.max(cost(next, written), taken + cost(target, written));
    }
    if (effect === "read" || effect === "update") {
      expect(written.has(operand), "No input from an external table or uninitialized scratch").toBe(
        true,
      );
    }
    return cycles + cost(next, effect === "write" ? new Set([...written, operand]) : written);
  };
  return { cycles: cost(entry, argument), scratch: scratch.size };
}

it("links both bitmap stride word products within the ordinary NMOS RAM leaf budget", async () => {
  await withBuild(async (artifacts) => {
    for (const [index, name] of LEAVES.entries()) {
      const routine = qualified(name);
      const entry = libraryEntry(artifacts, routine);
      const bytes = libraryFunctionBytes(artifacts, routine);
      expect(libraryBytes(artifacts, entry, bytes.length), routine).toEqual(bytes);
      // 320 = 256 + 64. An absolute-RAM reference combines the high lane of
      // x << 6 with the low input byte, and forms the low lane from bits 0–1.
      // The reference uses absolute RAM; charge the actual modes in the linked leaf.
      expect.soft(bytes.length, `${name}: complete linked bytes`).toBeLessThanOrEqual(35);
      const { cycles, scratch } = measureLeaf(bytes, entry, parameterHome(artifacts, index));
      expect.soft(cycles, `${name}: complete nominal 6510 cycles`).toBeLessThanOrEqual(58);
      expect.soft(scratch, `${name}: bytes beyond the two parameter homes`).toBeLessThanOrEqual(2);
    }
  });
}, 30_000);

/** Advance to one expected stopping event without hiding unexpected non-stopping accesses. */
async function observe(
  monitor: ViceMonitor,
  checkpoint: number,
  description: string,
  address?: number,
) {
  const [pc] = await Promise.all([monitor.waitForStop(), monitor.resume()]);
  if (address !== undefined) expect(pc, description).toBe(address);
  const hits = monitor.takeCheckpointHits();
  expect(hits.at(-1), description).toBe(checkpoint);
  return hits.slice(0, -1);
}

/** Recover the caller PC from the ordinary two-byte JSR return link. */
async function returnAddress(monitor: ViceMonitor, sp: number): Promise<number> {
  const lowAddress = 0x100 + ((sp + 1) & 0xff);
  const highAddress = 0x100 + ((sp + 2) & 0xff);
  const [low] = await monitor.readMemory(lowAddress, lowAddress);
  const [high] = await monitor.readMemory(highAddress, highAddress);
  return (low! + 256 * high! + 1) & 0xffff;
}

it("wraps both bitmap stride products in serial VICE, with one raw word read per call", async () => {
  await withBuild(async (artifacts, prg) => {
    const runtime = await startVice(prg, 100_000_000, PROFILE);
    if ("kind" in runtime) throw new Error(`VICE observation is Unknown: ${runtime.reason}`);
    const { monitor } = runtime;
    try {
      const startup = libraryStartup(artifacts, "startup.entry");
      const boot = await monitor.setExecuteCheckpoint(startup);
      expect(await observe(monitor, boot, "Linked startup", startup)).toEqual([]);
      await monitor.deleteCheckpoint(boot);
      const ready = await monitor.setStoreCheckpoint(READY);
      const done = await monitor.setStoreCheckpoint(DONE);
      const reads = [
        await monitor.setAccessTracepoint(RAW, "load"),
        await monitor.setAccessTracepoint(RAW + 1, "load"),
      ].sort((a, b) => a - b);
      const entries = LEAVES.map((name) => libraryEntry(artifacts, qualified(name)));
      const checkpoints = new Map<number, number>();
      for (const entry of new Set(entries))
        checkpoints.set(entry, await monitor.setExecuteCheckpoint(entry));
      for (const input of INPUTS) {
        const label = `$${input.toString(16).padStart(4, "0")}`;
        expect(await observe(monitor, ready, `${label} ready`)).toEqual([]);
        const { sp: callerSp } = await monitor.readCpuRegisters();
        const initial = Uint8Array.of(
          0xa6,
          input & 0xff,
          input >>> 8,
          0x59,
          0x7d,
          0xad,
          0xde,
          0x3c,
          0x81,
          0xef,
          0xbe,
          0xc3,
        );
        await monitor.writeMemory(FIRST_GUARD, initial);

        for (const [index, entry] of entries.entries()) {
          const call = `${label} ${LEAVES[index]}`;
          const hits = await observe(monitor, checkpoints.get(entry)!, call, entry);
          expect(
            [...hits].sort((a, b) => a - b),
            `${call}: one read of each raw byte`,
          ).toEqual(reads);
          const { sp } = await monitor.readCpuRegisters();
          expect(sp, `${call}: only the ordinary JSR frame`).toBe((callerSp - 2) & 0xff);
          const caller = await returnAddress(monitor, sp);
          expect(libraryBytes(artifacts, caller - 3, 3), `${call}: linked caller`).toEqual([
            JSR,
            entry & 0xff,
            entry >>> 8,
          ]);
          const returned = await monitor.setExecuteCheckpoint(caller);
          expect(await observe(monitor, returned, `${call} returns`, caller)).toEqual([]);
          await monitor.deleteCheckpoint(returned);
          expect((await monitor.readCpuRegisters()).sp, `${call}: return restores SP`).toBe(
            callerSp,
          );
        }

        const expected = (input * 320) % 65536;
        initial.set([expected & 0xff, expected >>> 8], RESULT - FIRST_GUARD);
        initial.set([expected & 0xff, expected >>> 8], COMMUTED_RESULT - FIRST_GUARD);
        expect(await observe(monitor, done, `${label} done`)).toEqual([]);
        expect(await monitor.readMemory(FIRST_GUARD, LAST_GUARD), label).toEqual(initial);
      }
    } finally {
      await stopVice(runtime);
    }
  });
}, 120_000);
