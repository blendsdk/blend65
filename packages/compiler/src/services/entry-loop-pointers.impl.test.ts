import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineInstruction } from "../machine/machine-types.js";
import { loopBodyDisjoint } from "./entry-loop-memory.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";

const input = effectFixture(
  `module Game;
struct Cell { value: byte; }
place(at: $4000) let cells: Cell[8000];
function main():void { for(let i:word=0;i<8000;i+=1) { cells[i]={value:0}; } }
`,
  "none",
  false,
);
const program = input.reference.shared.layout.program;
const fact = program.cycleLoops![0]!;
const fn = program.functions.find((f) => f.sourceFunction === fact.function.id)!;
const blocks = new Map(fn.blocks.map((b) => [b.label, b]));
const body = blocks.get(fact.body.id)!;
const counter = blocks.get(fact.header.id)!.instructions[0]!.operand;
if (counter?.kind !== "absolute") throw new Error("Expected the real counter's bound home");
const low = counter.value;

/** Recheck the real direct-lowering pointer with one local, size-neutral corruption. */
function disjoint(
  change: (i: MachineInstruction, index: number) => MachineInstruction,
  length = 8000,
): boolean {
  return loopBodyDisjoint(
    new Set([body.label]),
    new Map([...blocks, [body.label, { ...body, instructions: body.instructions.map(change) }]]),
    {
      ...program,
      data: program.data.map((d) =>
        d.bytes.length === 8000 ? { ...d, bytes: d.bytes.slice(0, length) } : d,
      ),
    },
    low,
    2,
    8000,
  );
}

describe("placed-object full-word pointer noninterference", () => {
  it("should prove the real staged full-word addition stays in its object", () => {
    expect(disjoint((i) => i)).toBe(true);
    expect(loopBodyDisjoint(new Set([body.label]), blocks, program, low, 1, 255)).toBe(false);
  });
  it("should prove either operand order of the high-byte addition", () => {
    const s = body.instructions;
    for (const swapped of [false, true]) {
      const instructions = [
        s[4]!,
        s[9]!,
        { ...s[10]!, mode: "immediate", operand: s[0]!.operand },
        s[1]!,
        swapped ? s[2]! : s[6]!,
        {
          ...s[13]!,
          mode: swapped ? s[6]!.mode : "immediate",
          operand: swapped ? s[6]!.operand : s[2]!.operand,
        },
        s[3]!,
        ...s.slice(15),
      ];
      expect(
        loopBodyDisjoint(
          new Set([body.label]),
          new Map([...blocks, [body.label, { ...body, instructions }]]),
          program,
          low,
          2,
          8000,
        ),
      ).toBe(true);
    }
  });
  it("should require the high counter byte and the unbroken carry chain", () => {
    expect(
      disjoint((i, index) =>
        index === 13 && i.operand?.kind === "absolute"
          ? { ...i, operand: { ...i.operand, value: i.operand.value - 1 } }
          : i,
      ),
    ).toBe(false);
    expect(disjoint((i) => (i.opcode === "clc" ? { ...i, opcode: "nop" } : i))).toBe(false);
  });
  it("should not treat decimal pointer arithmetic as a binary address addition", () => {
    const instructions = [
      machineInstruction(input.checked.profile.cpu, "sed", "implied", null),
      ...body.instructions,
      machineInstruction(input.checked.profile.cpu, "cld", "implied", null),
    ];
    expect(
      loopBodyDisjoint(
        new Set([body.label]),
        new Map([...blocks, [body.label, { ...body, instructions }]]),
        program,
        low,
        2,
        8000,
      ),
    ).toBe(false);
  });
  it("should reject a store beyond the object at either end", () => {
    expect(disjoint((i) => i, 7999)).toBe(false);
    expect(
      disjoint((i) =>
        i.operand?.kind === "label" ? { ...i, operand: { ...i.operand, offset: -1 } } : i,
      ),
    ).toBe(false);
    expect(
      disjoint((i) =>
        i.opcode === "ldy" && i.operand?.kind === "immediate"
          ? { ...i, operand: { ...i.operand, value: 1 } }
          : i,
      ),
    ).toBe(false);
  });
  it("should reject unknown Y or a pointer overwrite before the indirect store", () => {
    expect(
      disjoint((i) =>
        i.opcode === "ldy"
          ? { ...i, mode: "zero-page", operand: { kind: "absolute", value: 0x20 } }
          : i,
      ),
    ).toBe(false);
    expect(
      disjoint((i, index) =>
        index === 16
          ? { ...i, opcode: "sta", mode: "zero-page", operand: { kind: "absolute", value: 2 } }
          : i,
      ),
    ).toBe(false);
  });
  it.each([8000, 1])("should price a parameter extent %i only with a proved envelope", (length) => {
    const f = effectFixture(
      `module Game;
      place(at:$4000) let a:byte[${length}];
      function fill(buffer:byte[${length}]):void {
        for(let i:word=0;i<8000;i+=1){buffer[i]=0;}
      }
      function main():void{fill(a);}
    `,
      "none",
      false,
    );
    const cycles = deriveEntryPathCycles(f.reference.shared.layout.program);
    if (length === 8000) expect(cycles.kind).toBe("exact");
    else expect(cycles).toEqual({ kind: "unknown" });
  });
});
