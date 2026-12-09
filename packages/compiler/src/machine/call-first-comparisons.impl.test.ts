import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { SourceSpan } from "../project/types.js";
import type { StorageRequest } from "../storage/storage-types.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import {
  callFirstComparisons,
  callLeavesGlobal,
  remapRegisterObligations,
} from "./call-first-comparisons.js";
import { bindingLabel, machineInstruction } from "./lower-control.js";
import type { MachineBlock, MachineFunction, MachineInstruction } from "./machine-types.js";
import { yCarriesHold } from "./register-carries.js";

const source = `module Game;
let g: byte = 0;
function f(a: byte, b: byte): byte { return a + b; }
function writer(a: byte, b: byte): byte { g = 1; return a; }
function noisy(a: byte, b: byte): byte { poke($d020, a); return b; }
function h(): byte { g = 2; return 0; }
function step(): void { if (g == f(1, 2)) { g = writer(h(), noisy(3, 4)); } }
function main(): void { for (;;) { step(); } }`;

/** The checked program, the byte's label and the source identity of each function. */
function fixture(text = source) {
  const { checked } = effectFixture(text);
  const program = checked.program;
  const global = program.semantic.globals.find(({ name }) => name === "g");
  if (global === undefined) throw new Error("Missing global");
  const ids = new Map(
    program.semantic.functions.map((fn) => [fn.name.replace(/^Game\./u, ""), fn.id]),
  );
  return { program, g: bindingLabel("global", global.id), ids };
}

const declaration: SourceSpan = { sourceId: "src/game.blend", start: 10, end: 20 };
const owner = { sourceId: declaration.sourceId, span: declaration };
/** One private one-byte home for the copy, the result or a parameter. */
const request = (id: string, persistent = false): StorageRequest => ({
  id,
  storageClass: "temporary",
  owner,
  binding: null,
  value: id,
  type: null,
  bytes: 1,
  alignment: 1,
  region: "ram",
  ...(persistent ? { persistent } : {}),
  lifetime: {
    function: owner,
    value: id,
    definition: { block: "entry", operation: 0 },
    liveAt: [],
    callsCrossed: [],
  },
  source: declaration,
  reason: "test",
});

const label = (opcode: string, name: string) =>
  machineInstruction(NMOS_6510, opcode, "absolute", { kind: "label", label: name });
const home = (opcode: string, requestId: string) =>
  machineInstruction(NMOS_6510, opcode, "storage", { kind: "storage", requestId, offset: 0 });
const immediate = (opcode: string, value: number) =>
  machineInstruction(NMOS_6510, opcode, "immediate", { kind: "immediate", value });
const implied = (opcode: string) => machineInstruction(NMOS_6510, opcode, "implied", null);
const call = (callee: string) => label("jsr", `${callee}.entry`);

const ret: MachineBlock["terminator"] = { kind: "return" };
const branch = (opcode: string): MachineBlock["terminator"] => ({
  kind: "branch",
  opcode,
  target: "step.skip",
  fallthrough: "step.then",
  uses: { registers: [], flags: [opcode === "bne" ? "z" : "c"] },
});

/** A main-domain machine body for one source function. */
function body(
  id: string,
  sourceFunction: MachineFunction["sourceFunction"],
  blocks: readonly MachineBlock[],
): MachineFunction {
  return { id, sourceFunction, executionContext: { domain: "main" }, blocks };
}

/** Leaf bodies for every callee; `touchesY` makes `f` clobber Y. */
function callees(ids: ReturnType<typeof fixture>["ids"], touchesY = false) {
  return ["f", "writer", "noisy", "h"].map((name) =>
    body(name, ids.get(name), [
      {
        label: `${name}.entry`,
        instructions: name === "f" && touchesY ? [immediate("ldy", 0)] : [immediate("lda", 0)],
        terminator: ret,
      },
    ]),
  );
}

/** `g == f(1, 2)` as source order lowers it: copy, arguments, call, compare. */
const equality = (g: string, callee = "f", tail: readonly MachineInstruction[] = []) => [
  label("lda", g),
  home("sta", "copy"),
  immediate("lda", 1),
  home("sta", "p1"),
  immediate("lda", 2),
  home("sta", "p2"),
  call(callee),
  home("cmp", "copy"),
  ...tail,
];

/** `g < f(1, 2)`: the result is stored, the copy reloaded and compared, carry decides. */
const lessThan = (g: string) => [
  label("lda", g),
  home("sta", "copy"),
  immediate("lda", 1),
  home("sta", "p1"),
  immediate("lda", 2),
  home("sta", "p2"),
  call("f"),
  home("sta", "result"),
  home("lda", "copy"),
  home("cmp", "result"),
];

const requests = ["copy", "result", "p1", "p2"].map((id) => request(id));
const startup: MachineFunction = {
  id: "startup",
  blocks: [{ label: "startup.entry", instructions: [], terminator: ret }],
};
const tail: readonly MachineBlock[] = [
  { label: "step.then", instructions: [], terminator: ret },
  { label: "step.skip", instructions: [], terminator: ret },
];

/** Run the rewrite over `step` holding the given first block. */
function run(
  context: ReturnType<typeof fixture>,
  instructions: readonly MachineInstruction[],
  terminator = branch("bne"),
  options: { readonly touchesY?: boolean; readonly requests?: readonly StorageRequest[] } = {},
) {
  const step = body("step", context.ids.get("step"), [
    { label: "step.entry", instructions, terminator },
    ...tail,
  ]);
  const functions = [step, ...callees(context.ids, options.touchesY)];
  return callFirstComparisons(
    context.program,
    { functions, startup },
    { requests: options.requests ?? requests },
    NMOS_6510,
  );
}

const shape = (instruction: MachineInstruction) => {
  const operand = instruction.operand;
  return [
    instruction.opcode,
    operand?.kind === "label"
      ? operand.label
      : operand?.kind === "storage"
        ? operand.requestId
        : operand?.kind === "immediate"
          ? operand.value
          : null,
  ];
};

describe("comparisons that read a module byte after the call", () => {
  it("compares against the byte itself when the callee cannot change it", () => {
    const context = fixture();
    const result = run(context, equality(context.g));
    const step = result.functions[0]!;
    expect(step.blocks[0]!.instructions.map(shape)).toEqual([
      ["lda", 1],
      ["sta", "p1"],
      ["lda", 2],
      ["sta", "p2"],
      ["jsr", "f.entry"],
      ["cmp", context.g],
    ]);
    expect(step.blocks[0]!.terminator).toEqual(branch("bne"));
    expect(step.unmaterializedHomes).toEqual(["copy"]);
    expect(result.sites).toEqual([
      { owner: "step", label: "step.entry", operand: context.g, successors: [] },
    ]);
  });

  it("flips a carry branch after CLC; SBC when the source tests byte < result", () => {
    const context = fixture();
    const result = run(context, lessThan(context.g), branch("bcs"));
    const block = result.functions[0]!.blocks[0]!;
    expect(block.instructions.map(shape)).toEqual([
      ["lda", 1],
      ["sta", "p1"],
      ["lda", 2],
      ["sta", "p2"],
      ["jsr", "f.entry"],
      ["clc", null],
      ["sbc", context.g],
    ]);
    expect(block.terminator).toEqual({ ...branch("bcs"), opcode: "bcc" });
    expect(result.functions[0]!.unmaterializedHomes).toEqual(["copy", "result"]);
    expect(result.sites[0]?.successors).toEqual(["step.skip", "step.then"]);
  });

  it("takes the same branch for every byte and result", () => {
    // Binary SBC with carry clear computes A + (255 - M), carrying out exactly
    // when the sum passes 255. The original branch is taken when byte >= result.
    for (let byte = 0; byte < 256; byte += 1)
      for (let value = 0; value < 256; value += 1) {
        const carry = value + (0xff - byte) > 0xff;
        expect(!carry, `byte ${byte}, result ${value}`).toBe(byte >= value);
      }
  });

  it("keeps the copy when the callee, an argument call or volatile memory can change the byte", () => {
    const context = fixture();
    expect(run(context, equality(context.g, "writer")).sites).toEqual([]);
    expect(run(context, equality(context.g, "noisy")).sites).toEqual([]);
    const argumentWrites = [
      label("lda", context.g),
      home("sta", "copy"),
      call("h"),
      home("sta", "p1"),
      immediate("lda", 2),
      home("sta", "p2"),
      call("f"),
      home("cmp", "copy"),
    ];
    expect(run(context, argumentWrites).sites).toEqual([]);
  });

  it("follows calls through function values to every proved target", () => {
    const { checked } = effectFixture(`module Game;
let g: byte = 0;
let hook: fn(): void = &bump;
function bump(): void { g = 3; }
function quiet(): void {}
function leaf(a: byte): byte { return a; }
function through(action: fn(): void, a: byte): byte { action(); return a; }
function viaHook(a: byte): byte { hook(); return a; }
function calm(action: fn(): void, a: byte): byte { action(); return a; }
function step(): void {
  if (g == through(&bump, 1)) { g = 0; }
  if (g == viaHook(2)) { g = 1; }
  if (g == leaf(3)) { g = 2; }
  if (g == calm(&quiet, 4)) { g = 5; }
}
function main(): void { for (;;) { step(); } }`);
    const program = checked.program;
    const g = program.semantic.globals.find(({ name }) => name === "g")!.id;
    const leaves = (name: string) =>
      callLeavesGlobal(
        program,
        program.semantic.functions.find((fn) => fn.name === `Game.${name}`)!.id,
        g,
      );
    // Neither caller's own summary mentions g; the writer is reached only
    // through the parameter or the stored function value.
    expect(leaves("through")).toBe(false);
    expect(leaves("viaHook")).toBe(false);
    expect(leaves("leaf")).toBe(true);
    expect(leaves("calm")).toBe(true);
  });

  it("keeps the copy when an argument or the call could use the A it loaded", () => {
    const context = fixture();
    // The first parameter store would take the incoming A instead of the byte.
    const storesA = [
      label("lda", context.g),
      home("sta", "copy"),
      home("sta", "p1"),
      immediate("lda", 2),
      home("sta", "p2"),
      call("f"),
      home("cmp", "copy"),
    ];
    expect(run(context, storesA).sites).toEqual([]);
    // The callee would enter with a different A, N and Z.
    const callsAtOnce = [
      label("lda", context.g),
      home("sta", "copy"),
      call("f"),
      home("cmp", "copy"),
    ];
    expect(run(context, callsAtOnce).sites).toEqual([]);
  });

  it("keeps the copy when anything else reads it or it is persistent", () => {
    const context = fixture();
    expect(run(context, equality(context.g, "f", [home("lda", "copy")])).sites).toEqual([]);
    const persistent = [request("copy", true), ...requests.slice(1)];
    expect(
      run(context, equality(context.g), branch("bne"), { requests: persistent }).sites,
    ).toEqual([]);
  });

  it("keeps the copy whenever an interrupt route could write program storage", () => {
    const context = fixture(`module Game;
let g: byte = 0;
function f(a: byte, b: byte): byte { return a + b; }
function writer(a: byte, b: byte): byte { return a; }
function noisy(a: byte, b: byte): byte { return b; }
function h(): byte { return 0; }
function step(): void { if (g == f(1, 2)) { g = 1; } }
interrupt function tick(): void { g = 0; }
function main(): void { asm_php(); asm_sei(); c64.system.setIRQExclusive(&tick); asm_plp(); for (;;) { step(); } }`);
    expect(run(context, equality(context.g)).sites).toEqual([]);
  });
});

describe("register positions in a shortened block", () => {
  it("moves a Y carry across the call with the call itself", () => {
    const context = fixture();
    const instructions = [immediate("ldy", 0), ...equality(context.g), implied("iny")];
    const carry = {
      from: { label: "step.entry", index: 1 },
      uses: [{ label: "step.entry", index: 9 }],
      ends: [{ label: "step.entry", index: 10 }],
      calls: [{ label: "step.entry", index: 7 }],
    };
    for (const touchesY of [false, true]) {
      const result = run(context, instructions, ret, { touchesY });
      const moved = remapRegisterObligations({ starts: [], carries: [carry] }, result.remap);
      expect(moved?.carries).toEqual([
        {
          from: { label: "step.entry", index: 1 },
          uses: [{ label: "step.entry", index: 7 }],
          ends: [{ label: "step.entry", index: 8 }],
          calls: [{ label: "step.entry", index: 5 }],
        },
      ]);
      const program = { functions: result.functions, startup };
      expect(yCarriesHold(program, moved!.carries), `callee touches Y: ${touchesY}`).toBe(
        !touchesY,
      );
      // Without the move the call no longer sits where the carry expects it.
      expect(yCarriesHold(program, [carry])).toBe(false);
    }
  });

  it("refuses an obligation that named a removed point", () => {
    const context = fixture();
    const result = run(context, lessThan(context.g), branch("bcs"));
    const start = { label: "step.entry", index: 8, changed: 1 };
    expect(
      remapRegisterObligations({ starts: [start], carries: [] }, result.remap),
    ).toBeUndefined();
    expect(
      remapRegisterObligations({ starts: [{ ...start, index: 10 }], carries: [] }, result.remap)
        ?.starts,
    ).toEqual([{ label: "step.entry", index: 7, changed: 1 }]);
  });
});
