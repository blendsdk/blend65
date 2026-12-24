import { describe, expect, it } from "vitest";
import { tryC64FunctionOrder } from "./c64-function-order.js";
import {
  orderFixture,
  orderHot,
  orderPlace,
  orderProfile,
  orderQuiet,
} from "./function-order-test-support.js";

describe("whole-function insertion rounds", () => {
  it("uses its second round to improve an independent movable run", () => {
    const original = orderFixture();
    const before = {
      ...original,
      program: {
        ...original.program,
        functions: [
          ...original.program.functions,
          orderPlace(orderQuiet("front2", 32), 0x30d0),
          orderPlace(orderHot("hot2"), 0x30f0),
          orderPlace(orderQuiet("quiet2", 7), 0x310b),
        ],
      },
      loadRange: { ...original.loadRange, end: 0x3111 },
      intervals: [
        ...original.intervals,
        {
          id: "program.code.2",
          kind: "code" as const,
          start: 0x30d0,
          end: 0x3111,
          bytes: new Array<number>(66).fill(0),
        },
      ],
    };
    const result = tryC64FunctionOrder(before, orderProfile());
    expect(result).toBeDefined();
    expect(new Set(result!.proof.fasterBranches.map(({ functionId }) => functionId))).toEqual(
      new Set(["hot", "hot2"]),
    );
    expect(result!.layout.intervals).toBe(before.intervals);
  });

  it("includes a faster branch in fixed startup in its evidence owner set", () => {
    const original = orderFixture();
    const startup = orderPlace(
      {
        id: "startup",
        blocks: [
          {
            label: "startup.entry",
            instructions: [],
            terminator: {
              kind: "branch",
              opcode: "bne",
              uses: { registers: [], flags: ["z"] },
              target: "target.entry",
              fallthrough: "startup.exit",
              cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
            },
          },
          {
            label: "startup.exit",
            instructions: [],
            terminator: {
              kind: "return",
              opcode: "rts",
              cost: { bytes: 1, minCycles: 6, maxCycles: 6 },
            },
          },
        ],
      },
      0x2120,
    );
    const before = {
      ...original,
      program: {
        ...original.program,
        startup,
        functions: [
          original.program.functions[0]!,
          orderPlace(orderQuiet("front", 80), 0x20a0),
          orderPlace(orderQuiet("target", 3), 0x20f0),
          orderPlace(orderQuiet("back", 32), 0x20f3),
        ],
      },
    };
    const result = tryC64FunctionOrder(before, orderProfile());
    expect(result).toBeDefined();
    expect(result!.proof.fasterBranches[0]!.functionId).toBe("startup");
    expect(result!.proof.beforeOrder).toContain("startup");
    expect(result!.proof.afterOrder).toContain("startup");
  });
});
