import { describe, expect, it } from "vitest";
import { machineInstruction } from "./lower-control.js";
import { selectedProfile } from "./lowering-test-support.js";
import { checkKnownValues } from "./known-values-check.js";
import { reuseKnownValues } from "./known-values.js";
import type { KnownValueEdit, KnownValueMemory } from "./known-values.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineOperand,
  MachineProgram,
} from "./machine-types.js";

const cpu = selectedProfile().cpu;
const HOME = 0x2000;
const jump = { bytes: 3, minCycles: 3, maxCycles: 3 };
const step = (opcode: string, mode = "implied", operand: MachineOperand | null = null) =>
  machineInstruction(cpu, opcode, mode, operand);
const at = (opcode: string, value: number, mode = "absolute") =>
  step(opcode, mode, { kind: "absolute", value });
const byName = (opcode: string, label: string, offset = 0, mode = "absolute") =>
  step(opcode, mode, { kind: "label", label, offset });
const load = (value: number) => step("lda", "immediate", { kind: "immediate", value });

/** A block that ends by jumping to `target`, or by returning. */
const block = (
  label: string,
  instructions: readonly MachineInstruction[],
  target?: string,
): MachineBlock => ({
  label,
  instructions,
  terminator:
    target === undefined ? { kind: "return" } : { kind: "jump", opcode: "jmp", target, cost: jump },
});

/** The compiler's own exit code: it reads what the start-up saved, and the caller's flags. */
const EXIT = [
  step("sei"),
  byName("lda", "saved", 2),
  at("sta", 0xdd02),
  step("tsx"),
  at("lda", 0x0100, "absolute-x"),
  step("pha"),
  step("plp"),
];
/** The home of a temporary and the bytes of two module variables, one of them in `saved`. */
const memory: KnownValueMemory = {
  bytes: new Set([HOME, 0x2001, 0x2002]),
  privateBytes: new Map([["main", new Set([HOME])]]),
};
/** `main` stores a result in its temporary home and in a variable, and ends with a jump. */
const MAIN = [byName("lda", "seed"), at("sta", HOME), byName("sta", "answer")];

function program(
  exit: readonly MachineInstruction[] = EXIT,
  {
    main = MAIN,
    target = "startup.restore",
    others = [],
  }: {
    readonly main?: readonly MachineInstruction[];
    readonly target?: string;
    readonly others?: readonly MachineFunction[];
  } = {},
): MachineProgram {
  return {
    functions: [{ id: "main", blocks: [block("main.entry", main, target)] }, ...others],
    data: [],
    requiredStorage: [],
    cycleData: [
      ["seed", 0x2001],
      ["answer", 0x2002],
      ["saved", 0x2010],
    ],
    startup: {
      id: "startup",
      blocks: [
        { ...block("startup.entry", []), terminator: { kind: "fallthrough", target: "main" } },
        block("startup.restore", exit),
      ],
    },
  };
}

/** Whether the pass takes the store away, and whether the check accepts a program without it. */
function removes(input: MachineProgram) {
  const isStore = (i: MachineInstruction) =>
    i.opcode === "sta" && i.operand?.kind === "absolute" && i.operand.value === HOME;
  const result = reuseKnownValues(input, cpu, memory);
  const [main, ...others] = input.functions;
  const [entry] = main!.blocks;
  const index = entry!.instructions.findIndex(isStore);
  const edits: KnownValueEdit[] = [
    {
      functionId: "main",
      block: entry!.label,
      index,
      before: [entry!.instructions[index]!],
      after: [],
    },
  ];
  const without = entry!.instructions.filter((_, place) => place !== index);
  const forged = {
    ...input,
    functions: [{ ...main!, blocks: [{ ...entry!, instructions: without }] }, ...others],
  };
  return {
    pass: !result.program.functions[0]!.blocks[0]!.instructions.some(isStore),
    check: checkKnownValues(input, forged, edits, memory),
    accepted: checkKnownValues(input, result.program, result.edits, memory),
  };
}
const gone = { pass: true, check: true, accepted: true };
const stays = { pass: false, check: false, accepted: true };

describe("a store that nobody reads after the function jumps out of itself", () => {
  it("should go when the exit code of the start-up does not read it", () => {
    expect(removes(program())).toEqual(gone);
  });

  it.each([
    ["by its address", at("lda", HOME)],
    ["by name", byName("lda", "seed", -1)],
    ["by name and index", byName("lda", "seed", -0x21, "absolute-x")],
    ["by changing it in place", at("inc", HOME)],
    ["perhaps, through a pointer", at("lda", 0x02, "indirect-indexed-y")],
    ["perhaps, by a name without an address", byName("lda", "nowhere")],
  ])("should stay when the exit code reads it %s", (_, read) => {
    expect(removes(program([...EXIT, read]))).toEqual(stays);
  });

  it("should go when the exit code writes the home before it reads it", () => {
    expect(removes(program([load(1), at("sta", HOME), at("lda", HOME)]))).toEqual(gone);
  });

  it("should stay when the exit code calls something", () => {
    expect(removes(program([byName("jsr", "main"), ...EXIT]))).toEqual(stays);
  });

  it("should stay when the program has an interrupt handler that shares the home", () => {
    const handler: MachineFunction = {
      id: "handler",
      executionContext: { domain: "irq", irq: 1, nmi: 0 },
      blocks: [block("handler.entry", [at("lda", HOME), at("sta", 0xd020)])],
    };
    expect(removes(program(EXIT, { others: [handler] }))).toEqual(stays);
  });

  it("should stay when the jump goes to code that is not in the program", () => {
    expect(removes(program(EXIT, { target: "somewhere" }))).toEqual(stays);
  });

  it("should follow a jump to another function in the same way", () => {
    const next = (...body: MachineInstruction[]): MachineFunction => ({
      id: "next",
      blocks: [block("next.entry", body, "startup.restore")],
    });
    const to = (fn: MachineFunction) => program(EXIT, { target: "next", others: [fn] });
    expect(removes(to(next(byName("lda", "seed"), at("sta", 0xd020))))).toEqual(gone);
    expect(removes(to(next(at("lda", HOME), at("sta", 0xd020))))).toEqual(stays);
  });

  it("should stay before the function itself gives flags back", () => {
    const main = [...MAIN.slice(0, 2), step("php"), step("plp"), byName("sta", "answer")];
    expect(removes(program(EXIT, { main }))).toEqual(stays);
  });

  it("should take a store and the load behind it together", () => {
    const main = [...MAIN.slice(0, 2), at("lda", HOME), byName("sta", "answer")];
    const input = program(EXIT, { main });
    const result = reuseKnownValues(input, cpu, memory);
    expect(checkKnownValues(input, result.program, result.edits, memory)).toBe(true);
    expect(
      result.program.functions[0]!.blocks[0]!.instructions.map(({ opcode }) => opcode),
    ).toEqual(["lda", "sta"]);
  });

  it("should refuse to drop a load that brings another value", () => {
    const main = [...MAIN.slice(0, 2), load(9), at("lda", HOME), byName("sta", "answer")];
    const input = program(EXIT, { main });
    const [entry] = input.functions[0]!.blocks;
    const forged = {
      ...input,
      functions: [
        {
          id: "main",
          blocks: [{ ...entry!, instructions: entry!.instructions.filter((_, n) => n !== 3) }],
        },
      ],
    };
    const edit = { functionId: "main", block: "main.entry", index: 3, before: [main[3]!] };
    expect(checkKnownValues(input, forged, [{ ...edit, after: [] }], memory)).toBe(false);
  });
});
