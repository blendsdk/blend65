import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { machineInstruction, machineState } from "../machine/lower-control.js";
import type {
  MachineFunction,
  MachineProgram,
  MachineTerminator,
} from "../machine/machine-types.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { measureCooperativeCycles } from "../../test-support/cooperative-cycle-fixture.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";

const cycleSource = effectFixture(
  "module Game; function main():void { poke(peekw($C110),1); }",
  "none",
  false,
).checked.program;
const writerFreeSource = effectFixture("module Game; function main():void {}", "none", false)
  .checked.program;
const rawWrite = cycleSource.semantic.functions
  .flatMap((fn) => fn.blocks.flatMap((block) => block.operations))
  .find((op) => op.kind === "memory-write");
if (!rawWrite) throw new Error("Missing actual raw-write source association");
const rawWriteSpan = rawWrite.span;
const instruction = (opcode: string, value: number, mode = "absolute") =>
  machineInstruction(NMOS_6510, opcode, mode, {
    kind: mode === "immediate" ? "immediate" : "absolute",
    value,
  });
const jump = (target: string): MachineTerminator => ({
  kind: "jump",
  opcode: "jmp",
  target,
  cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
});
const rts = {
  kind: "return",
  opcode: "rts",
  cost: { bytes: 1, minCycles: 6, maxCycles: 6 },
} as const;
const branch = (target: string, fallthrough: string): MachineTerminator => ({
  kind: "branch",
  opcode: "bne",
  target,
  fallthrough,
  uses: machineState([], ["z"]),
  cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
});

/**
 * LDA #1; STA address; LDA #0; BNE never; RTS. Patching $1006 changes
 * the second immediate to one, so the real processor never reaches RTS.
 * With a disjoint write the independent total is 2+4+2+2+6 = 16 clocks.
 */
function fixture(
  address: number,
  opcode = "sta",
  mode = "absolute",
  long = false,
  mapped = false,
): MachineProgram {
  const setup = mapped
    ? [
        instruction("lda", 7, "immediate"),
        instruction("sta", 0, "zero-page"),
        instruction("lda", 6, "immediate"),
        instruction("sta", 1, "zero-page"),
      ]
    : [];
  const setupBytes = setup.reduce((sum, i) => sum + i.cost.bytes, 0);
  const instructions = [
    instruction("lda", 1, "immediate"),
    {
      ...instruction(opcode, address, mode),
      ...(mode === "indirect-indexed-y" ? { source: rawWriteSpan } : {}),
    },
    instruction("lda", 0, "immediate"),
  ];
  const after = 0x1002 + instructions.reduce((sum, i) => sum + i.cost.bytes, 0);
  const end: MachineTerminator = long
    ? {
        kind: "long-branch",
        opcode: "bne",
        uses: machineState([], ["z"]),
        fallthrough: "never",
        jump: { opcode: "jmp", target: "done", cost: { bytes: 3, minCycles: 3, maxCycles: 3 } },
        cost: { bytes: 5, minCycles: 3, maxCycles: 5 },
      }
    : branch("never", "done");
  return {
    cycleSource: mode === "indirect-indexed-y" ? cycleSource : writerFreeSource,
    startup: {
      id: "startup",
      blocks: [
        ...(mapped
          ? [
              {
                label: "mapping",
                origin: 0x1000 - setupBytes,
                instructions: setup,
                terminator: { kind: "fallthrough" as const, target: "entry" },
              },
            ]
          : []),
        {
          label: "entry",
          origin: 0x1000,
          instructions,
          terminator: end,
        },
        { label: "done", origin: long ? 0x1040 : after, instructions: [], terminator: rts },
        {
          label: "never",
          origin: long ? after + 3 : 0x1010,
          instructions: [machineInstruction(NMOS_6510, "nop", "implied", null)],
          terminator: jump("never"),
        },
      ],
    },
    functions: [],
    data: [],
    requiredStorage: [],
  };
}

describe("constant-branch encoded-byte stability", () => {
  it.each([0x1005, 0x1006, 0x1007, 0x1008])(
    "should not prune a branch when a local store can patch code byte %i",
    (address) => {
      expect(measureCooperativeCycles(fixture(address))).toEqual({ kind: "unknown" });
    },
  );

  it("should retain the 16-clock result for a disjoint store", () => {
    expect(measureCooperativeCycles(fixture(0xc200))).toEqual({ kind: "exact", value: 16 });
  });

  it("should treat a possible indexed code write as unproved stability", () => {
    expect(measureCooperativeCycles(fixture(0x0ff0, "sta", "absolute-x"))).toEqual({
      kind: "unknown",
    });
    expect(measureCooperativeCycles(fixture(0xc200, "sta", "absolute-x"))).toEqual({
      kind: "exact",
      value: 17,
    });
  });

  it("should price an unbounded store without treating its pointer home as the destination", () => {
    const cycles = measureCooperativeCycles(fixture(2, "sta", "indirect-indexed-y", false, true));
    // LDA #7; STA $00; LDA #6; STA $01 costs ten clocks. The original
    // body still costs eighteen; the entry meter must charge both portions.
    expect(cycles).toEqual({ kind: "exact", value: 28 });
    const body = cycles.kind === "exact" ? { kind: "exact", value: cycles.value - 10 } : cycles;
    expect(body).toEqual({
      kind: "exact",
      value: 18,
    });
  });

  it("should keep an unbounded source unknown without proved startup mapping", () => {
    expect(deriveEntryPathCycles(fixture(2, "sta", "indirect-indexed-y"))).toEqual({
      kind: "unknown",
    });
  });

  it("should protect code bytes against read-modify-write instructions", () => {
    expect(measureCooperativeCycles(fixture(0x1006, "inc"))).toEqual({ kind: "unknown" });
    expect(measureCooperativeCycles(fixture(0xc200, "inc"))).toEqual({ kind: "exact", value: 18 });
  });

  it.each([0x1009, 0x100a, 0x100b])(
    "should protect every JMP byte in a relaxed conditional transfer at %i",
    (address) => {
      expect(measureCooperativeCycles(fixture(address, "sta", "absolute", true))).toEqual({
        kind: "unknown",
      });
    },
  );

  it("should retain the physical relaxed-edge cost for a disjoint write", () => {
    expect(measureCooperativeCycles(fixture(0xc200, "sta", "absolute", true))).toEqual({
      kind: "exact",
      value: 19,
    });
  });

  it.each([false, true])("should inspect a called code writer, with overlap %s", (overlap) => {
    const program = fixture(0xc200);
    const writer: MachineFunction = {
      id: "writer",
      blocks: [
        {
          label: "writer-entry",
          origin: 0x2000,
          instructions: [
            instruction("lda", 1, "immediate"),
            instruction("sta", overlap ? 0x1006 : 0xc200),
          ],
          terminator: rts,
        },
      ],
    };
    const call = machineInstruction(NMOS_6510, "jsr", "absolute", {
      kind: "label",
      label: "writer",
    });
    const changed = {
      ...program,
      startup: {
        ...program.startup,
        blocks: program.startup.blocks.map((block) =>
          block.label === "entry"
            ? {
                ...block,
                instructions: [
                  instruction("lda", 1, "immediate"),
                  call,
                  instruction("lda", 0, "immediate"),
                ],
              }
            : block,
        ),
      },
      functions: [writer],
    };
    expect(measureCooperativeCycles(changed)).toEqual(
      overlap ? { kind: "unknown" } : { kind: "exact", value: 30 },
    );
  });

  it("should not trust a writer whose encoded operand can itself be patched", () => {
    const program = fixture(0x2004);
    const writer: MachineFunction = {
      id: "writer",
      blocks: [
        {
          label: "writer-entry",
          origin: 0x2000,
          instructions: [instruction("lda", 1, "immediate"), instruction("sta", 0xc209)],
          terminator: rts,
        },
      ],
    };
    const call = machineInstruction(NMOS_6510, "jsr", "absolute", {
      kind: "label",
      label: "writer",
    });
    const changed = {
      ...program,
      startup: {
        ...program.startup,
        blocks: [
          {
            label: "entry",
            origin: 0x1000,
            instructions: [
              instruction("lda", 0x10, "immediate"),
              instruction("sta", 0x2004),
              call,
              instruction("lda", 0, "immediate"),
            ],
            terminator: branch("never", "done"),
          },
          { ...program.startup.blocks[1]!, origin: 0x100c },
          program.startup.blocks[2]!,
        ],
      },
      functions: [writer],
    };
    expect(measureCooperativeCycles(changed)).toEqual({ kind: "unknown" });
  });
});
