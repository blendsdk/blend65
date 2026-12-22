import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { machineInstruction, machineState } from "../machine/lower-control.js";
import type { MachineBlock, MachineProgram } from "../machine/machine-types.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { cycleWriteAddress } from "./entry-write-address.js";
import { measureCooperativeCycles } from "../../test-support/cooperative-cycle-fixture.js";

const source = effectFixture(
  "module Game; function main():void { poke(peekw($C110),42); }",
  "none",
  false,
).checked.program;
const operation = source.semantic.functions
  .flatMap((fn) => fn.blocks.flatMap((block) => block.operations))
  .find((op) => op.kind === "memory-write");
if (!operation) throw new Error("Missing actual raw source association");
const sourceSpan = operation.span;
const immediate = (opcode: string, value: number) =>
  machineInstruction(NMOS_6510, opcode, "immediate", { kind: "immediate", value });
const zeroPage = (opcode: string, value: number) =>
  machineInstruction(NMOS_6510, opcode, "zero-page", { kind: "absolute", value });

/** Split setup from the actual store, with independent physical edges and a real raw source. */
function fixture(destination: number): {
  program: MachineProgram;
  store: ReturnType<typeof zeroPage>;
} {
  const store = {
    ...machineInstruction(NMOS_6510, "sta", "indirect-indexed-y", {
      kind: "absolute",
      value: 0x20,
    }),
    source: sourceSpan,
  };
  const blocks: MachineBlock[] = [
    {
      label: "setup",
      origin: 0x1000,
      instructions: [
        immediate("lda", destination & 255),
        zeroPage("sta", 0x20),
        immediate("lda", destination >>> 8),
        zeroPage("sta", 0x21),
      ],
      terminator: {
        kind: "jump",
        opcode: "jmp",
        target: "write",
        cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
      },
    },
    {
      label: "write",
      origin: 0x1100,
      instructions: [immediate("lda", 1), immediate("ldy", 0), store, immediate("lda", 0)],
      terminator: {
        kind: "branch",
        opcode: "bne",
        target: "never",
        fallthrough: "done",
        uses: machineState([], ["z"]),
        cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
      },
    },
    {
      label: "done",
      origin: 0x110a,
      instructions: [],
      terminator: { kind: "return", opcode: "rts" },
    },
    {
      label: "never",
      origin: 0x1120,
      instructions: [],
      terminator: {
        kind: "jump",
        opcode: "jmp",
        target: "never",
        cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
      },
    },
  ];
  return {
    store,
    program: {
      cycleSource: source,
      startup: { id: "startup", blocks },
      functions: [],
      data: [],
      requiredStorage: [],
    },
  };
}

it.each([0x0100, 0x01ff, 0x1107])(
  "should retain a predecessor-proved stack/code destination %i",
  (address) => {
    const { program, store } = fixture(address);
    expect(cycleWriteAddress(program, store).kind).not.toBe("unbounded");
    expect(measureCooperativeCycles(program)).toEqual({ kind: "unknown" });
  },
);

it("should retain the independently priced split-block RAM control", () => {
  const { program, store } = fixture(0xc200);
  expect(cycleWriteAddress(program, store)).toEqual({
    kind: "bounded",
    ranges: [{ start: 0xc200, end: 0xc200 }],
  });
  // Four LDA, two ZP stores, LDY, indirect STA, JMP, untaken BNE and RTS.
  expect(measureCooperativeCycles(program)).toEqual({ kind: "exact", value: 33 });
});

it("should fail closed when two incoming pointer setups disagree", () => {
  const { program, store } = fixture(0xc200);
  const setup = program.startup.blocks[0]!;
  const other: MachineBlock = {
    ...setup,
    label: "other",
    origin: 0x1200,
    instructions: [
      immediate("lda", 0),
      zeroPage("sta", 0x20),
      immediate("lda", 1),
      zeroPage("sta", 0x21),
    ],
  };
  const changed: MachineProgram = {
    ...program,
    startup: {
      ...program.startup,
      blocks: [
        {
          ...setup,
          terminator: {
            kind: "branch",
            opcode: "bne",
            target: "write",
            fallthrough: "other",
            uses: machineState([], ["z"]),
            cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
          },
        },
        other,
        ...program.startup.blocks.slice(1),
      ],
    },
  };
  expect(cycleWriteAddress(changed, store).kind).toBe("unknown");
});

it("should not lose a pinned incoming setup at a cross-body jump", () => {
  const { program, store } = fixture(0x0100);
  const changed: MachineProgram = {
    ...program,
    startup: { ...program.startup, blocks: program.startup.blocks.slice(0, 1) },
    functions: [{ id: "writer", blocks: program.startup.blocks.slice(1) }],
  };
  expect(cycleWriteAddress(changed, store).kind).not.toBe("unbounded");
});
