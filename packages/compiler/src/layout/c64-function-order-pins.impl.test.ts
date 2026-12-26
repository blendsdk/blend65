import { describe, expect, it } from "vitest";
import { machineInstruction } from "../machine/lower-control.js";
import { c64FunctionOrderPins, tryC64FunctionOrder } from "./c64-function-order.js";
import {
  orderFixture,
  orderInstruction,
  orderPlace,
  orderProfile,
  orderQuiet,
} from "./function-order-test-support.js";

describe("pinned function placement", () => {
  it("pins startup and main independently", () => {
    const layout = orderFixture();
    const pins = c64FunctionOrderPins({
      ...layout,
      program: {
        ...layout.program,
        startup: {
          ...layout.program.startup,
          blocks: layout.program.startup.blocks.map((block) => ({
            ...block,
            instructions: [orderInstruction("tax")],
          })),
        },
      },
    });
    expect(pins.has("startup")).toBe(true);
    expect(pins.has("main")).toBe(true);
  });

  it.each([
    ["fixed address", { at: 0x20f0, align: 1, noCross: null, region: null }],
    ["alignment", { at: null, align: 16, noCross: null, region: null }],
    ["window", { at: null, align: 1, noCross: 256, region: null }],
    ["region", { at: null, align: 1, noCross: null, region: "ram" }],
  ] as const)("pins a source %s constraint", (_name, placement) => {
    const before = orderFixture((fn) => ({ ...fn, placement }));
    expect(c64FunctionOrderPins(before).has("hot")).toBe(true);
    expect(tryC64FunctionOrder(before, orderProfile())).toBeUndefined();
  });

  it("pins NMI publication", () => {
    const before = orderFixture((fn) => ({ ...fn, nmiPublicationEntry: true }), 0x2027, true);
    expect(before.program.functions.find((fn) => fn.id === "hot")!.origin! & 255).toBe(0x47);
    expect(c64FunctionOrderPins(before).has("hot")).toBe(true);
    expect(tryC64FunctionOrder(before, orderProfile())).toBeUndefined();
  });

  it("pins an interrupt handler identified only by its execution domain", () => {
    const before = orderFixture((fn) => ({
      ...fn,
      executionContext: { domain: "irq", irq: 0, nmi: 0 },
    }));
    expect(c64FunctionOrderPins(before).has("hot")).toBe(true);
    expect(tryC64FunctionOrder(before, orderProfile())).toBeUndefined();
  });

  it("pins a source function whose execution context is missing", () => {
    const before = orderFixture((fn) => ({
      ...fn,
      sourceFunction: {
        sourceId: "src/game.blend",
        span: { sourceId: "src/game.blend", start: 0, end: 1 },
      },
    }));
    expect(c64FunctionOrderPins(before).has("hot")).toBe(true);
    expect(tryC64FunctionOrder(before, orderProfile())).toBeUndefined();
  });

  it("pins explicit timing instructions", () => {
    const before = orderFixture((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block, index) =>
        index === 1
          ? {
              ...block,
              instructions: [
                orderInstruction("nop"),
                orderInstruction("nop"),
                ...block.instructions.slice(1),
              ],
            }
          : block,
      ),
    }));
    expect(c64FunctionOrderPins(before).has("hot")).toBe(true);
    expect(tryC64FunctionOrder(before, orderProfile())).toBeUndefined();
  });

  it.each(["jump", "fallthrough"] as const)("pins both ends of a %s continuation", (kind) => {
    const before = orderFixture((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block, index) =>
        index !== 2
          ? block
          : {
              ...block,
              terminator:
                kind === "fallthrough"
                  ? { kind, target: "quiet" }
                  : {
                      kind,
                      opcode: "jmp",
                      target: "quiet",
                      continuation: true,
                      cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
                    },
            },
      ),
    }));
    expect(c64FunctionOrderPins(before).has("hot")).toBe(true);
    expect(c64FunctionOrderPins(before).has("quiet")).toBe(true);
  });

  it("pins the code bordering a reserved data slot", () => {
    const before = orderFixture(undefined, 0x20e0);
    const hot = before.program.functions.find((fn) => fn.id === "hot")!;
    const withSlot = {
      ...before,
      loadRange: { ...before.loadRange, end: before.loadRange.end + 64 },
      program: {
        ...before.program,
        functions: before.program.functions.map((fn) =>
          fn.origin! >= hot.origin! ? orderPlace(fn, fn.origin! + 64) : fn,
        ),
      },
      intervals: [
        before.intervals[0]!,
        { ...before.intervals[1]!, end: hot.origin! - 1, bytes: new Array<number>(32).fill(0) },
        {
          id: "sprite.slot",
          kind: "asset" as const,
          start: hot.origin!,
          end: hot.origin! + 63,
          bytes: new Array<number>(64).fill(0),
          requiredAlignment: 64,
        },
        {
          ...before.intervals[1]!,
          id: "program.code.2",
          start: hot.origin! + 64,
          end: before.intervals[1]!.end + 64,
          bytes: new Array<number>(34).fill(0),
        },
      ],
    };
    expect(c64FunctionOrderPins(withSlot).has("front")).toBe(true);
    expect(c64FunctionOrderPins(withSlot).has("hot")).toBe(true);
    // Whoever is still placing this very slot may offer its neighbours another order.
    expect(c64FunctionOrderPins(withSlot, "sprite.slot").has("hot")).toBe(false);
    expect(c64FunctionOrderPins(withSlot, "another.slot").has("hot")).toBe(true);
    expect(c64FunctionOrderPins(withSlot, "sprite.slot").has("main")).toBe(true);
  });

  it("pins a code table read through an address-dependent indexed operand", () => {
    const before = orderFixture();
    const reader = orderPlace(
      {
        ...orderQuiet("reader", 3),
        placement: { at: 0x1f00, align: 1, noCross: null, region: null },
        blocks: [
          {
            label: "reader.entry",
            instructions: [
              machineInstruction(
                orderProfile().cpu,
                "lda",
                "absolute-x",
                { kind: "label", label: "hot.body" },
                [],
              ),
            ],
            terminator: {
              kind: "return",
              opcode: "rts",
              cost: { bytes: 1, minCycles: 6, maxCycles: 6 },
            },
          },
        ],
      },
      0x1f00,
    );
    const observed = {
      ...before,
      intervals: [
        ...before.intervals,
        {
          id: "reader.code",
          kind: "code" as const,
          start: 0x1f00,
          end: 0x1f03,
          bytes: new Array<number>(4).fill(0),
        },
      ].sort((a, b) => a.start - b.start),
      program: { ...before.program, functions: [...before.program.functions, reader] },
    };
    expect(c64FunctionOrderPins(observed).has("hot")).toBe(true);
    expect(tryC64FunctionOrder(observed, orderProfile())).toBeUndefined();
  });
});
