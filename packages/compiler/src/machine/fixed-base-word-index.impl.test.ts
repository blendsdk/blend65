import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineInstruction, MachineProgram } from "./machine-types.js";

/** One small program whose word counter comes from memory the program never writes. */
function program(declarations: string, body: string, local = ""): string {
  return `module Game;
${declarations}
let counter: word;
function main(): void {
  asm_sei();${local}
  counter = peekw($C100);
  ${body}
}
`;
}

/** The published unoptimized program, or the closed construction with its storage selection. */
function lowered(source: string, closed = false, boundsCheck = false): MachineProgram {
  const fixture = closed
    ? effectFixture(source, "size", boundsCheck, "original")
    : effectFixture(source, "none", boundsCheck);
  return closed ? fixture.candidate.shared.layout.program : fixture.reference.shared.layout.program;
}

/** Name an instruction by opcode, addressing and the role of its operand. */
function encode(instruction: MachineInstruction): string {
  const operand = instruction.operand;
  if (operand === null) return instruction.opcode;
  if (instruction.mode === "zero-page") return `${instruction.opcode} zp`;
  if (instruction.mode === "indirect-indexed-y") return `${instruction.opcode} (zp),y`;
  if (operand.kind === "label" && operand.addressByte !== undefined)
    return `${instruction.opcode} ${operand.addressByte === "low" ? "<" : ">"}base+${operand.offset ?? 0}`;
  if (operand.kind === "immediate") return `${instruction.opcode} #${operand.value}`;
  return `${instruction.opcode} mem`;
}

/** Encoded instructions of every block holding a pointer access, in order. */
function accessBlocks(lowered: MachineProgram): string[][] {
  return lowered.functions
    .flatMap((fn) => fn.blocks)
    .filter((block) => block.instructions.some((i) => i.mode === "indirect-indexed-y"))
    .map((block) => block.instructions.map(encode));
}

/**
 * The `length` instructions that end at the pointer's high-byte store before
 * the first pointer access: the address formation under test.
 */
function formation(lowered: MachineProgram, length: number): string[] {
  const blocks = accessBlocks(lowered);
  expect(blocks.length, "one block accesses through the pointer").toBe(1);
  const steps = blocks[0]!;
  const access = steps.findIndex((step) => step.endsWith("(zp),y"));
  const high = steps.lastIndexOf("sta zp", access);
  expect(high, "the pointer is formed before its access").toBeGreaterThanOrEqual(length - 1);
  return steps.slice(high - length + 1, high + 1);
}

const ALIGNED = ["lda mem", "sta zp", "lda mem", "clc", "adc >base+0", "sta zp"];
const UNALIGNED = ["lda mem", "clc", "adc <base+0", "sta zp", "lda mem", "adc >base+0", "sta zp"];

describe("word index added straight to a fixed base", () => {
  it("should skip the low sum for a page-aligned placed global", () => {
    const code = lowered(program("place(at: $4000) let cells: byte[600];", "cells[counter] = 7;"));
    expect(formation(code, ALIGNED.length)).toEqual(ALIGNED);
  });

  it.each([
    ["an unaligned placed global", "place(at: $4010) let cells: byte[600];"],
    ["an unplaced global", "let cells: byte[600];"],
  ])("should add both address bytes for %s", (_name, declaration) => {
    const code = lowered(program(declaration, "cells[counter] = 7;"));
    expect(formation(code, UNALIGNED.length)).toEqual(UNALIGNED);
  });

  it("should add a frame local's certified home address as two immediates", () => {
    const code = lowered(
      program("", "cells[counter] = 7;\n  poke($C000, cells[1]);", "\n  let cells: byte[600];"),
    );
    const steps = formation(code, 7);
    expect(steps).toHaveLength(7);
    expect(steps[0]).toBe("lda mem");
    expect(steps[1]).toBe("clc");
    expect(steps[2]).toMatch(/^adc #\d+$/u);
    expect(steps[5]).toMatch(/^adc #\d+$/u);
  });

  it("should fold a static offset that crosses a page into both address bytes", () => {
    const code = lowered(
      program(
        "struct G { pad: byte[300]; cells: byte[600]; }\nplace(at: $4000) let grid: G;",
        "grid.cells[counter] = 7;",
      ),
    );
    expect(formation(code, 7)).toEqual([
      "lda mem",
      "clc",
      "adc <base+300",
      "sta zp",
      "lda mem",
      "adc >base+300",
      "sta zp",
    ]);
  });

  it("should keep the page-aligned form for a whole-page static offset", () => {
    const code = lowered(
      program(
        "struct G { pad: byte[256]; cells: byte[600]; }\nplace(at: $4000) let grid: G;",
        "grid.cells[counter] = 7;",
      ),
    );
    expect(formation(code, 6)).toEqual([
      "lda mem",
      "sta zp",
      "lda mem",
      "clc",
      "adc >base+256",
      "sta zp",
    ]);
  });

  it("should form a load's address the same way", () => {
    const code = lowered(
      program("place(at: $4000) let cells: byte[600];", "poke($C000, cells[counter]);"),
    );
    expect(formation(code, ALIGNED.length)).toEqual(ALIGNED);
  });

  it("should form a read-modify-write's address once and store through it", () => {
    // The shared pointer is reused only for an index held in frame storage.
    const code = lowered(
      `module Game;
place(at: $4000) let cells: byte[600];
function main(): void { asm_sei(); let index: word = peekw($C100); cells[index] |= 3; }
`,
    );
    expect(formation(code, ALIGNED.length)).toEqual(ALIGNED);
    const steps = accessBlocks(code)[0]!;
    const read = steps.indexOf("lda (zp),y");
    const write = steps.indexOf("sta (zp),y");
    expect(read).toBeGreaterThan(0);
    expect(write).toBeGreaterThan(read);
    expect(steps.slice(read, write).filter((step) => step === "sta zp")).toEqual([]);
  });

  it("should add the lent object's address when every caller lends the same placed array", () => {
    const code = lowered(
      `module Game;
place(at: $4000) let screen: byte[1000];
function clear(cells: byte[1000]): void {
  for (let i: word = 0; i < 1000; i += 1) { cells[i] = 0; }
}
function main(): void { asm_sei(); clear(screen); }
`,
      true,
    );
    expect(formation(code, ALIGNED.length)).toEqual(ALIGNED);
  });

  it("should check the index's own home before forming the address with bounds checks", () => {
    const code = lowered(
      program("place(at: $4010) let cells: byte[600];", "cells[counter] = 7;"),
      false,
      true,
    );
    expect(formation(code, UNALIGNED.length)).toEqual(UNALIGNED);
    const blocks = code.functions.flatMap((fn) => fn.blocks);
    const access = blocks.findIndex((block) =>
      block.instructions.some((i) => i.mode === "indirect-indexed-y"),
    );
    const steps = blocks[access]!.instructions;
    const indexBytes = steps
      .filter((i) => i.opcode === "lda" && i.mode !== "indirect-indexed-y")
      .slice(0, 2)
      .map((i) => JSON.stringify(i.operand));
    const guards = blocks.flatMap((block, at) =>
      block.instructions.flatMap((instruction, position) =>
        instruction.opcode === "cmp" ? [{ at, read: block.instructions[position - 1] }] : [],
      ),
    );
    expect(guards.length, "the index is compared against the extent").toBeGreaterThan(0);
    expect(guards.every((guard) => guard.at < access)).toBe(true);
    expect(guards.map((guard) => guard.read?.opcode)).toEqual(guards.map(() => "lda"));
    expect(new Set(guards.map((guard) => JSON.stringify(guard.read?.operand)))).toEqual(
      new Set(indexBytes),
    );
  });
});

describe("accesses that keep their existing form", () => {
  it("should add a borrowed pointer from its home when callers lend different arrays", () => {
    const code = lowered(
      `module Game;
place(at: $4000) let screen: byte[1000];
place(at: $5000) let other: byte[1000];
function clear(cells: byte[1000]): void {
  for (let i: word = 0; i < 1000; i += 1) { cells[i] = 0; }
}
function main(): void { asm_sei(); clear(screen); clear(other); }
`,
      true,
    );
    expect(formation(code, 7)).toEqual([
      "lda mem",
      "clc",
      "adc mem",
      "sta zp",
      "lda mem",
      "adc mem",
      "sta zp",
    ]);
  });

  it("should keep staging the base and copying the index for a retained element address", () => {
    const code = lowered(
      `module Game;
struct C { v: byte; }
struct G { cells: C[600]; one: C; }
place(at: $4010) let grid: G;
let counter: word;
function main(): void {
  asm_sei();
  counter = peekw($C100);
  grid.one.v = peek($C102);
  grid.cells[counter] = grid.one;
}
`,
    );
    const steps = accessBlocks(code)[0]!;
    const kept = [
      "lda <base+0",
      "sta zp",
      "lda >base+0",
      "sta zp",
      "lda mem",
      "sta mem",
      "lda mem",
      "sta mem",
      "lda zp",
      "clc",
      "adc mem",
      "sta zp",
      "lda zp",
      "adc mem",
      "sta zp",
    ];
    const start = steps.findIndex((_step, at) =>
      kept.every((step, offset) => steps[at + offset] === step),
    );
    expect(start, steps.join("; ")).toBeGreaterThanOrEqual(0);
    expect(steps.some((step) => step.startsWith("adc <base") || step.startsWith("adc >base"))).toBe(
      false,
    );
  });

  it("should keep indexing a fixed base directly with a byte index", () => {
    const code = lowered(
      `module Game;
place(at: $4010) let cells: byte[600];
function main(): void { asm_sei(); let index: byte = peek($C100); cells[index] = 7; }
`,
    );
    expect(accessBlocks(code)).toEqual([]);
    const all = code.functions.flatMap((fn) => fn.blocks).flatMap((b) => b.instructions);
    expect(all.some((i) => i.opcode === "sta" && i.mode === "absolute-y")).toBe(true);
  });

  it("should keep scaling a word index for two-byte elements", () => {
    const code = lowered(program("place(at: $4000) let cells: word[300];", "cells[counter] = 7;"));
    const steps = accessBlocks(code)[0]!;
    expect(steps).toContain("asl mem");
    expect(steps).toContain("rol mem");
    expect(steps.some((step) => step.startsWith("adc <base") || step.startsWith("adc >base"))).toBe(
      false,
    );
  });
});
