import { beforeAll, expect, it } from "vitest";
import { roomSource } from "../../test-support/actor-publication-fixture.js";
import { spriteSuffixCostFixture } from "../../test-support/sprite-suffix-cost-fixture.js";
import type { MachineInstruction } from "../machine/machine-types.js";
import { sameFullEntry } from "./size-observer-c64-effects.js";

type Entrant = ReturnType<ReturnType<typeof spriteSuffixCostFixture>["frameCandidate"]>;
type Layout = Entrant["shared"]["layout"];

let incumbent: Entrant;
let successor: Entrant;
beforeAll(() => {
  const fixture = spriteSuffixCostFixture(roomSource);
  incumbent = fixture.frameCandidate(
    ":zero-page-residents:private-byte-arguments:guarded-support:sprite-between-bodies",
  );
  successor = fixture.frameCandidate(
    ":resident-initializers:private-byte-arguments:guarded-support:sprite-between-bodies",
  );
}, 120_000);

/** Run the entry observer against a single changed final layout. */
const admits = (layout: Layout) =>
  sameFullEntry(incumbent.shared.layout, layout, incumbent.pipeline.profile);

/** Change the final entry while leaving its terminator and other blocks intact. */
function withEntry(layout: Layout, instructions: readonly MachineInstruction[]): Layout {
  const { program } = layout;
  const [entry, ...rest] = program.startup.blocks;
  return {
    ...layout,
    program: {
      ...program,
      startup: {
        ...program.startup,
        blocks: [{ ...entry!, instructions }, ...rest],
      },
    },
  };
}

/** Change the declared tail and the actual emitted tail together. */
function withTail(
  edit: (tail: readonly MachineInstruction[]) => readonly MachineInstruction[],
): Layout {
  const { layout } = successor.shared;
  const startup = layout.program.c64Startup!;
  const entry = layout.program.startup.blocks[0]!.instructions;
  const original = startup.initializers!.flatMap((row) =>
    row.kind === "inline" ? row.instructions : [],
  );
  const instructions = edit(original);
  const actual = withEntry(layout, [...entry.slice(0, -original.length), ...instructions]);
  return {
    ...actual,
    program: {
      ...actual.program,
      c64Startup: { ...startup, initializers: [{ kind: "inline", instructions }] },
    },
  };
}

it("closes four narrower initializer stores after the original capture sequence", () => {
  expect(admits(successor.shared.layout)).toBe(true);
});

it("refuses a change to the actual capture prefix", () => {
  const { layout } = successor.shared;
  const [, ...rest] = layout.program.startup.blocks[0]!.instructions;
  expect(admits(withEntry(layout, rest))).toBe(false);
});

it("refuses a narrower store not placed at the certified address", () => {
  const { layout } = successor.shared;
  expect(
    admits({
      ...layout,
      intervals: layout.intervals.map((interval) =>
        interval.start === 6 ? { ...interval, start: 0x106, end: 0x106 } : interval,
      ),
    }),
  ).toBe(false);
});

it("refuses a different constant in both the declared and emitted initializer", () => {
  const changed = withTail((tail) =>
    tail.map((instruction) =>
      instruction.operand?.kind === "immediate" && instruction.operand.value === 18
        ? { ...instruction, operand: { kind: "immediate", value: 19 } }
        : instruction,
    ),
  );
  expect(admits(changed)).toBe(false);
});

it("refuses relocating a narrow store to another initializer slot", () => {
  const changed = withTail(([first, second, third, ...rest]) => [third!, second!, first!, ...rest]);
  expect(admits(changed)).toBe(false);
});

it("refuses an unapproved indexed addressing mode", () => {
  const changed = withTail((tail) =>
    tail.map((instruction) =>
      instruction.mode === "zero-page" ? { ...instruction, mode: "zero-page-x" } : instruction,
    ),
  );
  expect(admits(changed)).toBe(false);
});
