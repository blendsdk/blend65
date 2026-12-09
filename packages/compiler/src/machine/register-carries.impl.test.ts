import { describe, expect, it } from "vitest";
import { NMOS_6510 } from "../target/nmos6510.js";
import { BYTE_WINDOW_CHANGED, machineInstruction } from "./lower-control.js";
import type { MachineBlock, MachineFunction, MachineInstruction } from "./machine-types.js";
import { registerObligationsClose, yCarriesHold } from "./register-carries.js";

const implied = (opcode: string) => machineInstruction(NMOS_6510, opcode, "implied", null);
const immediate = (opcode: string, value: number) =>
  machineInstruction(NMOS_6510, opcode, "immediate", { kind: "immediate", value });
const store = (opcode: string, value: number) =>
  machineInstruction(NMOS_6510, opcode, "absolute", { kind: "absolute", value });
const call = (label: string) =>
  machineInstruction(NMOS_6510, "jsr", "absolute", { kind: "label", label });

/** One block per entry; the last block of each body returns. */
function body(id: string, ...blocks: readonly (readonly MachineInstruction[])[]): MachineFunction {
  return {
    id,
    blocks: blocks.map(
      (instructions, index): MachineBlock => ({
        label: `${id}.${index}`,
        instructions,
        terminator:
          index === blocks.length - 1
            ? { kind: "return" }
            : { kind: "jump", opcode: "jmp", target: `${id}.${index + 1}`, cost: call("x").cost },
      }),
    ),
  };
}

const startup = body("startup", [call("frame")]);

describe("a value held in Y", () => {
  const leaf = body("leaf", [immediate("lda", 17)]);
  const clobber = body("leaf", [immediate("ldy", 0), immediate("lda", 17)]);
  const frame = body("frame", [immediate("ldy", 0), call("leaf"), implied("iny"), store("sty", 4)]);
  const carry = {
    from: { label: "frame.0", index: 1 },
    uses: [
      { label: "frame.0", index: 2 },
      { label: "frame.0", index: 3 },
    ],
    ends: [{ label: "frame.0", index: 4 }],
    calls: [{ label: "frame.0", index: 1 }],
  };

  it("survives a call whose whole body leaves Y alone", () => {
    expect(yCarriesHold({ functions: [frame, leaf], startup }, [carry])).toBe(true);
  });

  it("is refused when the callee writes Y", () => {
    expect(yCarriesHold({ functions: [frame, clobber], startup }, [carry])).toBe(false);
  });

  it("is refused when another instruction in its lifetime reads Y", () => {
    const reader = body("frame", [
      immediate("ldy", 0),
      implied("tya"),
      implied("iny"),
      store("sty", 4),
    ]);
    expect(
      yCarriesHold({ functions: [reader, leaf], startup }, [
        { ...carry, calls: [], uses: carry.uses },
      ]),
    ).toBe(false);
  });

  it("is refused when a block inside its lifetime has another entry", () => {
    const joined: MachineFunction = {
      id: "frame",
      blocks: [
        {
          label: "frame.0",
          instructions: [immediate("lda", 0)],
          terminator: {
            kind: "branch",
            opcode: "bne",
            target: "frame.2",
            fallthrough: "frame.1",
            uses: { registers: [], flags: ["z"] },
            cost: call("x").cost,
          },
        },
        {
          label: "frame.1",
          instructions: [immediate("ldy", 1)],
          terminator: { kind: "jump", opcode: "jmp", target: "frame.2", cost: call("x").cost },
        },
        { label: "frame.2", instructions: [store("sty", 4)], terminator: { kind: "return" } },
      ],
    };
    const lifetime = {
      from: { label: "frame.1", index: 1 },
      uses: [{ label: "frame.2", index: 0 }],
      ends: [{ label: "frame.2", index: 1 }],
      calls: [],
    };
    expect(yCarriesHold({ functions: [joined], startup }, [lifetime])).toBe(false);
  });
});

describe("a loop that re-enters the defining block", () => {
  const loop = (first: MachineInstruction): MachineFunction => ({
    id: "frame",
    blocks: [
      {
        label: "frame.0",
        instructions: [first, immediate("ldy", 0)],
        terminator: { kind: "jump", opcode: "jmp", target: "frame.1", cost: call("x").cost },
      },
      {
        label: "frame.1",
        instructions: [store("sty", 4)],
        terminator: {
          kind: "branch",
          opcode: "bne",
          target: "frame.0",
          fallthrough: "frame.2",
          uses: { registers: [], flags: ["z"] },
          cost: call("x").cost,
        },
      },
      { label: "frame.2", instructions: [immediate("lda", 0)], terminator: { kind: "return" } },
    ],
  });
  const lifetime = {
    from: { label: "frame.0", index: 2 },
    uses: [{ label: "frame.1", index: 0 }],
    ends: [{ label: "frame.2", index: 0 }],
    calls: [],
  };

  it("accepts instructions ahead of the definition that leave Y alone", () => {
    expect(yCarriesHold({ functions: [loop(immediate("lda", 1))], startup }, [lifetime])).toBe(
      true,
    );
  });

  it("refuses an instruction ahead of the definition that reads the old value", () => {
    expect(yCarriesHold({ functions: [loop(implied("tya"))], startup }, [lifetime])).toBe(false);
  });
});

describe("a Y difference crossing a shared callee", () => {
  const leaf = body("leaf", [immediate("lda", 17)]);
  // The first caller reads Y after the shared call. The difference starts in
  // the second caller, so only that caller's continuation may receive it.
  const first = body("first", [call("leaf"), store("sty", 4)]);
  const second = body("second", [call("leaf"), immediate("ldy", 0)]);
  const frame = body("frame", [call("first"), call("second")]);
  const program = { functions: [frame, first, second, leaf], startup };
  const start = { label: "second.0", index: 0, changed: BYTE_WINDOW_CHANGED.y };

  it("returns only to the call site that carried it", () => {
    expect(registerObligationsClose(program, { starts: [start], carries: [] })).toBe(true);
  });

  it("is refused when a raw control instruction interrupts the followed path", () => {
    const raw = body("second", [
      call("leaf"),
      machineInstruction(NMOS_6510, "jmp", "absolute", { kind: "label", label: "first.0" }),
      immediate("ldy", 0),
    ]);
    expect(
      registerObligationsClose(
        { functions: [frame, first, raw, leaf], startup },
        { starts: [start], carries: [] },
      ),
    ).toBe(false);
  });

  it("is still refused when that caller reads Y after the call", () => {
    const reads = body("second", [call("leaf"), implied("tya")]);
    expect(
      registerObligationsClose(
        { functions: [frame, first, reads, leaf], startup },
        { starts: [start], carries: [] },
      ),
    ).toBe(false);
  });
});
