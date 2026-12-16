import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import type { BuildSuccess } from "@blend65/compiler";
import { expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import {
  profileRecord,
  profileRecords,
  profileSpan,
  readProfileArtifacts,
  withProfileProject,
} from "./profile-fixture.js";
import {
  expectLibraryAccounting,
  libraryEntry,
  libraryFunctionBytes,
  libraryGlobalAddress,
  withLibraryVice,
} from "./source-library-fixture.js";
import type { LibraryArtifacts } from "./source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const INPUTS = [
  { a: 17, b: 34, tail: 51, w: 0xa1b2, value: 197 },
  { a: 250, b: 20, tail: 40, w: 0x80ff, value: 0 },
  { a: 255, b: 255, tail: 255, w: 0xff00, value: 255 },
];
const LIBRARY = `module Library;
export struct Rec { a: byte; b: byte; w: word; tail: byte; }
export function sum(read: const Rec): byte { return read.a + read.b + read.tail; }
export function write(target: Rec, value: byte): void {
  target.a = value; target.b = value; target.tail = value;
}
export function readWord(words: const Rec): word { return words.w; }
export function across(root: const Rec, other: Rec): byte {
  let first: byte = root.a;
  write(other, 19);
  return first + root.tail;
}`;
const SOURCE = `module Game;
import { Rec, sum, write, readWord, across } from Library;
place(at: $C0FD) let leftGuard: byte = 166;
place(at: $C0FE) let object: Rec;
place(at: $C103) let rightGuard: byte = 89;
place(at: $C10F) let otherLeftGuard: byte = 60;
place(at: $C110) let other: Rec;
place(at: $C115) let otherRightGuard: byte = 195;
let sumResult: byte;
let wordResult: word;
let acrossResult: byte;
function main(): void {
  asm_sei();
${INPUTS.map(
  ({ a, b, tail, w, value }) => `  object.a = ${a}; object.b = ${b};
  object.w = ${w}; object.tail = ${tail};
  other.a = 77; other.b = 88; other.w = $D3E4; other.tail = 99;
  sumResult = sum(object);
  wordResult = readWord(object);
  write(object, ${value});
  acrossResult = across(object, other);
  sumResult = sum(other);
  wordResult = readWord(other);
  write(other, ${value});
  acrossResult = across(other, object);`,
).join("\n")}
  asm_cli();
}`;
const LEAVES = [
  { name: "sum", declaration: "read: const Rec", offsets: [0, 1, 4], store: false },
  { name: "write", declaration: "target: Rec", offsets: [0, 1, 4], store: true },
  { name: "readWord", declaration: "words: const Rec", offsets: [2, 3], store: false },
] as const;
const MODES = ["none", "size"] as const;
const qualified = (name: string) => `src/library.blend::Library.${name}`;

/** Reject missing or fractional machine evidence rather than guessing an address. */
function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value))
    throw new TypeError("Expected integral machine evidence");
  return value;
}

/** Keep both source modules and the exact successful generation alive during inspection. */
async function withBuild(
  optimization: "none" | "size",
  inspect: (artifacts: LibraryArtifacts, built: BuildSuccess) => Promise<void>,
): Promise<void> {
  await withProfileProject(SOURCE, PROFILE, async (project, root) => {
    await writeFile(join(root, "src/library.blend"), LIBRARY);
    const built = await buildProject({ project, optimization });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const artifacts = await readProfileArtifacts(built);
    expect(artifacts.memory).toMatchObject({ profileId: PROFILE, acmeReconciled: true });
    expectLibraryAccounting(artifacts);
    await inspect(artifacts, built);
  });
}

/** Resolve one parameter's complete contiguous RAM home from its source declaration. */
function parameterHome(artifacts: LibraryArtifacts, declaration: string): number {
  const wanted = profileSpan(LIBRARY, declaration, 0, "src/library.blend");
  const sourceIndex = profileRecords(artifacts.debug.sources).findIndex(
    ({ path }) => path === wanted.sourceId,
  );
  expect(sourceIndex).toBeGreaterThanOrEqual(0);
  const symbols = profileRecords(artifacts.debug.symbols);
  const locations = profileRecords(artifacts.debug.locations);
  const homes = symbols.flatMap((symbol, symbolIndex) => {
    const origin = profileRecord(symbol.origin);
    if (origin.kind !== "source") return [];
    const span = profileRecord(origin.span);
    if (
      span.sourceIndex !== sourceIndex ||
      integer(span.startByte) < wanted.start ||
      integer(span.endByte) > wanted.end
    )
      return [];
    if (!Array.isArray(symbol.locationIndexes)) throw new TypeError("Missing parameter locations");
    return symbol.locationIndexes.flatMap((index) => {
      const location = locations[integer(index)]!;
      expect(location.symbolIndex).toBe(symbolIndex);
      const availability = profileRecord(location.availability);
      if (availability.kind !== "available") return [];
      return profileRecords(availability.pieces)
        .filter((piece) => piece.kind === "memory")
        .map((piece) => {
          expect(piece.byteLength).toBe(2);
          expect(piece.valueOffset).toBe(0);
          const machine = profileRecord(piece.machine);
          const start = integer(machine.start);
          expect(integer(machine.end) - start).toBe(2);
          expect(start).toBeGreaterThanOrEqual(0x200);
          expect(start + 2).toBeLessThanOrEqual(0xd000);
          return start;
        });
    });
  });
  expect(homes, declaration).toHaveLength(1);
  return homes[0]!;
}

/** Decode the complete straight-line NMOS routines without imposing a value-handling cost policy. */
function decode(bytes: readonly number[]) {
  const forms: readonly (readonly [number, readonly number[]])[] = [
    [1, [0x18, 0x60, 0x88, 0x8a, 0x98, 0xa8, 0xaa, 0xc8]],
    [2, [0x65, 0x69, 0x71, 0x84, 0x85, 0x86, 0x91, 0xa0, 0xa2, 0xa4, 0xa5, 0xa6, 0xa9, 0xb1]],
    [3, [0x20, 0x6d, 0x8c, 0x8d, 0x8e, 0xac, 0xad, 0xae]],
  ];
  const instructions: { opcode: number; operand: number }[] = [];
  for (let offset = 0; offset < bytes.length; ) {
    const opcode = bytes[offset]!;
    const width = forms.find(([, opcodes]) => opcodes.includes(opcode))?.[0];
    if (width === undefined || offset + width > bytes.length)
      throw new Error(`Not a complete supported official NMOS instruction: ${opcode}`);
    const operand =
      width === 1 ? -1 : bytes[offset + 1]! + (width === 3 ? 256 * bytes[offset + 2]! : 0);
    instructions.push({ opcode, operand });
    offset += width;
  }
  return instructions;
}

/** Prove both pointer bytes are copied once from the original home, before any field access. */
function expectStaging(instructions: ReturnType<typeof decode>, home: number): void {
  const accesses = instructions.filter(({ opcode }) => [0xb1, 0x71, 0x91].includes(opcode));
  const pointer = integer(accesses[0]?.operand);
  expect(pointer).toBeGreaterThanOrEqual(2);
  expect(pointer).toBeLessThanOrEqual(0xfe);
  expect(accesses.every(({ operand }) => operand === pointer)).toBe(true);
  const writes = instructions.filter(({ opcode }) =>
    [0x84, 0x85, 0x86, 0x8c, 0x8d, 0x8e].includes(opcode),
  );
  expect(writes.filter(({ operand }) => operand === home || operand === home + 1)).toEqual([]);
  for (const lane of [0, 1]) {
    expect(
      instructions.filter(({ opcode, operand }) => opcode === 0xad && operand === home + lane),
    ).toHaveLength(1);
    const stores = writes.filter(({ operand }) => operand === pointer + lane);
    expect(stores).toHaveLength(1);
    const index = instructions.indexOf(stores[0]!);
    expect(index).toBeLessThan(instructions.indexOf(accesses[0]!));
    expect(stores[0]!).toMatchObject({ opcode: 0x85 });
    expect(instructions[index - 1]).toMatchObject({ opcode: 0xad, operand: home + lane });
  }
}

/** Recover constant field selections; unrelated Y use must be overwritten before a borrowed access. */
function fieldOffsets(instructions: ReturnType<typeof decode>): number[] {
  let y: number | undefined;
  const offsets: number[] = [];
  for (const { opcode, operand } of instructions) {
    if ([0xa4, 0xac, 0xa8].includes(opcode)) y = undefined;
    if (opcode === 0xa0) y = operand;
    if ((opcode === 0xc8 || opcode === 0x88) && y !== undefined)
      y = (y + (opcode === 0xc8 ? 1 : -1)) & 255;
    if ([0xb1, 0x71, 0x91].includes(opcode)) {
      expect(
        y,
        "Each field access uses immediate Y or INY/DEY from a known constant",
      ).toBeDefined();
      offsets.push(integer(y));
    }
  }
  return offsets;
}

// Both modes reuse one unmodified base; unoptimized value spills do not change addressing legality.
it("stages each borrowed base once and selects constant fields through Y in none and size", async () => {
  const sizes = new Map<string, number>();
  for (const mode of MODES)
    await withBuild(mode, async (artifacts) => {
      for (const leaf of LEAVES) {
        const bytes = libraryFunctionBytes(artifacts, qualified(leaf.name));
        const instructions = decode(bytes);
        const accesses = instructions.filter(({ opcode }) => [0xb1, 0x71, 0x91].includes(opcode));
        const home = parameterHome(artifacts, leaf.declaration);
        expectStaging(instructions, home);
        expect(
          accesses.every(({ opcode }) => (leaf.store ? opcode === 0x91 : opcode !== 0x91)),
        ).toBe(true);
        expect(instructions.filter(({ opcode }) => opcode === 0x20)).toEqual([]);
        expect(instructions.filter(({ opcode }) => opcode === 0x60)).toHaveLength(1);
        expect(instructions.at(-1)?.opcode).toBe(0x60);
        expect(fieldOffsets(instructions).sort((a, b) => a - b)).toEqual(leaf.offsets);
        if (mode === "none") sizes.set(leaf.name, bytes.length);
        else expect.soft(bytes.length, leaf.name).toBeLessThanOrEqual(sizes.get(leaf.name)!);
      }
    });
}, 60_000);

// Calls invalidate staged address state even when the caller's borrowed home remains live.
it.each(MODES)(
  "%s: restages the borrowed base after a call addressing another object",
  async (mode) => {
    await withBuild(mode, async (artifacts) => {
      const instructions = decode(libraryFunctionBytes(artifacts, qualified("across")));
      const calls = instructions.filter(({ opcode }) => opcode === 0x20);
      expect(calls.map(({ operand }) => operand)).toEqual([
        libraryEntry(artifacts, qualified("write")),
      ]);
      const call = instructions.indexOf(calls[0]!);
      const home = parameterHome(artifacts, "root: const Rec");
      const regions = [instructions.slice(0, call), instructions.slice(call + 1)];
      for (const [index, region] of regions.entries()) {
        expectStaging(region, home);
        expect(fieldOffsets(region)).toEqual([index === 0 ? 0 : 4]);
      }
    });
  },
  30_000,
);

/** Read the real JSR return link so parameter preservation is checked before caller frame reuse. */
async function returnAddress(monitor: ViceMonitor): Promise<number> {
  const { sp } = await monitor.readCpuRegisters();
  const low = await monitor.readMemory(0x100 + ((sp + 1) & 255), 0x100 + ((sp + 1) & 255));
  const high = await monitor.readMemory(0x100 + ((sp + 2) & 255), 0x100 + ((sp + 2) & 255));
  return (low[0]! + 256 * high[0]! + 1) & 0xffff;
}

// A source-placed object crosses a RAM page; reads, writes, call invalidation and guards stay correct.
it.each(MODES)(
  "%s: preserves field values, word ABI, neighbours and borrowed homes in serial VICE",
  async (mode) => {
    await withBuild(mode, async (artifacts, built) => {
      expect(libraryGlobalAddress(artifacts, SOURCE, "object: Rec", 5, "src/game.blend")).toBe(
        0xc0fe,
      );
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        for (const input of INPUTS) {
          const object = [166, input.a, input.b, input.w & 255, input.w >>> 8, input.tail, 89];
          const other = [60, 77, 88, 0xe4, 0xd3, 99, 195];
          /** The second call group swaps the records; both arrays track writes in source order. */
          const calls = [
            {
              record: object,
              neighbour: other,
              pointer: [0xfe, 0xc0],
              neighbourPointer: [0x10, 0xc1],
            },
            {
              record: other,
              neighbour: object,
              pointer: [0x10, 0xc1],
              neighbourPointer: [0xfe, 0xc0],
            },
          ].flatMap((call) =>
            ["sum", "readWord", "write", "across"].map((name) => ({ ...call, name })),
          );
          for (const { name, record, neighbour, pointer, neighbourPointer } of calls) {
            await stopAt(libraryEntry(artifacts, qualified(name)));
            const declarations =
              name === "across"
                ? ["root: const Rec", "other: Rec"]
                : [LEAVES.find((leaf) => leaf.name === name)!.declaration];
            const homes = declarations.map((declaration) => parameterHome(artifacts, declaration));
            for (const [index, home] of homes.entries())
              expect([...(await monitor.readMemory(home, home + 1))]).toEqual(
                index === 0 ? pointer : neighbourPointer,
              );
            const returned = await returnAddress(monitor);
            const traces: number[] = [];
            try {
              for (const home of homes)
                traces.push(await monitor.setAccessTracepointRange(home, home + 1, "store"));
              monitor.takeCheckpointHits();
              await stopAt(returned);
              expect(monitor.takeCheckpointHits().filter((id) => traces.includes(id))).toEqual([]);
              for (const [index, home] of homes.entries())
                expect([...(await monitor.readMemory(home, home + 1))]).toEqual(
                  index === 0 ? pointer : neighbourPointer,
                );
              const registers = await monitor.readCpuRegisters();
              if (name === "sum")
                expect(registers.a).toBe((record[1]! + record[2]! + record[5]!) & 255);
              if (name === "readWord")
                expect([registers.a, registers.x]).toEqual([record[3], record[4]]);
              if (name === "write") for (const lane of [1, 2, 5]) record[lane] = input.value;
              if (name === "across") {
                expect(registers.a).toBe((record[1]! + record[5]!) & 255);
                for (const lane of [1, 2, 5]) neighbour[lane] = 19;
              }
              expect([...(await monitor.readMemory(0xc0fd, 0xc103))]).toEqual(object);
              expect([...(await monitor.readMemory(0xc10f, 0xc115))]).toEqual(other);
            } finally {
              for (const trace of traces) await monitor.deleteCheckpoint(trace);
            }
          }
        }
      });
    });
  },
  180_000,
);
