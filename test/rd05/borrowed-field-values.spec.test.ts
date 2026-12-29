import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  profileSpan,
  readProfileArtifacts,
  withProfileProject,
} from "./profile-fixture.js";
import {
  expectLibraryAccounting,
  libraryFunctionBytes,
  libraryGlobalAddress,
} from "./source-library-fixture.js";
import type { LibraryArtifacts } from "./source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const LIBRARY = `module Library;
export struct Rec { a: byte; b: byte; w: word; tail: byte; }
export function sum(read: const Rec): byte { return read.a + read.b + read.tail; }
export function write(target: Rec, value: byte): void {
  target.a = value; target.b = value; target.tail = value;
}
export function readWord(words: const Rec): word { return words.w; }`;
const LEAVES = [
  { name: "sum", declaration: "read: const Rec", bytes: 24, cycles: 45 },
  { name: "write", declaration: "target: Rec", bytes: 25, cycles: 48 },
  { name: "readWord", declaration: "words: const Rec", bytes: 19, cycles: 36 },
] as const;

/**
 * Vary aggregate origins independently of value inputs. Ordinary RAM inputs keep scalar arguments
 * unknown at compile time, and the final NOP keeps every measured call returning normally.
 */
function gameSource(objects: readonly string[]): string {
  return `module Game;
import { Rec, sum, write, readWord } from Library;
${objects.map((name) => `let ${name}: Rec;`).join("\n")}
let sumResult: byte;
let wordResult: word;
function main(): void {
${objects
  .map(
    (name) => `  ${name}.a = 17; ${name}.b = 34;
  ${name}.w = $A1B2; ${name}.tail = 51;
  sumResult = sum(${name});
  wordResult = readWord(${name});
  write(${name}, byte(peekw($C004)));`,
  )
  .join("\n")}
  asm_nop();
}`;
}

/** Reject missing or fractional machine evidence rather than guessing an address. */
function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value))
    throw new TypeError("Expected integral machine evidence");
  return value;
}

/** Resolve parameter storage by declaration provenance, independently of generated label spelling. */
function parameterHome(artifacts: LibraryArtifacts, declaration: string, width = 2): number {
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
          expect(piece.byteLength).toBe(width);
          expect(piece.valueOffset).toBe(0);
          const machine = profileRecord(piece.machine);
          const start = integer(machine.start);
          expect(integer(machine.end) - start).toBe(width);
          expect(start).toBeGreaterThanOrEqual(width === 2 ? 0x200 : 2);
          expect(start < 0x100 || start >= 0x200, "No parameter home on the hardware stack").toBe(
            true,
          );
          expect(start + width).toBeLessThanOrEqual(0xd000);
          return start;
        });
    });
  });
  expect(homes, declaration).toHaveLength(1);
  return homes[0]!;
}

/** Charge every linked instruction using official NMOS widths and nominal cycles. */
function decode(bytes: readonly number[]) {
  const forms: Readonly<Record<number, readonly [number, number]>> = {
    0x18: [1, 2],
    0x60: [1, 6],
    0x65: [2, 3],
    0x69: [2, 2],
    0x6d: [3, 4],
    0x71: [2, 5],
    0x84: [2, 3],
    0x85: [2, 3],
    0x86: [2, 3],
    0x88: [1, 2],
    0x8a: [1, 2],
    0x8c: [3, 4],
    0x8d: [3, 4],
    0x8e: [3, 4],
    0x91: [2, 6],
    0x98: [1, 2],
    0xa0: [2, 2],
    0xa2: [2, 2],
    0xa4: [2, 3],
    0xa5: [2, 3],
    0xa6: [2, 3],
    0xa8: [1, 2],
    0xa9: [2, 2],
    0xaa: [1, 2],
    0xac: [3, 4],
    0xad: [3, 4],
    0xae: [3, 4],
    0xb1: [2, 5],
    0xc8: [1, 2],
  };
  const instructions: { opcode: number; operand: number; cycles: number }[] = [];
  for (let offset = 0; offset < bytes.length; ) {
    const opcode = bytes[offset]!;
    const form = forms[opcode];
    if (form === undefined || offset + form[0] > bytes.length)
      throw new Error(`Not a complete supported official NMOS instruction: ${opcode}`);
    const [width, cycles] = form;
    const operand =
      width === 1 ? -1 : bytes[offset + 1]! + (width === 3 ? 256 * bytes[offset + 2]! : 0);
    instructions.push({ opcode, operand, cycles });
    offset += width;
  }
  return instructions;
}

/** Encode a linked absolute operand in the processor's little-endian byte order. */
function absolute(opcode: number, address: number): number[] {
  return [opcode, address & 0xff, address >>> 8];
}

/** Keep the complete ten-byte, fourteen-cycle base staging in every expert reference. */
function stage(home: number, pointer: number): number[] {
  return [...absolute(0xad, home), 0x85, pointer, ...absolute(0xad, home + 1), 0x85, pointer + 1];
}

// Two distinct caller objects keep the borrowed base a runtime input, not a single fixed origin.
// One origin may instead use direct operands; both forms retain their complete expert budgets.
it.each(["runtime-borrow", "single-origin"] as const)(
  "%s: size field values meet the matching expert budgets",
  async (shape) => {
    const source = gameSource(shape === "runtime-borrow" ? ["object", "other"] : ["object"]);
    await withProfileProject(source, PROFILE, async (project, root) => {
      await writeFile(join(root, "src/library.blend"), LIBRARY);
      const built = await buildProject({ project, optimization: "size" });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      expect(artifacts.memory).toMatchObject({ profileId: PROFILE, acmeReconciled: true });
      expectLibraryAccounting(artifacts);
      for (const leaf of LEAVES) {
        const bytes = libraryFunctionBytes(artifacts, `src/library.blend::Library.${leaf.name}`);
        const instructions = decode(bytes);
        const indirect = instructions.find(({ opcode }) => [0xb1, 0x71, 0x91].includes(opcode));
        if (shape === "runtime-borrow")
          expect(
            indirect,
            `${leaf.name}: two distinct objects require a runtime borrowed base`,
          ).toBeDefined();
        const valueHome = leaf.name === "write" ? parameterHome(artifacts, "value: byte", 1) : 0;
        const valueLoad = valueHome < 0x100 ? [0xa5, valueHome] : absolute(0xad, valueHome);
        let expected: number[];
        let byteBudget: number;
        let cycleBudget: number;
        if (indirect !== undefined) {
          const pointer = indirect.operand;
          expect(pointer).toBeGreaterThanOrEqual(2);
          expect(pointer).toBeLessThanOrEqual(0xfe);
          const home = parameterHome(artifacts, leaf.declaration);
          const suffix =
            leaf.name === "sum"
              ? [
                  0xa0,
                  0,
                  0xb1,
                  pointer,
                  0xc8,
                  0x18,
                  0x71,
                  pointer,
                  0xa0,
                  4,
                  0x18,
                  0x71,
                  pointer,
                  0x60,
                ]
              : leaf.name === "write"
                ? [
                    ...valueLoad,
                    0xa0,
                    0,
                    0x91,
                    pointer,
                    0xc8,
                    0x91,
                    pointer,
                    0xa0,
                    4,
                    0x91,
                    pointer,
                    0x60,
                  ]
                : [0xa0, 3, 0xb1, pointer, 0xaa, 0x88, 0xb1, pointer, 0x60];
          // Staging is 10 bytes/14 cycles. Indexed reads/ADC cost 2/5 (+1 on crossing),
          // stores 2/6, immediate Y 2/2, register/CLC 1/2, absolute value 3/4, RTS 1/6.
          // Suffixes are sum 14/31, write 15/34 and high-first word 9/22.
          expected = [...stage(home, pointer), ...suffix];
          byteBudget = leaf.bytes;
          cycleBudget = leaf.cycles;
        } else {
          const object = libraryGlobalAddress(
            artifacts,
            source,
            "object: Rec",
            5,
            "src/game.blend",
          );
          expected =
            leaf.name === "sum"
              ? [
                  ...absolute(0xad, object),
                  0x18,
                  ...absolute(0x6d, object + 1),
                  0x18,
                  ...absolute(0x6d, object + 4),
                  0x60,
                ]
              : leaf.name === "write"
                ? [
                    ...valueLoad,
                    ...absolute(0x8d, object),
                    ...absolute(0x8d, object + 1),
                    ...absolute(0x8d, object + 4),
                    0x60,
                  ]
                : [...absolute(0xad, object + 2), ...absolute(0xae, object + 3), 0x60];
          // Sum: three absolute reads 9/12, two CLC 2/4, RTS 1/6 => 12/22.
          // Word: LDA/LDX absolute 6/8 and RTS 1/6 => 7/14.
          // Write: one value load 3/4 (ZP 2/3), three STA 9/12 and RTS 1/6.
          byteBudget = leaf.name === "sum" ? 12 : leaf.name === "write" ? valueLoad.length + 10 : 7;
          cycleBudget =
            leaf.name === "sum" ? 22 : leaf.name === "write" ? (valueHome < 0x100 ? 21 : 22) : 14;
        }
        expect.soft(bytes, leaf.name).toEqual(expected);
        expect.soft(bytes.length, leaf.name).toBeLessThanOrEqual(byteBudget);
        expect
          .soft(
            instructions.reduce((sum, op) => sum + op.cycles, 0),
            leaf.name,
          )
          .toBeLessThanOrEqual(cycleBudget);
      }
    });
  },
  30_000,
);
