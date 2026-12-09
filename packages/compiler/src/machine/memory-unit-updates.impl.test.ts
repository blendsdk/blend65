import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { byteUnitContinuationsClose, memoryUnitUpdates } from "./byte-unit-updates.js";
import {
  BYTE_WINDOW_CHANGED,
  bindingLabel,
  byteWindowStateMask,
  machineInstruction,
} from "./lower-control.js";
import { instructionAccessEnvelope } from "./nmos6510-access.js";
import type { MachineFunction, MachineInstruction } from "./machine-types.js";

const source = `module Game;
let count: byte = 0;
function step(): void { count = count + 1; }
function back(): void { count = count - 1; }
function main(): void { step(); back(); }`;

/** The checked program and the machine names of its byte and two update bodies. */
function fixture(text = source) {
  const { checked } = effectFixture(text);
  const program = checked.program;
  const global = program.semantic.globals.find(({ name }) => name === "count");
  const bodies = new Map(
    program.semantic.functions.map((fn) => [fn.name.replace(/^Game\./u, ""), fn.id]),
  );
  if (global === undefined) throw new Error("Missing global");
  return { program, label: bindingLabel("global", global.id), bodies };
}

const absolute = (opcode: string, label: string) =>
  machineInstruction(NMOS_6510, opcode, "absolute", { kind: "label", label });
const implied = (opcode: string) => machineInstruction(NMOS_6510, opcode, "implied", null);
const immediate = (opcode: string, value: number) =>
  machineInstruction(NMOS_6510, opcode, "immediate", { kind: "immediate", value });

/** One main-domain void body holding exactly the given instructions. */
function body(
  id: string,
  sourceFunction: MachineFunction["sourceFunction"],
  instructions: readonly MachineInstruction[],
): MachineFunction {
  return {
    id,
    sourceFunction,
    executionContext: { domain: "main" },
    blocks: [{ label: `${id}.entry`, instructions, terminator: { kind: "return" } }],
  };
}

/** The register form of one unit update, as the byte update selection emits it. */
const registerForm = (label: string, step: "inx" | "dex") => [
  absolute("ldx", label),
  implied(step),
  absolute("stx", label),
];

describe("memory unit updates", () => {
  it("folds each register unit update of an ordinary byte into one INC or DEC", () => {
    const { program, label, bodies } = fixture();
    const functions = [
      body("step", bodies.get("step"), registerForm(label, "inx")),
      body("back", bodies.get("back"), registerForm(label, "dex")),
    ];
    const result = memoryUnitUpdates(program, functions, NMOS_6510, new Set());
    expect(
      result.functions.map(({ blocks }) =>
        blocks[0]!.instructions.map(({ opcode, mode, cost }) => [opcode, mode, cost.bytes]),
      ),
    ).toEqual([[["inc", "absolute", 3]], [["dec", "absolute", 3]]]);
    expect(result.sites.map(({ owner, index }) => [owner, index])).toEqual([
      ["step", 0],
      ["back", 0],
    ]);
  });

  it("reads the byte once and writes it twice, changing only N, Z and the byte", () => {
    const { program, label, bodies } = fixture();
    const [update] = memoryUnitUpdates(
      program,
      [body("step", bodies.get("step"), registerForm(label, "inx"))],
      NMOS_6510,
      new Set(),
    ).functions[0]!.blocks[0]!.instructions;
    if (update === undefined) throw new Error("Expected the folded update");
    expect(update.operand).toEqual({ kind: "label", label });
    const accesses = instructionAccessEnvelope({
      cpu: NMOS_6510,
      instruction: update,
      pc: 0x0900,
      labels: new Map([[label, 0x0d34]]),
    });
    expect(
      accesses?.filter(({ role }) => role === "data").map(({ kind, ranges }) => [kind, ranges]),
    ).toEqual([
      ["read", [{ start: 0x0d34, end: 0x0d34 }]],
      ["write", [{ start: 0x0d34, end: 0x0d34 }]],
      ["write", [{ start: 0x0d34, end: 0x0d34 }]],
    ]);
    const { a, x, y, c, v, n, z } = BYTE_WINDOW_CHANGED;
    const defined = byteWindowStateMask(update.defines);
    expect(defined & (n | z)).toBe(n | z);
    expect(defined & (a | x | y | c | v)).toBe(0);
    expect(update.cost).toMatchObject({ bytes: 3, minCycles: 6, maxCycles: 6 });
  });

  it("never folds a window whose operand is a fixed hardware address", () => {
    const { program, bodies } = fixture();
    const border = (opcode: string) =>
      machineInstruction(NMOS_6510, opcode, "absolute", { kind: "absolute", value: 0xd020 });
    const functions = [
      body("step", bodies.get("step"), [border("ldx"), implied("inx"), border("stx")]),
    ];
    const result = memoryUnitUpdates(program, functions, NMOS_6510, new Set());
    expect(result.sites).toEqual([]);
    expect(result.functions).toEqual(functions);
  });

  it("leaves blocks holding proved positions, foreign bytes and partial windows alone", () => {
    const { program, label, bodies } = fixture();
    const kept = body("step", bodies.get("step"), registerForm(label, "inx"));
    const foreign = body("back", bodies.get("back"), registerForm("global.elsewhere", "dex"));
    const partial = body("other", bodies.get("step"), [
      absolute("ldx", label),
      implied("inx"),
      absolute("sta", label),
    ]);
    const result = memoryUnitUpdates(
      program,
      [kept, foreign, partial],
      NMOS_6510,
      new Set(["step.entry"]),
    );
    expect(result.sites).toEqual([]);
    expect(result.functions).toEqual([kept, foreign, partial]);
  });

  it("keeps the register form when an interrupt handler could write between the two writes", () => {
    const { program, label, bodies } = fixture(`module Game;
let count: byte = 0;
function step(): void { count = count + 1; }
interrupt function tick(): void { count = 0; }
function main(): void { asm_php(); asm_sei(); c64.system.setIRQExclusive(&tick); asm_plp(); for (;;) { step(); } }`);
    const functions = [body("step", bodies.get("step"), registerForm(label, "inx"))];
    expect(memoryUnitUpdates(program, functions, NMOS_6510, new Set()).sites).toEqual([]);
  });

  it("rejects a continuation that still reads X, A or C after the update", () => {
    const { program, label, bodies } = fixture();
    const startup = body("startup", undefined, [absolute("jsr", "step.entry"), implied("cld")]);
    // Every register and flag the window may change is overwritten after the reads under test.
    const caller = (...after: MachineInstruction[]) =>
      body("main", bodies.get("main"), [
        absolute("jsr", "step.entry"),
        ...after,
        immediate("ldx", 0),
        immediate("lda", 0),
        implied("clc"),
        implied("clv"),
      ]);
    const folded = memoryUnitUpdates(
      program,
      [body("step", bodies.get("step"), registerForm(label, "inx"))],
      NMOS_6510,
      new Set(),
    );
    const closes = (...after: MachineInstruction[]) =>
      byteUnitContinuationsClose(
        {
          startup: {
            ...startup,
            blocks: [{ ...startup.blocks[0]!, instructions: [implied("cld")] }],
          },
          functions: [...folded.functions, caller(...after)],
        },
        folded.sites,
      );
    expect(closes(), "nothing reads the changed state").toBe(true);
    expect(closes(implied("txa")), "X result of the register form").toBe(false);
    expect(closes(implied("tay")), "A as left by the source form").toBe(false);
    expect(closes(immediate("lda", 0), immediate("adc", 0)), "carry").toBe(false);
  });
});
