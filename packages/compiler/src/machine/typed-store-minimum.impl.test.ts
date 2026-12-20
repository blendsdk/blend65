import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { literalResolver, valueDefinitions } from "../semantic/aggregate-place-proof.js";
import { storedOrdinalMinimumResolver } from "./typed-store-range.js";

describe("typed-store minimum arithmetic", () => {
  it.each([
    [8, "byte", 250, "peek($C100)"],
    [16, "word", 65530, "peekw($C100)"],
  ] as const)(
    "should keep zero when a proved %i-bit index sum may wrap",
    (width, type, offset, input) => {
      const { checked } = effectFixture(
        `module Game;
place(at: $4000) let pixels: byte[64];
let lane: ${type} = 0;
function main(): void {
  lane = ${input} & 7;
  let index: ${type} = lane + ${offset};
  pixels[index & 7] = 9;
}`,
        "none",
        false,
      );
      const body = checked.program.semantic.functions.find(
        (fn) => fn.id === checked.program.semantic.main,
      );
      expect(body).toBeDefined();
      const definitions = valueDefinitions(body!.blocks);
      const literal = literalResolver(definitions);
      const sum = [...definitions.values()].find(
        (op) => op.kind === "binary" && op.operator === "+" && literal(op.right) === BigInt(offset),
      );
      if (sum?.kind !== "binary") throw new Error("Missing actual index addition");
      expect(sum.integer).toMatchObject({ width, signed: false });
      const limit = (1n << BigInt(width)) - 1n;
      // The captured lane is in 0..7. The sum can wrap, so its independent
      // maximum proof is the complete evaluation width, not 7 + offset.
      const minimum = storedOrdinalMinimumResolver(
        definitions,
        literal,
        (value) => (value === sum.result ? limit : (literal(value) ?? 7n)),
        [],
      );
      expect(minimum(sum.result) ?? 0n).toBe(0n);
    },
  );
});
