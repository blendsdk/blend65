import { expect, it } from "vitest";
import type { MachineFunction } from "./machine-types.js";
import type { SemanticBlock } from "../semantic/operations.js";
import { bindFixedLoopContext } from "./lower-call.js";

it("should rename costing-only block labels for a specialized context", () => {
  const source: SemanticBlock = {
    id: "source",
    operations: [],
    terminator: { kind: "return", value: null },
  };
  const fn: MachineFunction = {
    id: "routine.context",
    cycleBlocks: [[source, ["block"]]],
    blocks: [
      {
        label: "block.context",
        instructions: [],
        terminator: {
          kind: "return",
          opcode: "rts",
          cost: { bytes: 1, minCycles: 6, maxCycles: 6 },
        },
      },
    ],
  };
  expect(bindFixedLoopContext(fn, "routine").cycleBlocks).toEqual([[source, ["block.context"]]]);
});
