import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { closedRoom, zeroPageRoomSource } from "../../test-support/zero-page-room-fixture.js";
import type { SourceSpan } from "../project/types.js";
import { reserveZeroPageGlobals } from "../services/zero-page-globals.js";
import type { StorageRequest } from "../storage/storage-types.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { memoryUnitUpdates } from "./byte-unit-updates.js";
import { callFirstComparisons } from "./call-first-comparisons.js";
import { publishWithDirectReads } from "./lower-actor-publication.js";
import { bindingLabel, machineInstruction } from "./lower-control.js";
import type { MachineBlock, MachineFunction, MachineInstruction } from "./machine-types.js";

/**
 * The program lowering receives for one source, the zero-page byte's machine
 * label and each function's source identity. The byte is the first zero-page
 * declaration, so it lives at `$02`.
 */
function zeroPageProgram(text: string) {
  const { checked } = effectFixture(text);
  const reserved = reserveZeroPageGlobals(checked.program, checked.profile.storage);
  if (reserved.kind !== "complete") throw new Error("The zero-page byte does not fit");
  const [global] = reserved.program.semantic.globals;
  if (global?.placement?.at !== 0x02) throw new Error("The byte is not at $02");
  const ids = new Map(
    reserved.program.semantic.functions.map((fn) => [fn.name.replace(/^Game\./u, ""), fn.id]),
  );
  return { program: reserved.program, label: bindingLabel("global", global.id), ids };
}

const zeroPage = (opcode: string, label: string) =>
  machineInstruction(NMOS_6510, opcode, "zero-page", { kind: "label", label });
const absolute = (opcode: string, label: string) =>
  machineInstruction(NMOS_6510, opcode, "absolute", { kind: "label", label });
const home = (opcode: string, requestId: string) =>
  machineInstruction(NMOS_6510, opcode, "storage", { kind: "storage", requestId, offset: 0 });
const immediate = (opcode: string, value: number) =>
  machineInstruction(NMOS_6510, opcode, "immediate", { kind: "immediate", value });
const implied = (opcode: string) => machineInstruction(NMOS_6510, opcode, "implied", null);
const ret: MachineBlock["terminator"] = { kind: "return" };

/** A main-domain machine body for one source function. */
function body(
  id: string,
  sourceFunction: MachineFunction["sourceFunction"],
  blocks: readonly MachineBlock[],
): MachineFunction {
  return { id, sourceFunction, executionContext: { domain: "main" }, blocks };
}

/** Opcode, addressing mode, size and fastest cycle count of each instruction. */
const forms = (instructions: readonly MachineInstruction[]) =>
  instructions.map(({ opcode, mode, cost }) => [opcode, mode, cost.bytes, cost.minCycles]);

describe("unit updates of a zero-page byte", () => {
  const source = (alias: string) => `module Game;
zeropage { count: byte = 0; }
function step(): void { count = count + 1; }
function back(): void { count = count - 1; }
function main(): void { ${alias} step(); back(); }`;

  /** Fold the register forms of `count = count + 1` and `count = count - 1`. */
  function fold(alias: string) {
    const { program, label, ids } = zeroPageProgram(source(alias));
    const update = (name: string, step: "inx" | "dex") =>
      body(name, ids.get(name), [
        {
          label: `${name}.entry`,
          instructions: [zeroPage("ldx", label), implied(step), zeroPage("stx", label)],
          terminator: ret,
        },
      ]);
    return memoryUnitUpdates(
      program,
      [update("step", "inx"), update("back", "dex")],
      NMOS_6510,
      new Set(),
    );
  }

  /** The instruction forms of each body's only block. */
  const bodies = (functions: readonly MachineFunction[]) =>
    functions.map(({ blocks }) => forms(blocks[0]!.instructions));

  it("folds each register form into one two-byte, five-cycle zero-page INC or DEC", () => {
    const result = fold("");
    expect(bodies(result.functions)).toEqual([
      [["inc", "zero-page", 2, 5]],
      [["dec", "zero-page", 2, 5]],
    ]);
    expect(result.sites).toHaveLength(2);
  });

  it("keeps the register forms when a constant poke also reaches the byte", () => {
    const result = fold("poke($02, 1);");
    expect(bodies(result.functions)).toEqual([
      [
        ["ldx", "zero-page", 2, 3],
        ["inx", "implied", 1, 2],
        ["stx", "zero-page", 2, 3],
      ],
      [
        ["ldx", "zero-page", 2, 3],
        ["dex", "implied", 1, 2],
        ["stx", "zero-page", 2, 3],
      ],
    ]);
    expect(result.sites).toEqual([]);
  });
});

describe("call-first comparisons of a zero-page byte", () => {
  const source = (alias: string) => `module Game;
zeropage { g: byte = 0; }
function f(a: byte, b: byte): byte { return a + b; }
function step(): void { if (g == f(1, 2)) { g = 3; } }
function main(): void { ${alias} for (;;) { step(); } }`;

  const declaration: SourceSpan = { sourceId: "src/game.blend", start: 10, end: 20 };
  const owner = { sourceId: declaration.sourceId, span: declaration };
  /** One private one-byte home for the copy, the result or a parameter. */
  const request = (id: string): StorageRequest => ({
    id,
    storageClass: "temporary",
    owner,
    binding: null,
    value: id,
    type: null,
    bytes: 1,
    alignment: 1,
    region: "ram",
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

  /**
   * Rewrite `g == f(1, 2)` or `g < f(1, 2)` as source order lowers it, with
   * `g` read in zero page.
   */
  function rewrite(alias: string, comparison: "equal" | "less" = "equal") {
    const { program, label, ids } = zeroPageProgram(source(alias));
    const arguments_ = [
      immediate("lda", 1),
      home("sta", "p1"),
      immediate("lda", 2),
      home("sta", "p2"),
      absolute("jsr", "f.entry"),
    ];
    const compare =
      comparison === "equal"
        ? [home("cmp", "copy")]
        : [home("sta", "result"), home("lda", "copy"), home("cmp", "result")];
    const step = body("step", ids.get("step"), [
      {
        label: "step.entry",
        instructions: [zeroPage("lda", label), home("sta", "copy"), ...arguments_, ...compare],
        terminator: {
          kind: "branch",
          opcode: comparison === "equal" ? "bne" : "bcs",
          target: "step.skip",
          fallthrough: "step.then",
          uses: { registers: [], flags: [comparison === "equal" ? "z" : "c"] },
        },
      },
      { label: "step.then", instructions: [], terminator: ret },
      { label: "step.skip", instructions: [], terminator: ret },
    ]);
    const f = body("f", ids.get("f"), [
      { label: "f.entry", instructions: [immediate("lda", 0)], terminator: ret },
    ]);
    const startup: MachineFunction = {
      id: "startup",
      blocks: [{ label: "startup.entry", instructions: [], terminator: ret }],
    };
    return callFirstComparisons(
      program,
      { functions: [step, f], startup },
      { requests: ["copy", "result", "p1", "p2"].map(request) },
      NMOS_6510,
    );
  }

  /** The rewritten block's opcodes, and the forms from the call onwards. */
  const rewritten = (result: ReturnType<typeof rewrite>) => {
    const instructions = result.functions[0]!.blocks[0]!.instructions;
    return {
      opcodes: instructions.map(({ opcode }) => opcode),
      afterCall: forms(
        instructions.slice(instructions.findIndex(({ opcode }) => opcode === "jsr")),
      ),
    };
  };

  it("compares against the byte after the call, keeping its zero-page operand", () => {
    const result = rewrite("");
    expect(rewritten(result)).toEqual({
      opcodes: ["lda", "sta", "lda", "sta", "jsr", "cmp"],
      afterCall: [
        ["jsr", "absolute", 3, 6],
        ["cmp", "zero-page", 2, 3],
      ],
    });
    expect(result.sites).toHaveLength(1);
  });

  it("subtracts the byte after the call with a zero-page SBC when the source tests byte < result", () => {
    const result = rewrite("", "less");
    expect(rewritten(result)).toEqual({
      opcodes: ["lda", "sta", "lda", "sta", "jsr", "clc", "sbc"],
      afterCall: [
        ["jsr", "absolute", 3, 6],
        ["clc", "implied", 1, 2],
        ["sbc", "zero-page", 2, 3],
      ],
    });
    expect(result.sites).toHaveLength(1);
  });

  it("keeps the source order when a constant poke also reaches the byte", () => {
    expect(rewrite("poke($02, 1);").sites).toEqual([]);
  });
});

describe("direct sprite publication with zero-page inputs", () => {
  /** Each global input the direct-read body loads, with its opcode, mode, size and cycles. */
  function publicationReads(source: string) {
    const { candidate, checked, program } = closedRoom(source, "publication");
    const publication = candidate.lowered.program.storageSelection?.sourceFacts?.actorPublication;
    const replaced = publishWithDirectReads(
      candidate.lowered.program.functions,
      program,
      publication,
      candidate.lowered.inventory,
      checked.profile,
    );
    const fn = replaced?.find(({ sourceFunction }) => sourceFunction === publication?.id);
    if (fn === undefined) throw new Error("The publication body was not replaced");
    const names = new Map(
      program.semantic.globals.map((global) => [
        bindingLabel("global", global.id),
        global.name?.replace(/^Game\./u, ""),
      ]),
    );
    return fn.blocks.flatMap(({ instructions }) =>
      instructions.flatMap(({ opcode, mode, operand, cost }) =>
        operand?.kind === "label" && names.has(operand.label) && mode !== "immediate"
          ? [[opcode, names.get(operand.label), mode, cost.bytes, cost.minCycles]]
          : [],
      ),
    );
  }

  it("reads each input in the addressing mode of the place it lives", () => {
    // Three inputs live in the zero-page block; the animation frame stays in RAM.
    expect(publicationReads(zeroPageRoomSource)).toEqual([
      ["lda", "feet", "zero-page", 2, 3],
      ["lda", "playerColumn", "zero-page", 2, 3],
      ["lda", "enemyColumn", "zero-page", 2, 3],
      ["adc", "animationFrame", "absolute", 3, 4],
    ]);
  });

  it("adds a zero-page animation frame with a zero-page ADC", () => {
    const frame = "let animationFrame: byte = 0;";
    const block = " }\nlet enemyMovingRight";
    if (!zeroPageRoomSource.includes(frame) || !zeroPageRoomSource.includes(block))
      throw new Error("The Room no longer declares its animation frame as expected");
    const source = zeroPageRoomSource
      .replace(frame, "")
      .replace(block, ` animationFrame: byte = 0;${block}`);
    expect(publicationReads(source).at(-1)).toEqual(["adc", "animationFrame", "zero-page", 2, 3]);
  });
});
