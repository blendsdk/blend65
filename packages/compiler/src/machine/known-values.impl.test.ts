import { describe, expect, it } from "vitest";
import { machineInstruction } from "./lower-control.js";
import { selectedProfile } from "./lowering-test-support.js";
import { reuseKnownValues } from "./known-values.js";
import { checkKnownValues } from "./known-values-check.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "./machine-types.js";

const cpu = selectedProfile().cpu;
const imm = (opcode: string, value: number) =>
  machineInstruction(cpu, opcode, "immediate", { kind: "immediate", value });
const mem = (opcode: string, value: number) =>
  machineInstruction(cpu, opcode, "absolute", { kind: "absolute", value });
const op = (opcode: string) => machineInstruction(cpu, opcode, "implied", null);
const end = { kind: "return" as const };
const block = (label: string, instructions: readonly MachineInstruction[]): MachineBlock => ({
  label,
  instructions,
  terminator: end,
});
const memory = {
  bytes: new Set([0x2000, 0x2001]),
  privateBytes: new Map<string, ReadonlySet<number>>(),
};

/** Give continuations a real caller that overwrites result state before returning. */
function program(
  instructions: readonly MachineInstruction[],
  helper?: MachineFunction,
): MachineProgram {
  const fn: MachineFunction = {
    id: "f",
    blocks: [block("f.entry", instructions)],
  };
  const startup: MachineFunction = {
    id: "startup",
    blocks: [
      block("startup.entry", [
        machineInstruction(cpu, "jsr", "absolute", {
          kind: "label",
          label: "f",
        }),
        imm("lda", 0),
        imm("ldx", 0),
        imm("ldy", 0),
        op("clc"),
        op("clv"),
        op("cld"),
      ]),
    ],
  };
  return {
    functions: helper === undefined ? [fn] : [fn, helper],
    startup,
    data: [],
    requiredStorage: [],
  };
}

/** Check the independent validator on every successful positive example. */
function run(input: MachineProgram, config = memory) {
  const result = reuseKnownValues(input, cpu, config);
  expect(checkKnownValues(input, result.program, result.edits, config)).toBe(true);
  return result;
}

const codes = (p: MachineProgram) => p.functions[0]!.blocks[0]!.instructions.map((i) => i.opcode);

describe("function-local known values", () => {
  it("should reuse A through ordered hardware stores", () => {
    const result = run(
      program([imm("lda", 7), mem("sta", 0xd000), imm("lda", 7), mem("sta", 0xd002)]),
    );
    expect(codes(result.program)).toEqual(["lda", "sta", "sta"]);
  });

  it("should preserve a redundant load when its flags are still needed", () => {
    const input = program([imm("lda", 0), imm("ldx", 9), imm("lda", 0), op("php")]);
    expect(codes(run(input).program)).toEqual(codes(input));
  });

  it("should repair decimal flags without treating decimal ADC as an A zero test", () => {
    const input = program([
      mem("lda", 0x2001),
      op("sed"),
      op("clc"),
      imm("adc", 1),
      op("cld"),
      mem("sta", 0x2000),
      mem("lda", 0x2000),
      mem("sta", 0x2001),
      mem("lda", 0x2000),
      op("php"),
    ]);
    const result = run(input);
    expect(codes(result.program).filter((x) => x === "and")).toHaveLength(1);
    expect(codes(result.program).filter((x) => x === "lda")).toHaveLength(1);
  });

  it("should transfer a stored count to X without another memory read", () => {
    const input = program([
      mem("lda", 0x2001),
      mem("sta", 0x2000),
      mem("ldx", 0x2000),
      mem("stx", 0xd000),
    ]);
    expect(codes(run(input).program)).toContain("tax");
  });

  it("should forget a copy after an alias writes the same byte", () => {
    const input = program([
      mem("lda", 0x2000),
      imm("ldx", 9),
      mem("stx", 0x2000),
      mem("lda", 0x2000),
      mem("sta", 0xd000),
    ]);
    const result = run(input);
    expect(codes(result.program)).toContain("txa");
    const stores = result.program.functions[0]!.blocks[0]!.instructions.filter((i) =>
      i.opcode.startsWith("st"),
    );
    expect(stores).toHaveLength(2);
  });

  it("should kill memory-copy facts at an indirect write", () => {
    const indirect = machineInstruction(cpu, "sta", "indirect-indexed-y", {
      kind: "absolute",
      value: 2,
    });
    const input = program([mem("lda", 0x2000), indirect, mem("lda", 0x2000), mem("sta", 0xd000)]);
    expect(codes(run(input).program).filter((x) => x === "lda")).toHaveLength(2);
  });

  it("should clear every fact at a call without creating a summary", () => {
    const helper: MachineFunction = {
      id: "helper",
      blocks: [block("helper.entry", [])],
    };
    const input = program(
      [
        imm("lda", 7),
        machineInstruction(cpu, "jsr", "absolute", {
          kind: "label",
          label: "helper",
        }),
        imm("lda", 7),
        mem("sta", 0xd000),
      ],
      helper,
    );
    expect(codes(run(input).program).filter((x) => x === "lda")).toHaveLength(2);
  });

  it("should keep separate volatile reads and all repeated writes", () => {
    const read = {
      ...mem("lda", 0x2000),
      memory: [
        {
          kind: "read" as const,
          address: { kind: "absolute" as const, value: 0x2000 },
          width: 1 as const,
          volatile: true,
          order: 0,
        },
      ],
    };
    const input = program([read, mem("sta", 0xd000), read, mem("sta", 0xd000)]);
    expect(codes(run(input).program)).toEqual(codes(input));
  });

  it("should not change A when a callee reads it on entry", () => {
    const helper: MachineFunction = {
      id: "helper",
      blocks: [block("helper.entry", [mem("sta", 0xd004)])],
    };
    const input = program(
      [
        mem("lda", 0x2000),
        imm("lda", 0),
        mem("sta", 0xd000),
        mem("lda", 0x2000),
        imm("lda", 0),
        mem("sta", 0xd002),
        machineInstruction(cpu, "jsr", "absolute", {
          kind: "label",
          label: "helper",
        }),
      ],
      helper,
    );
    const result = run(input);
    const instructions = result.program.functions[0]!.blocks[0]!.instructions;
    expect(instructions.at(-3)?.opcode).toBe("txa");
    expect(instructions.find((i) => i.opcode === "ldx")?.operand).toEqual({
      kind: "immediate",
      value: 0,
    });
  });

  it("should preserve carry consumed by a caller after RTS", () => {
    const input = program([
      op("sec"),
      imm("lda", 0),
      mem("sta", 0xd000),
      imm("lda", 0),
      mem("sta", 0xd002),
    ]);
    const startup = input.startup.blocks[0]!;
    const caller = {
      ...input,
      startup: {
        ...input.startup,
        blocks: [
          {
            ...startup,
            instructions: [
              startup.instructions[0]!,
              imm("adc", 0),
              ...startup.instructions.slice(1),
            ],
          },
        ],
      },
    };
    const result = run(caller);
    expect(codes(result.program)).toContain("sec");
  });

  it("should meet facts from both predecessors and refuse disagreeing joins", () => {
    for (const right of [6, 9]) {
      const input = program([]);
      const fn = input.functions[0]!;
      const blocks: MachineBlock[] = [
        {
          ...block("f.entry", []),
          terminator: {
            kind: "branch",
            opcode: "beq",
            target: "left",
            fallthrough: "right",
            uses: { registers: [], flags: ["z"] },
            cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
          },
        },
        {
          ...block("left", [imm("lda", 6)]),
          terminator: {
            kind: "jump",
            opcode: "jmp",
            target: "join",
            cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
          },
        },
        {
          ...block("right", [imm("lda", right)]),
          terminator: { kind: "fallthrough", target: "join" },
        },
        block("join", [imm("lda", 6), mem("sta", 0xd000)]),
      ];
      const result = run({ ...input, functions: [{ ...fn, blocks }] });
      expect(result.program.functions[0]!.blocks[3]!.instructions.length).toBe(right === 6 ? 1 : 2);
    }
  });

  it("should reject a mutated immediate in the final-code check", () => {
    const input = program([
      imm("lda", 7),
      mem("sta", 0x2000),
      mem("lda", 0x2000),
      mem("sta", 0xd000),
    ]);
    const result = reuseKnownValues(input, cpu, memory);
    const fn = result.program.functions[0]!;
    const first = fn.blocks[0]!;
    const changed = {
      ...result.program,
      functions: [
        {
          ...fn,
          blocks: [
            {
              ...first,
              instructions: [imm("lda", 8), ...first.instructions.slice(1)],
            },
          ],
        },
      ],
    };
    expect(checkKnownValues(input, changed, result.edits, memory)).toBe(false);
  });

  it("should recompute a replacement constant even when the edit record repeats the mutation", () => {
    const input = program([
      imm("lda", 7),
      mem("sta", 0x2000),
      imm("lda", 1),
      mem("sta", 0xd000),
      mem("lda", 0x2000),
      mem("sta", 0xd002),
    ]);
    const result = run(input);
    const edit = result.edits.find((e) => e.index === 4)!;
    expect(edit.after[0]?.operand).toEqual({ kind: "immediate", value: 7 });
    const wrong = imm("lda", 8);
    const selected = result.program.functions[0]!;
    const source = selected.blocks[0]!;
    const rewritten = source.instructions.map((i) => (i === edit.after[0] ? wrong : i));
    const mutated = {
      ...result.program,
      functions: [{ ...selected, blocks: [{ ...source, instructions: rewritten }] }],
    };
    const claims = result.edits.map((e) => (e === edit ? { ...e, after: [wrong] } : e));
    expect(checkKnownValues(input, mutated, claims, memory)).toBe(false);
  });

  it("should keep reads from bytes not proved safe from firmware or interrupt writes", () => {
    const input = program([
      mem("lda", 0x2000),
      mem("sta", 0xd000),
      mem("lda", 0x2000),
      mem("sta", 0xd002),
    ]);
    const config = { ...memory, bytes: new Set<number>() };
    expect(codes(run(input, config).program)).toEqual(codes(input));
  });

  it("should reuse a symbolic address byte without guessing its numeric address", () => {
    const load = machineInstruction(cpu, "lda", "immediate", {
      kind: "label",
      label: "object",
      addressByte: "low",
    });
    const result = run(program([load, mem("sta", 0xd000), load, mem("sta", 0xd002)]));
    expect(codes(result.program)).toEqual(["lda", "sta", "sta"]);
  });

  it("should not carry an entry constant through a backedge that changes it", () => {
    const input = program([]);
    const fn = input.functions[0]!;
    const entry: MachineBlock = {
      ...block("f.entry", [imm("lda", 6)]),
      terminator: { kind: "fallthrough", target: "loop" },
    };
    const loop: MachineBlock = {
      ...block("loop", [imm("lda", 6), mem("sta", 0xd000), imm("lda", 9)]),
      terminator: {
        kind: "jump",
        opcode: "jmp",
        target: "loop",
        cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
      },
    };
    const result = run({
      ...input,
      functions: [{ ...fn, blocks: [entry, loop] }],
    });
    expect(result.program.functions[0]!.blocks[1]!.instructions[0]?.operand).toEqual({
      kind: "immediate",
      value: 6,
    });
  });

  it("should use a spare index for direct stores to named data as well as numeric addresses", () => {
    const store = machineInstruction(cpu, "sta", "absolute", {
      kind: "label",
      label: "module.data",
    });
    const input = program([
      mem("lda", 0x2000),
      imm("lda", 0),
      store,
      mem("lda", 0x2001),
      imm("lda", 0),
      store,
      mem("lda", 0x2000),
      imm("lda", 0),
      store,
    ]);
    const output = codes(run(input).program);
    expect(output.filter((x) => x === "ldx")).toHaveLength(1);
    expect(output.filter((x) => x === "stx")).toHaveLength(3);
  });

  it("should withdraw a memory constant when a later-reached backedge overwrites the byte", () => {
    const input = program([]);
    const jump = (target: string) => ({
      kind: "jump" as const,
      opcode: "jmp" as const,
      target,
      cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
    });
    const blocks: MachineBlock[] = [
      {
        ...block("f.entry", [imm("lda", 6), mem("sta", 0x2000), imm("lda", 3)]),
        terminator: jump("loop"),
      },
      {
        ...block("loop", [mem("lda", 0x2000), mem("sta", 0xd000)]),
        terminator: jump("late"),
      },
      {
        ...block("late", [imm("lda", 9), mem("sta", 0x2000), imm("lda", 3)]),
        terminator: jump("loop"),
      },
    ];
    const result = run({
      ...input,
      functions: [{ ...input.functions[0]!, blocks }],
    });
    expect(result.program.functions[0]!.blocks[1]!.instructions[0]?.mode).toBe("absolute");
  });

  it("should withdraw N/Z from a late backedge even when A keeps the same constant", () => {
    const input = program([]);
    const blocks: MachineBlock[] = [
      {
        ...block("f.entry", [imm("lda", 0)]),
        terminator: { kind: "fallthrough", target: "loop" },
      },
      {
        ...block("loop", [imm("lda", 0)]),
        terminator: {
          kind: "branch",
          opcode: "beq",
          target: "exit",
          fallthrough: "late",
          uses: { registers: [], flags: ["z"] },
          cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
        },
      },
      {
        ...block("late", [imm("ldx", 9)]),
        terminator: {
          kind: "jump",
          opcode: "jmp",
          target: "loop",
          cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
        },
      },
      block("exit", []),
    ];
    const result = run({
      ...input,
      functions: [{ ...input.functions[0]!, blocks }],
    });
    expect(result.program.functions[0]!.blocks[1]!.instructions[0]?.opcode).toBe("lda");
  });

  it("should authenticate block identities after reordering and reject a changed branch outcome", () => {
    const input = program([]);
    const head: MachineBlock = {
      ...block("f.entry", [imm("lda", 1)]),
      terminator: {
        kind: "branch",
        opcode: "beq",
        target: "left",
        fallthrough: "right",
        uses: { registers: [], flags: ["z"] },
        cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
      },
    };
    const left = block("left", [imm("lda", 2)]);
    const right = block("right", [imm("lda", 3)]);
    const before = {
      ...input,
      functions: [{ ...input.functions[0]!, blocks: [head, left, right] }],
    };
    const after = {
      ...input,
      functions: [{ ...input.functions[0]!, blocks: [head, right, left] }],
    };
    expect(checkKnownValues(before, after, [], memory)).toBe(true);
    const relaxed: MachineBlock = {
      ...head,
      terminator: {
        kind: "long-branch",
        opcode: "bne",
        fallthrough: "right",
        jump: {
          opcode: "jmp",
          target: "left",
          cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
        },
        uses: { registers: [], flags: ["z"] },
        cost: { bytes: 5, minCycles: 3, maxCycles: 5 },
      },
    };
    expect(
      checkKnownValues(
        before,
        {
          ...after,
          functions: [{ ...after.functions[0]!, blocks: [relaxed, right, left] }],
        },
        [],
        memory,
      ),
    ).toBe(true);
    const wrong: MachineBlock = {
      ...head,
      terminator: {
        ...head.terminator,
        kind: "branch",
        opcode: "bne",
        target: "left",
        fallthrough: "right",
        uses: { registers: [], flags: ["z"] },
        cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
      },
    };
    expect(
      checkKnownValues(
        before,
        {
          ...after,
          functions: [{ ...after.functions[0]!, blocks: [wrong, right, left] }],
        },
        [],
        memory,
      ),
    ).toBe(false);
  });

  it("should independently retain equal N/Z from the final constant producer", () => {
    const input = program([imm("lda", 0), imm("lda", 0), op("php")]);
    expect(codes(run(input).program)).toEqual(["lda", "php"]);
  });

  it("should reject a mutated startup instruction even when function edits are valid", () => {
    const input = program([imm("lda", 7), imm("lda", 7), mem("sta", 0xd000)]);
    const result = run(input);
    const first = result.program.startup.blocks[0]!;
    const mutated = {
      ...result.program,
      startup: {
        ...result.program.startup,
        blocks: [{ ...first, instructions: [...first.instructions, op("sec")] }],
      },
    };
    expect(checkKnownValues(input, mutated, result.edits, memory)).toBe(false);
  });

  it("should settle a large reverse-ordered function without a round cutoff", () => {
    const input = program([]);
    const count = 384;
    const blocks: MachineBlock[] = Array.from({ length: count }, (_, index) => ({
      ...block(index === 0 ? "f.entry" : `chain.${index}`, [imm("lda", 7), mem("sta", 0xd000)]),
      terminator:
        index === count - 1
          ? end
          : {
              kind: "jump",
              opcode: "jmp",
              target: `chain.${index + 1}`,
              cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
            },
    }));
    const result = run({
      ...input,
      functions: [
        {
          ...input.functions[0]!,
          blocks: [blocks[0]!, ...blocks.slice(1).reverse()],
        },
      ],
    });
    expect(result.edits).toHaveLength(count - 1);
    expect(
      result.program.functions[0]!.blocks.slice(1).every(
        (b) => b.instructions.length === 1 && b.instructions[0]?.opcode === "sta",
      ),
    ).toBe(true);
  });
});
