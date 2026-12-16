import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { libraryEntry, libraryFunctionBytes } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
/**
 * An arm's raw store may address the borrowed record, so its final field read
 * cannot move ahead of that store merely because both arms select the same field.
 */
const LIBRARY = `module Library;
export struct Rec { a: byte; b: byte; c: byte; }
export function same(r: const Rec): void {
  poke($C200, r.b);
  if (r.b == 0) { poke($C201, 17); poke($C205, r.b); }
  else { poke($C202, 34); poke($C205, r.b); }
}
export function up(r: const Rec): void {
  poke($C200, r.b);
  if (r.b == 0) { poke($C201, 17); poke($C205, r.c); }
  else { poke($C202, 34); poke($C205, r.c); }
}
export function down(r: const Rec): void {
  poke($C200, r.b);
  if (r.b == 0) { poke($C201, 17); poke($C205, r.a); }
  else { poke($C202, 34); poke($C205, r.a); }
}
export function flags(r: const Rec): void {
  poke($C200, r.b);
  if (r.c == 0) { poke($C203, 17); } else { poke($C203, 34); }
  if (sbyte(r.a) < 0) { poke($C204, 51); } else { poke($C204, 68); }
}
`;
const SOURCE = `module Game;
import { Rec, same, up, down, flags } from Library;
place(at: $C100) let object: Rec;
place(at: $C110) let other: Rec;
function main(): void {
  object.a = peek($C300); object.b = peek($C301); object.c = peek($C302);
  other.a = peek($C310); other.b = peek($C311); other.c = peek($C312);
  same(object); up(object); down(object); flags(object);
  same(other); up(other); down(other); flags(other);
}
`;

/** Official NMOS opcode widths; dots reject undocumented encodings. */
const WIDTHS = [
  "12.. .22. 121. .33.",
  "22.. .22. 13.. .33.",
  "32.. 222. 121. 333.",
  "22.. .22. 13.. .33.",
  "12.. .22. 121. 333.",
  "22.. .22. 13.. .33.",
  "12.. .22. 121. 333.",
  "22.. .22. 13.. .33.",
  ".2.. 222. 1.1. 333.",
  "22.. 222. 131. .3..",
  "222. 222. 121. 333.",
  "22.. 222. 131. 333.",
  "22.. 222. 121. 333.",
  "22.. .22. 13.. .33.",
  "22.. 222. 121. 333.",
  "22.. .22. 13.. .33.",
]
  .join("")
  .replaceAll(" ", "");

/** One instruction at an offset relative to its public function entry. */
interface Instruction {
  /** Byte offset of the opcode. */
  readonly offset: number;
  /** Official NMOS opcode. */
  readonly opcode: number;
  /** Encoded length in bytes. */
  readonly width: number;
  /** Unsigned operand, or undefined for implied instructions. */
  readonly operand: number | undefined;
}

/** Decode on instruction boundaries so operand bytes cannot masquerade as LDY or INY. */
function decode(bytes: readonly number[]): Map<number, Instruction> {
  const code = new Map<number, Instruction>();
  for (let offset = 0; offset < bytes.length; ) {
    const opcode = bytes[offset]!;
    const width = Number(WIDTHS[opcode]);
    if (!Number.isInteger(width) || width < 1 || offset + width > bytes.length)
      throw new Error(`Invalid official NMOS instruction at function+${offset}`);
    const operand =
      width === 1 ? undefined : bytes[offset + 1]! + (width === 3 ? 256 * bytes[offset + 2]! : 0);
    code.set(offset, { offset, opcode, width, operand });
    offset += width;
  }
  return code;
}

/** Return both possible branch successors without assuming which source input is supplied. */
function successors(instruction: Instruction, entry: number): number[] {
  const next = instruction.offset + instruction.width;
  if ((instruction.opcode & 0x1f) === 0x10) {
    const displacement = instruction.operand!;
    return [next, next + (displacement < 128 ? displacement : displacement - 256)];
  }
  if (instruction.opcode === 0x4c) return [instruction.operand! - entry];
  if ([0x60, 0x40].includes(instruction.opcode)) return [];
  if (instruction.opcode === 0x6c) throw new Error("Unexpected indirect jump in a leaf witness");
  return [next];
}

/**
 * Collect every possible incoming Y value from the assembled control-flow edges.
 * Calls and unknown Y writers invalidate knowledge; a disagreeing join is not a
 * constant. Only Y is modelled: runtime tests independently check flag consumers.
 */
function incomingY(code: ReadonlyMap<number, Instruction>, entry: number) {
  const incoming = new Map<number, Set<number | undefined>>();
  const pending: [number, number | undefined][] = [[0, undefined]];
  while (pending.length > 0) {
    const [offset, y] = pending.pop()!;
    const instruction = code.get(offset);
    if (instruction === undefined) throw new Error(`Control flow leaves the leaf at +${offset}`);
    const values = incoming.get(offset) ?? new Set<number | undefined>();
    if (values.has(y)) continue;
    values.add(y);
    incoming.set(offset, values);
    let after = y;
    if (instruction.opcode === 0xa0) after = instruction.operand;
    if ([0xa4, 0xac, 0xb4, 0xbc, 0xa8, 0x20].includes(instruction.opcode)) after = undefined;
    if (instruction.opcode === 0xc8 && after !== undefined) after = (after + 1) & 255;
    if (instruction.opcode === 0x88 && after !== undefined) after = (after - 1) & 255;
    for (const next of successors(instruction, entry)) pending.push([next, after]);
  }
  return incoming;
}

/** Require a selected field read downstream of each side of the first conditional edge. */
function expectFieldOnBothEdges(
  code: ReadonlyMap<number, Instruction>,
  incoming: ReturnType<typeof incomingY>,
  entry: number,
  field: number,
): void {
  const branch = [...code.values()].find(({ opcode }) => (opcode & 0x1f) === 0x10);
  expect(branch, "the input-dependent field test retains a conditional edge").toBeDefined();
  if (branch === undefined) throw new Error("Missing conditional edge");
  for (const start of successors(branch, entry)) {
    const pending = [start];
    const visited = new Set<number>();
    let found = false;
    while (pending.length > 0) {
      const offset = pending.pop()!;
      if (visited.has(offset)) continue;
      visited.add(offset);
      const instruction = code.get(offset);
      if (instruction === undefined) throw new Error("Missing conditional successor");
      const values = incoming.get(offset);
      if (instruction.opcode === 0xb1 && values?.size === 1 && values.has(field)) found = true;
      pending.push(...successors(instruction, entry));
    }
    expect(found, `edge at +${start} reaches a borrowed field read with Y=${field}`).toBe(true);
  }
}

// Known Y survives stores and conditional edges; adjacent offsets need one-byte INY/DEY.
it.each(["size", "balanced"] as const)(
  "%s should reuse a known borrowed-field index across fall-through and branch edges",
  async (optimization) => {
    await withProfileProject(SOURCE, PROFILE, async (project, root) => {
      await writeFile(join(root, "src/library.blend"), LIBRARY);
      const built = await buildProject({ project, optimization });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      for (const [name, field, step] of [
        ["same", 1, undefined],
        ["up", 2, 0xc8],
        ["down", 0, 0x88],
      ] as const) {
        const qualified = `src/library.blend::Library.${name}`;
        const entry = libraryEntry(artifacts, qualified);
        const code = decode(libraryFunctionBytes(artifacts, qualified));
        const incoming = incomingY(code, entry);
        expect([...code.values()].some(({ opcode }) => opcode === 0xb1)).toBe(true);
        for (const instruction of code.values()) {
          if (instruction.opcode !== 0xa0) continue;
          const values = incoming.get(instruction.offset);
          if (values?.size !== 1) continue;
          const previous = [...values][0];
          if (previous === undefined) continue;
          expect(
            [previous, (previous + 1) & 255, (previous - 1) & 255],
            `${name}+${instruction.offset}: reuse Y or adjust it by one instead of LDY`,
          ).not.toContain(instruction.operand);
        }
        if (step !== undefined) {
          expect(
            [...code.values()].some(({ opcode }) => opcode === step),
            name,
          ).toBe(true);
        }
        expectFieldOnBothEdges(code, incoming, entry, field);
      }
    });
  },
  120_000,
);
