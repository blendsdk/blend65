import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { machineInstruction, machineState } from "../machine/lower-control.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";
import type { MachineBlock } from "../machine/machine-types.js";
import { measureCooperativeCycles } from "../../test-support/cooperative-cycle-fixture.js";

const source = effectFixture("module Game; function main():void {}", "none", false).checked.program;
const immediate = (opcode: string, value: number) =>
  machineInstruction(NMOS_6510, opcode, "immediate", { kind: "immediate", value });
const zeroPage = (opcode: string, value: number) =>
  machineInstruction(NMOS_6510, opcode, "zero-page", { kind: "absolute", value });

/** Establish the actual pointer pair; its indirect opcode does not make the destination unbounded. */
function fixture(address: number) {
  const origin = address <= 1 ? 0xa000 : 0x1000;
  const setup: MachineBlock[] =
    address <= 1
      ? [
          {
            label: "mapping",
            origin: 0x1000,
            instructions: [
              immediate("lda", 7),
              zeroPage("sta", 0),
              immediate("lda", 6),
              zeroPage("sta", 1),
            ],
            terminator: {
              kind: "jump",
              opcode: "jmp",
              target: "entry",
              cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
            },
          },
        ]
      : [];
  return {
    cycleSource: source,
    startup: {
      id: "startup",
      blocks: [
        ...setup,
        {
          label: "entry",
          origin,
          instructions: [
            immediate("lda", address & 255),
            zeroPage("sta", 0x20),
            immediate("lda", address >>> 8),
            zeroPage("sta", 0x21),
            immediate("lda", 1),
            immediate("ldy", 0),
            machineInstruction(NMOS_6510, "sta", "indirect-indexed-y", {
              kind: "absolute",
              value: 0x20,
            }),
            immediate("lda", 0),
          ],
          terminator: {
            kind: "branch" as const,
            opcode: "bne",
            target: "never",
            fallthrough: "done",
            uses: machineState([], ["z"]),
            cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
          },
        },
        {
          label: "done",
          origin: origin + 0x12,
          instructions: [],
          terminator: { kind: "return" as const, opcode: "rts" as const },
        },
        {
          label: "never",
          origin: origin + 0x20,
          instructions: [machineInstruction(NMOS_6510, "nop", "implied", null)],
          terminator: {
            kind: "jump" as const,
            opcode: "jmp" as const,
            target: "never",
            cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
          },
        },
      ],
    },
    functions: [],
    data: [],
    requiredStorage: [],
  };
}

it.each([0x0100, 0x01ff, 0x1006, 0x0314, 0x0315, 0x0318, 0x0319, 0xfffa, 0xffff, 0, 1])(
  "should retain a write through a pointer proved to target %i",
  (address) => {
    expect(measureCooperativeCycles(fixture(address))).toEqual({ kind: "unknown" });
  },
);

it("should retain a priced control for a pinned ordinary-RAM pointer", () => {
  const program = fixture(0xc200);
  expect(closedExecutionContext(program)?.codeStable).toBe(true);
  expect(closedExecutionContext(program)?.stackSafe).toBe(true);
  expect(measureCooperativeCycles(program)).toEqual({ kind: "exact", value: 30 });
});

it.each([0x0100, 0x1000, 0xc200])(
  "should retain the page bound when only pointer high byte %i is known",
  (address) => {
    const original = fixture(address);
    const program = {
      ...original,
      startup: {
        ...original.startup,
        blocks: original.startup.blocks.map((block) => {
          if (block.origin === undefined) throw new Error("Missing physical fixture origin");
          return {
            ...block,
            origin: block.label === "done" ? block.origin - 4 : block.origin,
            instructions:
              block.label === "entry" ? block.instructions.slice(2) : block.instructions,
          };
        }),
      },
    };
    expect(measureCooperativeCycles(program)).toEqual(
      address === 0xc200 ? { kind: "exact", value: 25 } : { kind: "unknown" },
    );
  },
);

it("should include every Y offset when an actual pointer has no known index", () => {
  const original = fixture(0x00ff);
  const program = {
    ...original,
    startup: {
      ...original.startup,
      blocks: original.startup.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.filter((i) => i.opcode !== "ldy"),
      })),
    },
  };
  expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
});

it("should not let an unbounded occurrence hide a pinned occurrence of the same store object", () => {
  const rawSource = effectFixture(
    "module Game; function main():void { poke(peekw($C110),1); }",
    "none",
    false,
  ).checked.program;
  const operation = rawSource.semantic.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.operations))
    .find((op) => op.kind === "memory-write");
  const original = fixture(0x1006);
  const instruction = original.startup.blocks
    .flatMap((block) => block.instructions)
    .find((i) => i.mode === "indirect-indexed-y");
  if (!operation || !instruction) throw new Error("Missing actual raw and pinned write");
  const shared = { ...instruction, source: operation.span };
  const program = {
    ...original,
    cycleSource: rawSource,
    startup: {
      ...original.startup,
      blocks: original.startup.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((i) => (i === instruction ? shared : i)),
      })),
    },
    functions: [
      {
        id: "shared-store",
        blocks: [
          {
            label: "shared-store-entry",
            origin: 0xc800,
            instructions: [shared],
            terminator: { kind: "return" as const, opcode: "rts" as const },
          },
        ],
      },
    ],
  };
  expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
});
