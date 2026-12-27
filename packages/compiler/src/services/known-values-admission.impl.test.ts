import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { knownValuesEntrant } from "./known-values-candidate.js";

describe("constant-store admission after final placement", () => {
  it("should rejoin a shortened body to its existing external fall-through", () => {
    const input = effectFixture(
      `module Game; function main(): void {
      pokew($C100, 7); pokew($C102, 9); pokew($C104, 13); while (true) {}
    }`,
      "size",
      false,
    );
    const entrant = knownValuesEntrant({
      pipeline: input.reference.checked,
      shared: input.reference.shared,
    });
    expect(entrant).toBeDefined();
    const before = input.reference.shared.layout.program.functions[0]!;
    const after = entrant!.shared.layout.program.functions[0]!;
    expect(
      after.blocks
        .flatMap((block) => block.instructions)
        .filter((instruction) => instruction.opcode === "stx"),
    ).toHaveLength(3);
    expect(after.blocks.at(-1)?.terminator).toEqual(before.blocks.at(-1)?.terminator);
    const dataAddresses = (layout: typeof input.reference.shared.layout) =>
      layout.intervals
        .filter((interval) => !["code", "stub", "fill"].includes(interval.kind))
        .map(({ id, start, end }) => ({ id, start, end }));
    expect(dataAddresses(entrant!.shared.layout)).toEqual(
      dataAddresses(input.reference.shared.layout),
    );
  });
});
