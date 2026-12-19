import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { sizeCostVector } from "./evidence.js";
import { deriveEntryPathCycles, deriveProgramPathCycles } from "./entry-path-cycles.js";

const SOURCE = `module Game;
struct Record { x: byte; y: byte; z: byte; }
place(at: $4000) let first: Record;
place(at: $4100) let second: Record;
function make(seed: byte): Record { return { x: seed, y: seed + 1, z: seed + 2 }; }
function main(): void {
  asm_sei();
  let maker: fn(byte): Record = &make;
  first = maker(20);
  second = maker(30);
}`;

it.each(["replace", "clear"] as const)(
  "should revalidate a warm entry query after finite-target evidence is %s",
  (damage) => {
    const { layout, certificate } = effectFixture(SOURCE, "none", false).reference.shared;
    const program = layout.program;
    const targets = program.cycleSource?.indirectTargets;
    if (!(targets instanceof Map) || targets.size === 0)
      throw new Error("Missing actual finite-target evidence");
    const entries = [...targets];
    const before = deriveEntryPathCycles(program);
    expect(before.kind).toMatch(/^(exact|range)$/u);
    deriveProgramPathCycles(program);
    sizeCostVector(layout, certificate.certificate);
    try {
      if (damage === "clear") targets.clear();
      else targets.set(entries[0]![0], [...entries[0]![1]]);
      expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
    } finally {
      targets.clear();
      for (const [call, values] of entries) targets.set(call, values);
    }
    expect(deriveEntryPathCycles(program)).toEqual(before);
  },
);

it.each(
  (["paths", "size-vector"] as const).flatMap((consumer) =>
    (["replace", "clear"] as const).map((damage) => ({ consumer, damage })),
  ),
)(
  "should revalidate warm $consumer costs after finite-target evidence is $damage",
  ({ consumer, damage }) => {
    const { layout, certificate } = effectFixture(SOURCE, "none", false).reference.shared;
    const program = layout.program;
    const targets = program.cycleSource?.indirectTargets;
    if (!(targets instanceof Map) || targets.size === 0)
      throw new Error("Missing actual finite-target evidence");
    const entries = [...targets];
    const read = () =>
      consumer === "paths"
        ? deriveProgramPathCycles(program)
        : sizeCostVector(layout, certificate.certificate).pathCycles;
    deriveEntryPathCycles(program);
    deriveProgramPathCycles(program);
    const before = sizeCostVector(layout, certificate.certificate).pathCycles;
    expect(before).toHaveLength(1);
    expect(before.every(({ cycles }) => cycles.kind !== "unknown")).toBe(true);
    try {
      if (damage === "clear") targets.clear();
      else targets.set(entries[0]![0], [...entries[0]![1]]);
      const after = read();
      expect(after.map(({ pathId }) => pathId).sort()).toEqual(
        before.map(({ pathId }) => pathId).sort(),
      );
      expect(after.every(({ cycles }) => cycles.kind === "unknown")).toBe(true);
    } finally {
      targets.clear();
      for (const [call, values] of entries) targets.set(call, values);
    }
    expect(read()).toEqual(before);
  },
);
