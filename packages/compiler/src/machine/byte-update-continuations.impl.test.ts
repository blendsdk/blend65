import { describe, expect, it } from "vitest";
import { NMOS_6510 } from "../target/nmos6510.js";
import { continuationsIgnoreState } from "./byte-update-continuations.js";
import { BYTE_WINDOW_CHANGED, machineCost, machineInstruction } from "./lower-control.js";
import type { MachineFunction, MachineInstruction } from "./machine-types.js";

/** Give each body its real entry alias and a separate counted return. */
function body(id: string, ...instructions: readonly MachineInstruction[]): MachineFunction {
  return { id, blocks: [{ label: `${id}.entry`, instructions, terminator: { kind: "return" } }] };
}

function call(label: string): MachineInstruction {
  return machineInstruction(NMOS_6510, "jsr", "absolute", { kind: "label", label });
}

const step: MachineFunction = {
  id: "step",
  blocks: [
    {
      label: "step.entry",
      instructions: [],
      terminator: { kind: "fallthrough", target: "step.end" },
    },
    { label: "step.end", instructions: [], terminator: { kind: "return" } },
  ],
};
const killsX = machineInstruction(NMOS_6510, "ldx", "immediate", {
  kind: "immediate",
  value: 0,
});
const readsX = machineInstruction(NMOS_6510, "txa", "implied", null);

it("counts a second caller using the first block label before declaring X dead", () => {
  const first = body("first", call("step"), killsX);
  const start = [{ block: step.blocks[1]!, index: 0, changed: BYTE_WINDOW_CHANGED.x }];
  const startup = body("startup");
  expect(
    continuationsIgnoreState(
      { startup, functions: [first, body("alias", call("step.entry"), killsX), step] },
      start,
    ),
  ).toBe(true);
  expect(
    continuationsIgnoreState(
      { startup, functions: [first, body("alias", call("step.entry"), readsX), step] },
      start,
    ),
  ).toBe(false);
  expect(
    continuationsIgnoreState(
      { startup, functions: [first, body("interior", call("step.end"), killsX), step] },
      start,
    ),
  ).toBe(false);
});

it("follows a call through its entry alias while overflow can still be observed", () => {
  const first = body("first", call("status.entry"));
  const common = {
    startup: body("startup"),
    functions: [first, body("status", machineInstruction(NMOS_6510, "clv", "implied", null))],
  };
  const start = [{ block: first.blocks[0]!, index: 0, changed: BYTE_WINDOW_CHANGED.v }];
  expect(continuationsIgnoreState(common, start)).toBe(true);
  expect(
    continuationsIgnoreState(
      {
        ...common,
        functions: [first, body("status", machineInstruction(NMOS_6510, "php", "implied", null))],
      },
      start,
    ),
  ).toBe(false);
});

describe("a program exit through the startup's restoration", () => {
  const lda = (value: number) =>
    machineInstruction(NMOS_6510, "lda", "immediate", { kind: "immediate", value });
  const plp = machineInstruction(NMOS_6510, "plp", "implied", null);
  const sty = machineInstruction(NMOS_6510, "sty", "absolute", { kind: "absolute", value: 0x0400 });
  /** A main whose last block jumps to the restoration, and a startup ending in it. */
  function exiting(...restore: readonly MachineInstruction[]) {
    const main: MachineFunction = {
      id: "main",
      blocks: [
        {
          label: "main.entry",
          instructions: [],
          terminator: {
            kind: "jump",
            opcode: "jmp",
            target: "startup.restore",
            cost: machineCost(NMOS_6510, "jmp", "absolute"),
          },
        },
      ],
    };
    const startup: MachineFunction = {
      id: "startup",
      blocks: [
        {
          label: "startup.entry",
          instructions: [],
          terminator: { kind: "fallthrough", target: "main.entry" },
        },
        { label: "startup.restore", instructions: restore, terminator: { kind: "return" } },
      ],
    };
    return { program: { startup, functions: [main] }, start: main.blocks[0]! };
  }
  const changed = BYTE_WINDOW_CHANGED.y | BYTE_WINDOW_CHANGED.a | BYTE_WINDOW_CHANGED.z;

  it("should hand back no register when the restoration rewrites the flags", () => {
    const { program, start } = exiting(lda(1), plp);
    const starts = [{ block: start, index: 0, changed }];
    expect(continuationsIgnoreState(program, starts, { programExit: true })).toBe(true);
    // Without the option no jump into another body is followed.
    expect(continuationsIgnoreState(program, starts)).toBe(false);
  });

  it("should refuse a flag that reaches the return to the program's caller", () => {
    const { program, start } = exiting(lda(1));
    const starts = [{ block: start, index: 0, changed: BYTE_WINDOW_CHANGED.c }];
    expect(continuationsIgnoreState(program, starts, { programExit: true })).toBe(false);
  });

  it("should refuse a restoration that reads a changed register", () => {
    const { program, start } = exiting(sty, plp);
    const starts = [{ block: start, index: 0, changed }];
    expect(continuationsIgnoreState(program, starts, { programExit: true })).toBe(false);
  });
});
