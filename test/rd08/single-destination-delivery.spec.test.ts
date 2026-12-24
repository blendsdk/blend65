import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { linkedRoutine } from "./call-linkage-support.js";
import { cost, readMnemonics } from "./emitted-routine-support.js";
import type { Artifacts, Instruction } from "./emitted-routine-support.js";

/**
 * A value should go from where it is produced straight to its only
 * destination, the way an expert writes it, instead of being parked in a
 * temporary and read back once. Group S covers values whose source can
 * simply be read where it lives; group R covers producers, such as volatile
 * reads, calls and arithmetic, that can store their result directly where it
 * is needed.
 *
 * Most cases call `touch()`, a small function that changes one memory byte,
 * around the code measured. A callee need not preserve any register, so a
 * value that must survive that call really lives in memory, and the
 * measured piece is exactly the work of one delivery. The measurement needs
 * `touch()` to remain a call, and says so when it is placed inline instead;
 * the limits also count entering the functions that receive a value.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const COSTED = ["size", "speed"] as const;
type Mode = (typeof COSTED)[number];

const SOURCE = `module Game;
struct Point { x: word; y: byte; }
let result: word;
let result2: word;
let resultByte: byte;
let score: byte;
let counter: word = 0;
function touch(): void { poke($C1F0, peek($C1F0) + 1); }
function sink(value: word): void { result2 = result2 + value; }
function show(p: Point): void { result2 = result2 + p.x; resultByte = p.y; }
function next(): word { counter += 3; return counter; }
function make(): Point { return { x: $1234, y: 7 }; }
function fieldCopy(): void {
  let p: Point = { x: peekw($C000), y: peek($C002) };
  touch();
  result = p.x;
}
function literalLocal(): void {
  let p: Point = { x: $1234, y: 7 };
  show(p);
}
function literalReturn(): void {
  let p: Point = make();
  show(p);
}
function operandParam(x: word): void { result = x & $FFF8; }
function operandLocal(): void {
  let v: word = peekw($C000);
  touch();
  result = v & $FFF8;
}
function passOn(): void {
  let v: word = peekw($C000);
  touch();
  sink(v);
}
function volatileRecord(): void {
  let p: Point = { x: peekw($C000), y: peek($C002) };
  touch();
  result = p.x;
  resultByte = p.y;
}
function callResult(): void {
  let v: word = next();
  touch();
  result = v;
}
function computed(): void {
  let a: word = peekw($C000);
  let b: word = peekw($C002);
  touch();
  let s: word = a + b;
  let m: word = a & b;
  touch();
  result = s;
  result2 = m;
}
function decimal(): void {
  let s: byte = peek($C004);
  let t: byte = peek($C005);
  touch();
  score = bcd_add(s, t);
}
function main(): void {
  fieldCopy();
  literalLocal();
  literalReturn();
  operandParam(peekw($C006));
  operandParam(peekw($C008));
  operandLocal();
  passOn();
  volatileRecord();
  callResult();
  computed();
  decimal();
  let q: Point = make();
  show(q);
  sink(next());
}`;

const builds = new Map<Mode, Artifacts>();

beforeAll(async () => {
  for (const mode of COSTED) {
    await withProfileProject(SOURCE, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization: mode });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      builds.set(mode, await readProfileArtifacts(built));
    });
  }
}, 300_000);

/** A finished build in one mode. */
function build(mode: Mode): Artifacts {
  const artifacts = builds.get(mode);
  if (artifacts === undefined) throw new Error(`Missing ${mode} build`);
  return artifacts;
}

/** Which part of a case function is measured. */
type Piece = "whole" | "before touch" | "after touch" | "between touches";

/**
 * The measured instructions of one case function. A trailing `RTS` is the
 * function's own return, not delivery work, and is left out; a call or a
 * jump into another function stays in. Calls to `touch()` bound the piece and
 * are never part of it.
 */
function piece(artifacts: Artifacts, caller: string, part: Piece): Instruction[] {
  const routine = linkedRoutine(artifacts, caller);
  const touch = linkedRoutine(artifacts, "touch").entry;
  let code = routine.decoded.map(({ instruction }) => instruction);
  if (code.at(-1)?.mnemonic === "rts") code = code.slice(0, -1);
  const touches = code.flatMap((instruction, position) =>
    ["jsr", "jmp"].includes(instruction.mnemonic) && instruction.address === touch
      ? [position]
      : [],
  );
  const needed = part === "whole" ? 0 : part === "between touches" ? 2 : 1;
  expect(
    touches.length,
    `${caller} calls touch() where the source does:\n${routine.lines.join("\n")}`,
  ).toBeGreaterThanOrEqual(needed);
  switch (part) {
    case "whole":
      return code;
    case "before touch":
      return code.slice(0, touches[0]);
    case "after touch":
      return code.slice(touches.at(-1)! + 1);
    case "between touches":
      return code.slice(touches[0]! + 1, touches[1]);
  }
}

/** Instructions that read a fixed memory byte. */
function readsMemory(instruction: Instruction): boolean {
  return (
    readMnemonics.has(instruction.mnemonic) &&
    (instruction.mode === "absolute" || instruction.mode === "zeroPage")
  );
}

/** Instructions that write a fixed memory byte. */
function writesMemory(instruction: Instruction): boolean {
  return (
    ["sta", "stx", "sty"].includes(instruction.mnemonic) &&
    (instruction.mode === "absolute" || instruction.mode === "zeroPage")
  );
}

/** Addresses a piece stores and then reads back, which is what a temporary looks like. */
function readBack(sequence: readonly Instruction[]): number[] {
  const written = new Set<number>();
  const found: number[] = [];
  for (const instruction of sequence) {
    if (readsMemory(instruction) && written.has(instruction.address!))
      found.push(instruction.address!);
    if (writesMemory(instruction)) written.add(instruction.address!);
  }
  return found;
}

/** Show a piece in a failure message. */
function shown(sequence: readonly Instruction[]): string {
  return sequence.map((instruction) => instruction.text).join("\n");
}

/** Encoded bytes of a piece; zero-page indirect forms are two bytes. */
function bytesOf(sequence: readonly Instruction[]): number {
  return sequence.reduce(
    (total, instruction) =>
      total +
      (instruction.mode === "other" && instruction.mnemonic !== "jmp"
        ? 2
        : cost(instruction).bytes),
    0,
  );
}

/**
 * Expert sequences with every variable, frame slot and parameter in absolute
 * memory. Zero-page homes, registers or a value that disappears only make
 * them cheaper, and anything cheaper is accepted. MOS sizes: `LDA`/`STA`/
 * `STX`/`ADC`/`AND` absolute 3 bytes, immediate 2, `(zp),Y` 2, `CLC`/`SED`/
 * `CLD`/`INY` 1, `JSR` and `JMP` 3.
 *
 * Group S
 * - `result = p.x` from a local record: LDA p.x; STA result; LDA p.x+1;
 *   STA result+1. 4 instructions, 12 bytes.
 * - `let p = { x: $1234, y: 7 }; show(p)`: LDA #$34; STA p; LDA #$12;
 *   STA p+1; LDA #7; STA p+2 (6, 15 bytes), then the record's address for the
 *   by-reference parameter: LDA #<p; STA ptr; LDA #>p; STA ptr+1 (4, 10
 *   bytes), then enter show (3). 11 instructions, 28 bytes.
 * - `return { x: $1234, y: 7 }` into the caller's record: through a
 *   destination pointer, LDY #0; LDA #$34; STA (d),Y; INY; LDA #$12;
 *   STA (d),Y; INY; LDA #7; STA (d),Y is 9 instructions, 16 bytes; to a fixed
 *   destination, three immediate loads and absolute stores are 6, 15. The
 *   limit is 9 instructions and 16 bytes, which both meet.
 * - `let p = make(); show(p)`: the caller's record is the destination, so
 *   LDA #<p; STA d; LDA #>p; STA d+1 (4, 10 bytes); JSR make (3); then the
 *   record's address for show, 4 instructions and 10 bytes, and enter show
 *   (3). 10 instructions, 26 bytes, with no copy of the returned record.
 * - `result = x & $FFF8` for a parameter or a local: LDA x; AND #$F8;
 *   STA result; LDA x+1; STA result+1, the high byte's AND #$FF being the
 *   identity. 5 instructions, 14 bytes.
 * - `sink(v)`: LDA v; STA p; LDA v+1; STA p+1; enter sink. 5 instructions,
 *   15 bytes.
 *
 * Group R
 * - `let p = { x: peekw($C000), y: peek($C002) }`: LDA $C000; STA p;
 *   LDA $C001; STA p+1; LDA $C002; STA p+2. 6 instructions, 18 bytes, with
 *   both bytes of the first read before the second read.
 * - `let v = next()`: JSR next; STA v; STX v+1 for the word returned in A and
 *   X. 3 instructions, 9 bytes.
 * - `let s = a + b; let m = a & b`: LDA a; CLC; ADC b; STA s; LDA a+1;
 *   ADC b+1; STA s+1 (7, 19 bytes), then LDA a; AND b; STA m; LDA a+1;
 *   AND b+1; STA m+1 (6, 18 bytes). 13 instructions, 37 bytes.
 * - `score = bcd_add(s, t)`: SED; CLC; LDA s; ADC t; CLD; STA score, in
 *   either order of the last two. 6 instructions, 12 bytes.
 */
const CASES = [
  {
    group: "S",
    name: "a word field of a local record copied to a module variable",
    caller: "fieldCopy",
    part: "after touch",
    instructions: 4,
    bytes: 12,
  },
  {
    group: "S",
    name: "a constant record literal into a local passed on",
    caller: "literalLocal",
    part: "whole",
    instructions: 11,
    bytes: 28,
  },
  {
    group: "S",
    name: "a constant record literal returned",
    caller: "make",
    part: "whole",
    instructions: 9,
    bytes: 16,
  },
  {
    group: "S",
    name: "a returned record received in a local passed on",
    caller: "literalReturn",
    part: "whole",
    instructions: 10,
    bytes: 26,
  },
  {
    group: "S",
    name: "a word parameter as an operand",
    caller: "operandParam",
    part: "whole",
    instructions: 5,
    bytes: 14,
  },
  {
    group: "S",
    name: "a word local as an operand",
    caller: "operandLocal",
    part: "after touch",
    instructions: 5,
    bytes: 14,
  },
  {
    group: "S",
    name: "a word local passed on unchanged",
    caller: "passOn",
    part: "after touch",
    instructions: 5,
    bytes: 15,
  },
  {
    group: "R",
    name: "a record filled from volatile reads",
    caller: "volatileRecord",
    part: "before touch",
    instructions: 6,
    bytes: 18,
  },
  {
    group: "R",
    name: "a word call result kept across another call",
    caller: "callResult",
    part: "before touch",
    instructions: 3,
    bytes: 9,
  },
  {
    group: "R",
    name: "computed words kept across a call",
    caller: "computed",
    part: "between touches",
    instructions: 13,
    bytes: 37,
  },
  {
    group: "R",
    name: "a BCD sum stored in a byte variable",
    caller: "decimal",
    part: "after touch",
    instructions: 6,
    bytes: 12,
  },
] as const;

for (const group of ["S", "R"] as const) {
  describe(`group ${group}`, () => {
    for (const { name, caller, part, instructions, bytes } of CASES.filter(
      (entry) => entry.group === group,
    )) {
      describe(name, () => {
        // Every check reports on its own, so one failure does not hide the rest.
        it.each(COSTED)("should deliver straight to the destination in %s", (mode) => {
          const sequence = piece(build(mode), caller, part);
          expect.soft(readBack(sequence), `temporaries in:\n${shown(sequence)}`).toEqual([]);
          expect
            .soft(sequence.length, `instructions in:\n${shown(sequence)}`)
            .toBeLessThanOrEqual(instructions);
          expect
            .soft(bytesOf(sequence), `bytes in:\n${shown(sequence)}`)
            .toBeLessThanOrEqual(bytes);
        });
      });
    }
  });
}

describe("volatile record fill", () => {
  it.each(COSTED)(
    "should read each volatile byte once, the first word before the byte, in %s",
    (mode) => {
      const sequence = piece(build(mode), "volatileRecord", "before touch");
      const reads = sequence
        .filter(
          (instruction) =>
            readsMemory(instruction) &&
            instruction.address! >= 0xc000 &&
            instruction.address! <= 0xc002,
        )
        .map((instruction) => instruction.address!);
      expect(
        [...reads].sort((a, b) => a - b),
        shown(sequence),
      ).toEqual([0xc000, 0xc001, 0xc002]);
      expect(reads.at(-1), shown(sequence)).toBe(0xc002);
    },
  );
});
