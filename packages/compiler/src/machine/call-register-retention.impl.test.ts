import { describe, expect, it } from "vitest";
import { callRegisterRetention } from "./call-register-retention.js";
import { machineInstruction } from "./lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
  MachineTerminator,
} from "./machine-types.js";
import {
  BYTE,
  VOID,
  lowerFunctions,
  selectedProfile,
  semanticBlock,
  semanticFunction,
  sourceParameter,
  sourceSpan,
} from "./lowering-test-support.js";

/** The calling function's declared local, kept across the call. */
const HOME = "machine:test:local:column";
/** A compiler temporary of the same function. */
const TEMP = "machine:test:retained-value:temp";
/** A home owned by another function. */
const FOREIGN = "machine:other:local:value";

const cpu = selectedProfile().cpu;

/** The source function the caller belongs to. */
const SOURCE = semanticFunction(10, "caller", [sourceParameter(11, BYTE)], VOID, [
  semanticBlock("caller.entry", [], Object.freeze({ kind: "return" as const, value: null })),
]);
/** A different source function, owner of {@link FOREIGN}. */
const OTHER = semanticFunction(40, "other", [], VOID, [
  semanticBlock("other.entry", [], Object.freeze({ kind: "return" as const, value: null })),
]);

/** A real lowered program with the three homes these cases use. */
function program(functions: readonly MachineFunction[]): MachineProgram {
  const lowered = lowerFunctions([SOURCE]);
  if (lowered.kind !== "complete") throw new Error("Expected complete lowering");
  const template = [...lowered.program.requiredStorage, ...lowered.inventory.requests][0];
  if (template === undefined) throw new Error("Expected a storage request to copy");
  const request = (id: string, owner = SOURCE.id, binding = template.binding) =>
    Object.freeze({ ...template, id, owner, binding, bytes: 1, persistent: false });
  return Object.freeze({
    ...lowered.program,
    functions: Object.freeze(functions),
    requiredStorage: Object.freeze([
      request(HOME, SOURCE.id, SOURCE.id),
      request(TEMP, SOURCE.id, null),
      request(FOREIGN, OTHER.id, OTHER.id),
    ]),
  });
}

/** One instruction on a home. */
function home(opcode: string, requestId = HOME, offset = 0): MachineInstruction {
  return machineInstruction(
    cpu,
    opcode,
    "storage",
    Object.freeze({ kind: "storage" as const, requestId, offset }),
    [],
    sourceSpan(100 + offset),
  );
}

/** One implied or accumulator-mode instruction. */
function implied(opcode: string, mode = "implied"): MachineInstruction {
  return machineInstruction(cpu, opcode, mode, null);
}

/** An immediate-mode instruction. */
function immediate(opcode: string, value: number): MachineInstruction {
  return machineInstruction(cpu, opcode, "immediate", Object.freeze({ kind: "immediate", value }));
}

/** An instruction on a data label, optionally indexed. */
function data(opcode: string, label: string, mode = "absolute"): MachineInstruction {
  return machineInstruction(cpu, opcode, mode, Object.freeze({ kind: "label" as const, label }));
}

/** A plain direct call. */
function call(label: string): MachineInstruction {
  return data("jsr", label);
}

const RETURN: MachineTerminator = Object.freeze({ kind: "return" as const });

/** One body made of one block. */
function body(
  id: string,
  instructions: readonly MachineInstruction[],
  terminator: MachineTerminator = RETURN,
  overrides: Partial<MachineFunction> = {},
): MachineFunction {
  const block: MachineBlock = Object.freeze({
    label: `${id}.0`,
    instructions: Object.freeze(instructions),
    terminator,
  });
  return Object.freeze({ id, blocks: Object.freeze([block]), ...overrides });
}

/** A callee that increments one byte global and touches only A. */
const touch = body("fn.touch", [
  data("lda", "g.stop"),
  implied("clc"),
  immediate("adc", 1),
  data("sta", "g.stop"),
]);

/**
 * The caller: shift a byte, store it to `stored`, call `callee`, reload it into
 * the register `load` names, then use it as an index.
 */
function caller(
  callee: string,
  options: {
    readonly load?: "ldy" | "ldx";
    readonly stored?: string;
    readonly loadHome?: MachineInstruction;
    readonly before?: readonly MachineInstruction[];
    readonly after?: readonly MachineInstruction[];
  } = {},
): MachineFunction {
  const load = options.load ?? "ldy";
  return body(
    "fn.caller",
    [
      ...(options.before ?? [home("lda", TEMP), implied("lsr", "accumulator")]),
      home("sta", options.stored ?? HOME),
      call(callee),
      options.loadHome ?? home(load, options.stored ?? HOME),
      ...(options.after ?? [
        immediate("lda", 42),
        data("sta", "g.data", load === "ldy" ? "absolute-y" : "absolute-x"),
      ]),
    ],
    RETURN,
    { sourceFunction: SOURCE.id },
  );
}

/** Run the rule with every body changeable; only the caller is attributed to source. */
function run(bodies: readonly MachineFunction[]) {
  return callRegisterRetention(
    program(bodies),
    cpu,
    bodies,
    bodies,
    () => true,
    (fn) => (fn.sourceFunction === undefined ? undefined : SOURCE),
  );
}

/** The opcodes of the caller after the rule. */
function opcodes(result: ReturnType<typeof run>): readonly string[] {
  const fn = result.functions.find(({ id }) => id === "fn.caller")!;
  return fn.blocks[0]!.instructions.map(({ opcode }) => opcode);
}

/** The caller's opcodes when the rule leaves it alone. */
const UNCHANGED = ["lda", "lsr", "sta", "jsr", "ldy", "lda", "sta"];

describe("keeping a stored byte in an index register across a call", () => {
  it("moves the byte into Y at the store when the callee leaves Y alone", () => {
    const result = run([caller("fn.touch"), touch]);
    expect(opcodes(result)).toEqual(["lda", "lsr", "sta", "tay", "jsr", "lda", "sta"]);
    expect(result.applied.map(({ ruleId }) => ruleId)).toEqual(["cleanup.call-register-retention"]);
    expect(result.applied[0]!.changed).toEqual([{ block: "fn.caller.0", index: 3 }]);
  });

  it("does the same for X", () => {
    expect(opcodes(run([caller("fn.touch", { load: "ldx" }), touch]))).toEqual([
      "lda",
      "lsr",
      "sta",
      "tax",
      "jsr",
      "lda",
      "sta",
    ]);
  });

  it("keeps the reload when the callee writes or reads the register", () => {
    const writes = body("fn.touch", [immediate("ldy", 0), data("lda", "g.stop")]);
    const reads = body("fn.touch", [data("lda", "g.stop"), data("sta", "g.other", "absolute-y")]);
    expect(opcodes(run([caller("fn.touch"), writes]))).toEqual(UNCHANGED);
    expect(opcodes(run([caller("fn.touch"), reads]))).toEqual(UNCHANGED);
  });

  it("follows the callee into what it calls and jumps to", () => {
    const helper = (writesY: boolean) =>
      body("fn.helper", writesY ? [implied("iny")] : [data("inc", "g.stop")]);
    const viaCall = body("fn.touch", [data("lda", "g.stop"), call("fn.helper")]);
    const viaJump = body("fn.touch", [data("lda", "g.stop")], {
      kind: "jump",
      opcode: "jmp",
      target: "fn.helper",
      cost: Object.freeze({ bytes: 3, minCycles: 3, maxCycles: 3 }),
    });
    expect(opcodes(run([caller("fn.touch"), viaCall, helper(true)]))).toEqual(UNCHANGED);
    expect(opcodes(run([caller("fn.touch"), viaJump, helper(true)]))).toEqual(UNCHANGED);
    expect(opcodes(run([caller("fn.touch"), viaCall, helper(false)]))).toContain("tay");
  });

  it("keeps the reload when the callee reaches code it cannot read", () => {
    const firmware = body("fn.touch", [data("lda", "g.stop"), call("kernal.chrout")]);
    const numeric = body("fn.touch", [
      machineInstruction(
        cpu,
        "jsr",
        "absolute",
        Object.freeze({ kind: "absolute", value: 0xffd2 }),
      ),
    ]);
    expect(opcodes(run([caller("fn.touch"), firmware]))).toEqual(UNCHANGED);
    expect(opcodes(run([caller("fn.touch"), numeric]))).toEqual(UNCHANGED);
    expect(opcodes(run([caller("kernal.chrout")]))).toEqual(UNCHANGED);
  });

  it("keeps the reload when anything else can name or change the home", () => {
    const names = body("fn.touch", [home("lda")]);
    expect(opcodes(run([caller("fn.touch"), names]))).toEqual(UNCHANGED);
    expect(opcodes(run([caller("fn.touch", { stored: FOREIGN }), touch]))).toEqual(UNCHANGED);
    const addressed = machineInstruction(
      cpu,
      "lda",
      "immediate",
      Object.freeze({ kind: "storage" as const, requestId: HOME, addressByte: "low" as const }),
    );
    expect(
      opcodes(
        run([caller("fn.touch", { before: [addressed, implied("lsr", "accumulator")] }), touch]),
      ),
    ).toEqual(["lda", "lsr", "sta", "jsr", "ldy", "lda", "sta"]);
  });

  it("reloads only the byte that was stored", () => {
    expect(opcodes(run([caller("fn.touch", { loadHome: home("ldy", HOME, 1) }), touch]))).toEqual(
      UNCHANGED,
    );
  });

  it("needs N and Z rewritten wherever the moved transfer would leave them changed", () => {
    // The store follows a compare, so the transfer changes N and Z; the callee
    // rewrites them first, so nothing sees the difference.
    const compared = [home("lda", TEMP), immediate("cmp", 3)];
    expect(opcodes(run([caller("fn.touch", { before: compared }), touch]))).toContain("tay");
    const saves = body("fn.touch", [implied("php"), implied("plp")]);
    expect(opcodes(run([caller("fn.touch", { before: compared }), saves]))).not.toContain("tay");
    // After the removed reload, the next instruction must rewrite N and Z itself.
    expect(
      opcodes(run([caller("fn.touch", { after: [data("sta", "g.data", "absolute-y")] }), touch])),
    ).not.toContain("tay");
  });

  // A binary add already left N and Z describing A, so the moved transfer
  // changes nothing a flag-saving callee could see. A decimal add left them
  // describing the binary sum instead, so the transfer would change them.
  it("trusts an add's flags at the store only when D is proved clear", () => {
    const saves = body("fn.touch", [implied("php"), implied("plp")]);
    const binary = [home("lda", TEMP), implied("clc"), immediate("adc", 1)];
    const decimal = [home("lda", TEMP), implied("sed"), implied("clc"), immediate("adc", 1)];
    expect(opcodes(run([caller("fn.touch", { before: binary }), saves]))).toContain("tay");
    expect(opcodes(run([caller("fn.touch", { before: decimal }), saves]))).not.toContain("tay");
  });

  it("drops the store of a temporary nothing reads any more", () => {
    const result = run([
      caller("fn.touch", { stored: TEMP, before: [data("lda", "g.seed")] }),
      touch,
    ]);
    expect(opcodes(result)).toEqual(["lda", "tay", "jsr", "lda", "sta"]);
    expect(result.applied[0]!.changed).toEqual([{ block: "fn.caller.0", index: 1 }]);
  });

  it("folds an adjacent pair without a call but retains the declared local's store", () => {
    const pair = (stored: string, between: readonly MachineInstruction[] = []) =>
      body(
        "fn.caller",
        [
          data("lda", "g.seed"),
          home("sta", stored),
          ...between,
          home("ldy", stored),
          immediate("lda", 42),
          data("sta", "g.data", "absolute-y"),
        ],
        RETURN,
        { sourceFunction: SOURCE.id },
      );
    expect(opcodes(run([pair(HOME)]))).toEqual(["lda", "sta", "tay", "lda", "sta"]);
    expect(opcodes(run([pair(TEMP)]))).toEqual(["lda", "tay", "lda", "sta"]);
    expect(opcodes(run([pair(HOME, [immediate("lda", 1)])]))).toEqual([
      "lda",
      "sta",
      "lda",
      "ldy",
      "lda",
      "sta",
    ]);
  });
});
