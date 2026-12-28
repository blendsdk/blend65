import { describe, expect, it } from "vitest";
import { semanticSource } from "../../test-support/semantic-source-fixture.js";
import { selectFieldByte } from "./lower-aggregate.js";
import type { FunctionLoweringState } from "./lower-state.js";

describe("the index of a loop address in a register", () => {
  const { program, profile } = semanticSource("module Game; function main(): void {}");
  /** The selection reads nothing but the processor from its context. */
  const state = { input: { profile } } as unknown as FunctionLoweringState;
  const select = (registers: "a" | "x" | "y" | "ax" | "ay") =>
    selectFieldByte(
      { displacement: 0, index: { kind: "register", registers, bytes: 1 } },
      0,
      state,
      program.main.span,
    );

  it("should go straight from the accumulator to Y", () => {
    expect(select("a").opcode).toBe("tay");
  });

  it.each(["x", "y", "ax", "ay"] as const)("should be refused in %s", (registers) => {
    expect(() => select(registers)).toThrow("not in the accumulator");
  });
});
