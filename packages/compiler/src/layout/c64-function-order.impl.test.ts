import { describe, expect, it } from "vitest";
import { proveC64FunctionOrder, tryC64FunctionOrder } from "./c64-function-order.js";
import {
  orderFixture,
  orderHot,
  orderInstruction,
  orderPermutation,
  orderPlace,
  orderProfile,
  orderQuiet,
} from "./function-order-test-support.js";

describe("function placement proof", () => {
  it("finds a strictly cheaper page placement without changing any code interval", () => {
    const before = orderFixture();
    const result = tryC64FunctionOrder(before, orderProfile());
    expect(result).toBeDefined();
    expect(result!.layout.intervals).toBe(before.intervals);
    expect(result!.proof.fasterBranches.length).toBeGreaterThan(0);
    expect(
      result!.proof.fasterBranches.every(
        (edge) => edge.beforeCycles === 4 && edge.afterCycles === 3,
      ),
    ).toBe(true);
    expect(result!.layout.program.startup).toBe(before.program.startup);
  });

  it("always chooses the same order for the same source facts", () => {
    const before = orderFixture();
    const first = tryC64FunctionOrder(before, orderProfile());
    const second = tryC64FunctionOrder(before, orderProfile());
    expect(first?.proof).toEqual(second?.proof);
    expect(first?.layout.program.functions.map((fn) => fn.origin)).toEqual(
      second?.layout.program.functions.map((fn) => fn.origin),
    );
  });

  it("keeps the original order when there is no crossing", () => {
    const before = orderFixture(undefined, 0x2020);
    expect(tryC64FunctionOrder(before, orderProfile())).toBeUndefined();
  });

  it("rejects a changed instruction even when a branch becomes cheaper", () => {
    const before = orderFixture();
    const moved = orderPermutation(before, ["hot", "front", "quiet"]);
    const front = moved.program.functions.find((fn) => fn.id === "front")!;
    const altered = {
      ...moved,
      program: {
        ...moved.program,
        functions: moved.program.functions.map((fn) =>
          fn === front
            ? {
                ...fn,
                blocks: fn.blocks.map((block) => ({
                  ...block,
                  instructions: [orderInstruction("lda", 17), ...block.instructions.slice(1)],
                })),
              }
            : fn,
        ),
      },
    };
    expect(proveC64FunctionOrder(before, altered, orderProfile())).toBeUndefined();
  });

  it("requires a strict branch improvement, not merely a different order", () => {
    const before = orderFixture(undefined, 0x2020);
    const moved = orderPermutation(before, ["hot", "front", "quiet"]);
    expect(proveC64FunctionOrder(before, moved, orderProfile())).toBeUndefined();
  });

  it.each(["interrupt", "startup"])("checks branches in unmoved %s code too", (owner) => {
    const original = orderFixture(undefined, 0x21f0);
    const rearranged = {
      ...original,
      program: {
        ...original.program,
        functions: original.program.functions.map((fn) =>
          fn.id === "front"
            ? orderPlace(orderQuiet("front", 32), 0x220b)
            : fn.id === "hot"
              ? orderPlace(orderHot(), 0x21f0)
              : fn,
        ),
      },
    };
    // The independently pinned handler branches into code whose address changes.
    const handler = orderPlace(
      {
        id: "irq",
        placement: { at: 0x21e9, align: 1, noCross: null, region: null },
        blocks: [
          {
            label: "irq.entry",
            instructions: [orderInstruction("lda", 0), orderInstruction("cmp", 0)],
            terminator: {
              kind: "branch",
              opcode: "bne",
              uses: { registers: [], flags: ["z"] },
              target: "hot.body",
              fallthrough: "irq.exit",
              cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
            },
          },
          {
            label: "irq.exit",
            instructions: [],
            terminator: {
              kind: "return",
              opcode: "rts",
              cost: { bytes: 1, minCycles: 6, maxCycles: 6 },
            },
          },
        ],
      },
      0x21e9,
    );
    expect(
      proveC64FunctionOrder(
        rearranged,
        orderPermutation(rearranged, ["front", "hot", "quiet"]),
        orderProfile(),
      ),
    ).toBeDefined();
    const before = {
      ...rearranged,
      intervals: rearranged.intervals.map((interval) =>
        interval.id === "program.code.1"
          ? {
              ...interval,
              start: 0x21e9,
              bytes: new Array<number>(interval.end - 0x21e9 + 1).fill(0),
            }
          : interval,
      ),
      program: {
        ...rearranged.program,
        startup: owner === "startup" ? handler : rearranged.program.startup,
        functions:
          owner === "interrupt"
            ? [...rearranged.program.functions, handler]
            : rearranged.program.functions,
      },
    };
    const after = orderPermutation(before, ["front", "hot", "quiet"]);
    expect(proveC64FunctionOrder(before, after, orderProfile())).toBeUndefined();
  });
});
