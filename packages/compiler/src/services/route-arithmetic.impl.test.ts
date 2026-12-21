import { expect, it } from "vitest";
import { repeatCycleDifference, worstCycleDifference } from "./entry-cycle-differences.js";
import type { CycleDifference } from "./entry-cycle-differences.js";

/** An invalid proof is not a cheap alternative that another arm may hide. */
const invalid: CycleDifference = { maximum: NaN, leaves: [] };
const valid: CycleDifference = {
  maximum: -2,
  leaves: [
    {
      kind: "exact",
      delta: -2,
      sourceSites: [{ path: "src/game.blend", startByte: 0, endByte: 1 }],
    },
  ],
};

it("should propagate an invalid alternative regardless of its position in a route join", () => {
  expect(worstCycleDifference(invalid, valid)?.maximum).toBeNaN();
  expect(worstCycleDifference(valid, invalid)?.maximum).toBeNaN();
});

it("should not turn an exhausted proof into zero through a zero-count multiplier", () => {
  expect(repeatCycleDifference(invalid, 0, 0)?.maximum).toBeNaN();
});
