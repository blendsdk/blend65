import { describe, expect, it } from "vitest";
import { machineInstruction } from "./lower-control.js";
import { selectedProfile } from "./lowering-test-support.js";
import { knownValueSite, nextWithheld, reuseKnownValues } from "./known-values.js";
import type { KnownValueEdit } from "./known-values.js";
import { checkKnownValues, refusedKnownValues } from "./known-values-check.js";
import type { MachineBlock, MachineInstruction, MachineProgram } from "./machine-types.js";

const cpu = selectedProfile().cpu;
const imm = (opcode: string, value: number) =>
  machineInstruction(cpu, opcode, "immediate", { kind: "immediate", value });
const mem = (opcode: string, value: number) =>
  machineInstruction(cpu, opcode, "absolute", { kind: "absolute", value });
const throughPointer = machineInstruction(cpu, "sta", "indirect-indexed-y", {
  kind: "absolute",
  value: 2,
});
const memory = { bytes: new Set([0x2000]), privateBytes: new Map<string, ReadonlySet<number>>() };

/** One function with these blocks, called by a startup that reads nothing the call leaves. */
function program(blocks: readonly MachineBlock[]): MachineProgram {
  const call = machineInstruction(cpu, "jsr", "absolute", { kind: "label", label: "f" });
  const op = (opcode: string) => machineInstruction(cpu, opcode, "implied", null);
  const reset = [imm("lda", 0), imm("ldx", 0), imm("ldy", 0), op("clc"), op("clv"), op("cld")];
  return {
    functions: [{ id: "f", blocks }],
    startup: {
      id: "startup",
      blocks: [
        {
          label: "startup.entry",
          instructions: [call, ...reset],
          terminator: { kind: "return" },
        },
      ],
    },
    data: [],
    requiredStorage: [],
  };
}
const returning = (instructions: readonly MachineInstruction[]) =>
  program([{ label: "f.entry", instructions, terminator: { kind: "return" } }]);
const text = (p: MachineProgram) =>
  p.functions[0]!.blocks[0]!.instructions.map((i) =>
    `${i.opcode} ${i.mode === "immediate" ? "#" : ""}${i.operand && "value" in i.operand ? i.operand.value : ""}`.trim(),
  );
const site = (e: KnownValueEdit) => knownValueSite(e.functionId, e.block, e.index);

/** Replace whole edits only, as the finder does, so a test can plant one wrong change. */
function rewrite(input: MachineProgram, edits: readonly KnownValueEdit[]): MachineProgram {
  const functions = input.functions.map((fn) => ({
    ...fn,
    blocks: fn.blocks.map((block) => {
      const own = new Map(edits.filter((e) => e.block === block.label).map((e) => [e.index, e]));
      const instructions: MachineInstruction[] = [];
      for (let at = 0; at < block.instructions.length; ) {
        const edit = own.get(at);
        instructions.push(...(edit?.after ?? [block.instructions[at]!]));
        at += edit?.before.length ?? 1;
      }
      return { ...block, instructions };
    }),
  }));
  return { ...input, functions };
}

describe("naming the changes that a check refuses", () => {
  // Y takes the zero early, so the later `ldy #0` goes. The check follows Y from the early change
  // to the store through the pointer and refuses it there. X is read at the end and is not free.
  const input = returning([
    mem("lda", 0x2000),
    mem("sta", 0xc100),
    mem("lda", 0x2000),
    mem("sta", 0xc101),
    imm("lda", 0),
    mem("sta", 0xc102),
    imm("lda", 0),
    mem("sta", 0xc103),
    imm("lda", 5),
    mem("sta", 0xc104),
    imm("lda", 0),
    mem("sta", 0xc105),
    imm("ldy", 0),
    mem("lda", 0x2000),
    throughPointer,
    mem("stx", 0xc106),
  ]);

  it("should name one refused change and none of its neighbours", () => {
    const all = reuseKnownValues(input, cpu, memory);
    expect(all.edits.map((e) => e.index)).toEqual([2, 4, 6, 10, 12]);
    const refused = refusedKnownValues(input, all.program, all.edits, memory);
    expect([...refused!].map((e) => e.index)).toEqual([4]);
    expect(checkKnownValues(input, all.program, all.edits, memory)).toBe(false);
  });

  it("should give up what relied on the refused change and keep the good one beside it", () => {
    const next = reuseKnownValues(input, cpu, memory, new Set([knownValueSite("f", "f.entry", 4)]));
    expect(checkKnownValues(input, next.program, next.edits, memory)).toBe(true);
    // The second read and the second zero go. No later store takes up the zero in Y again, so Y has
    // to be set after all; A holds the zero at that point, which makes `tay` enough.
    expect(text(next.program)).toEqual([
      "lda 8192",
      "sta 49408",
      "sta 49409",
      "lda #0",
      "sta 49410",
      "sta 49411",
      "lda #5",
      "sta 49412",
      "lda #0",
      "sta 49413",
      "tay",
      "lda 8192",
      "sta 2",
      "stx 49414",
    ]);
  });

  it("should first take back only the move to another register, and then the whole place", () => {
    const all = reuseKnownValues(input, cpu, memory);
    const moved = all.edits.filter((e) => e.index === 4 || e.index === 6);
    const plain = new Set(moved.map((e) => nextWithheld(e, new Set())));
    const whole = new Set(moved.map((e) => nextWithheld(e, plain)));
    expect([...whole]).toEqual(moved.map(site));
    /** What stands between the read and the five that both forms go on with. */
    const zeros = (withheld: ReadonlySet<string>) => {
      const next = reuseKnownValues(input, cpu, memory, withheld);
      expect(checkKnownValues(input, next.program, next.edits, memory)).toBe(withheld.size > 0);
      const lines = text(next.program);
      return lines.slice(lines.indexOf("sta 49409") + 1, lines.indexOf("lda #5"));
    };
    expect(zeros(new Set())).toEqual(["ldy #0", "sty 49410", "sty 49411"]);
    expect(zeros(plain)).toEqual(["lda #0", "sta 49410", "sta 49411"]);
    // The second zero must not start the same move again when only the first was refused.
    expect(zeros(new Set([...plain].slice(0, 1)))).toEqual(["lda #0", "sta 49410", "sta 49411"]);
    expect(zeros(whole)).toEqual(["lda #0", "sta 49410", "lda #0", "sta 49411"]);
  });

  it("should not store from a register that held the constant already when that was refused", () => {
    const held = returning([
      imm("ldx", 0),
      mem("stx", 0xc100),
      mem("lda", 0x2000),
      mem("sta", 0xc101),
      imm("lda", 0),
      mem("sta", 0xc102),
      imm("lda", 0),
      mem("sta", 0xc103),
    ]);
    const all = reuseKnownValues(held, cpu, memory);
    expect(text(all.program).slice(4)).toEqual(["stx 49410", "stx 49411"]);
    const plain = new Set(all.edits.map((e) => nextWithheld(e, new Set())));
    const next = reuseKnownValues(held, cpu, memory, plain);
    expect(checkKnownValues(held, next.program, next.edits, memory)).toBe(true);
    expect(text(next.program).slice(4)).toEqual(["txa", "sta 49410", "sta 49411"]);
  });

  it("should leave a place out at once when no other register was involved", () => {
    const read = reuseKnownValues(input, cpu, memory).edits.find((e) => e.index === 2)!;
    expect(nextWithheld(read, new Set())).toBe(site(read));
  });

  it("should refuse a dependent change when only the change it relies on is taken back", () => {
    const all = reuseKnownValues(input, cpu, memory);
    const edits = all.edits.filter((e) => e.index !== 4);
    const refused = refusedKnownValues(input, rewrite(input, edits), edits, memory);
    expect([...refused!].map((e) => e.index)).toContain(6);
  });

  it("should keep a load whose flag a later branch still reads", () => {
    const tail = (label: string): MachineBlock => ({
      label,
      instructions: [],
      terminator: { kind: "return" },
    });
    const branching = program([
      {
        label: "f.entry",
        instructions: [
          imm("lda", 0),
          mem("sta", 0xc100),
          imm("ldx", 9),
          mem("stx", 0xc101),
          imm("lda", 0),
          imm("ldx", 9),
          imm("lda", 0),
        ],
        terminator: {
          kind: "branch",
          opcode: "beq",
          target: "f.zero",
          fallthrough: "f.other",
          uses: { registers: [], flags: ["z"] },
          cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
        },
      },
      tail("f.other"),
      tail("f.zero"),
    ]);
    const remove = (index: number): KnownValueEdit => ({
      functionId: "f",
      block: "f.entry",
      index,
      before: [branching.functions[0]!.blocks[0]!.instructions[index]!],
      after: [],
    });
    // Taking away the middle load is right. Without the last one the branch would test the 9.
    const good = remove(4);
    const wrong = remove(6);
    const both = rewrite(branching, [good, wrong]);
    expect(refusedKnownValues(branching, both, [good, wrong], memory)).toEqual(new Set([wrong]));
    const left = rewrite(branching, [good]);
    expect(refusedKnownValues(branching, left, [good], memory)).toEqual(new Set());
    // The finder never proposes the wrong one.
    const found = reuseKnownValues(branching, cpu, memory);
    expect(found.edits.map(site)).not.toContain(site(wrong));
  });

  it("should name the same changes in whatever order they are listed", () => {
    const all = reuseKnownValues(input, cpu, memory);
    // A second fault, wrong by itself: the store no longer gets the value it had.
    const planted = all.edits.map((e) => (e.index === 2 ? { ...e, after: [imm("lda", 8)] } : e));
    const code = rewrite(input, planted);
    const names = (after: MachineProgram, edits: readonly KnownValueEdit[]) =>
      [...refusedKnownValues(input, after, edits, memory)!].map((e) => e.index);
    expect(names(code, planted)).toEqual([2]);
    expect(names(code, [...planted].reverse())).toEqual([2]);
    expect(names(all.program, [...all.edits].reverse())).toEqual([4]);
  });

  it("should name nothing when the difference belongs to no change", () => {
    const all = reuseKnownValues(input, cpu, memory);
    const extra = {
      ...all.program,
      functions: [...all.program.functions, { id: "g", blocks: [] }],
    };
    expect(refusedKnownValues(input, extra, all.edits, memory)).toBeUndefined();
    expect(checkKnownValues(input, extra, all.edits, memory)).toBe(false);
  });
});

describe("a load whose value the old code already had in the register", () => {
  const HOME = 0x2001;
  const homes = {
    bytes: new Set([0x2000, HOME]),
    privateBytes: new Map([["f", new Set([HOME])]]),
  };
  const returns: MachineBlock["terminator"] = { kind: "return" };
  const at = (block: string, index: number, before: number, after: MachineInstruction[] = []) => ({
    block,
    index,
    before,
    after,
  });
  // The early change is right on its own: the new code just does not bring the seven into A there.
  // The old code did, so the second load looks spare to whoever asks the old code alone.
  const cases: readonly (readonly [
    name: string,
    blocks: readonly MachineBlock[],
    early: ReturnType<typeof at>,
    second: ReturnType<typeof at>,
  ])[] = [
    [
      "went with a store that nobody reads",
      [
        {
          label: "f.entry",
          instructions: [
            mem("lda", 0x2000),
            mem("sta", 0xc100),
            imm("lda", 7),
            mem("sta", HOME),
            imm("lda", 7),
            mem("sta", 0xc101),
          ],
          terminator: returns,
        },
      ],
      at("f.entry", 2, 2),
      at("f.entry", 4, 1),
    ],
    [
      "is stored from another register",
      [
        {
          label: "f.entry",
          instructions: [
            imm("ldx", 7),
            mem("stx", 0xc100),
            mem("lda", 0x2000),
            mem("sta", 0xc101),
            imm("lda", 7),
            mem("sta", 0xc102),
            imm("lda", 7),
            mem("sta", 0xc103),
          ],
          terminator: returns,
        },
      ],
      at("f.entry", 4, 2, [mem("stx", 0xc102)]),
      at("f.entry", 6, 1),
    ],
    [
      "went one block earlier, and the load reads it from memory",
      [
        {
          label: "f.entry",
          instructions: [
            imm("lda", 7),
            mem("sta", 0x2000),
            mem("lda", 0xc200),
            mem("sta", 0xc100),
            imm("lda", 7),
            mem("sta", HOME),
          ],
          terminator: {
            kind: "jump",
            opcode: "jmp",
            target: "f.next",
            cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
          },
        },
        {
          label: "f.next",
          instructions: [mem("lda", 0x2000), mem("sta", 0xc101)],
          terminator: returns,
        },
      ],
      at("f.entry", 4, 2),
      at("f.next", 0, 1),
    ],
  ];

  it.each(cases)("should stay when the earlier load %s", (_, blocks, ...places) => {
    const input = program(blocks);
    const [early, second] = places.map(({ block, index, before, after }): KnownValueEdit => {
      const own = blocks.find(({ label }) => label === block)!.instructions;
      return { functionId: "f", block, index, before: own.slice(index, index + before), after };
    });
    const refused = (edits: readonly KnownValueEdit[]) =>
      refusedKnownValues(input, rewrite(input, edits), edits, homes);
    expect(refused([early!])).toEqual(new Set());
    expect(refused([second!])).toEqual(new Set());
    // Together the last store would write another value. The early change is where A went wrong.
    expect(refused([early!, second!])).toEqual(new Set([early]));
    expect(
      checkKnownValues(input, rewrite(input, [early!, second!]), [early!, second!], homes),
    ).toBe(false);
    // What the pass itself makes of it is right.
    const own = reuseKnownValues(input, cpu, homes);
    expect(own.edits.length).toBeGreaterThan(0);
    expect(checkKnownValues(input, own.program, own.edits, homes)).toBe(true);
  });
});
