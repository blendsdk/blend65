import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineFunction, MachineProgram } from "./machine-types.js";
import { storeRegion, transformCachedStoreRegions } from "./result-store-proofs.js";
import { resultRegionUpdates } from "../services/entry-result-regions.js";

/** Real source, range producer, binder and placement for two writes sharing one capture. */
function fixture() {
  const program = effectFixture(
    `module Game;
function main(): void {
  let i: word = 0;
  while (i < 1000) { poke($D800 + i, 1); poke($C000 + i, 2); i += 1; }
  while (true) {}
}`,
    "none",
    false,
  ).reference.shared.layout.program;
  const fn = program.functions.find((fn) =>
    fn.blocks.some((block) =>
      block.instructions.some((step) => step.storeLabel?.access?.kind === "raw"),
    ),
  )!;
  const stores = (body: MachineFunction) =>
    body.blocks.flatMap((block) =>
      block.instructions.filter((step) => step.storeLabel?.access?.kind === "raw"),
    );
  return { program, fn, stores };
}

describe("placement-owned cached-store capture replay", () => {
  it("should transform a shared capture once without replacing the input's recipe", () => {
    const { program, fn, stores } = fixture();
    const input = stores(fn)[0]!;
    const original = storeRegion(input.storeLabel!.formation, program.cycleStorage!.homes);
    let calls = 0;
    const result = transformCachedStoreRegions(fn, fn, (capture) => {
      calls += 1;
      return capture;
    });
    expect(calls).toBe(1);
    expect(storeRegion(input.storeLabel!.formation, program.cycleStorage!.homes)).toBe(original);
    for (const step of stores(result)) {
      expect(step.storeLabel!.formation).not.toBe(input.storeLabel!.formation);
      const region = storeRegion(step.storeLabel!.formation, program.cycleStorage!.homes);
      expect(region).toBeDefined();
      expect(resultRegionUpdates(region!, program, () => true)).not.toBeNull();
    }
  });

  it.each(["destination", "guard"] as const)(
    "should not replace the expected capture with a changed actual %s",
    (change) => {
      const { program, fn, stores } = fixture();
      const writer = stores(fn)[0]!;
      const after: MachineFunction = {
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          ...(change === "guard" && block.terminator.kind === "branch"
            ? {
                terminator: {
                  ...block.terminator,
                  target: block.terminator.fallthrough,
                  fallthrough: block.terminator.target,
                },
              }
            : {}),
          instructions: block.instructions.map((step) =>
            change === "destination" && step === writer
              ? { ...step, operand: { kind: "absolute" as const, value: 6 } }
              : step,
          ),
        })),
      };
      const result = transformCachedStoreRegions(fn, after, (capture) => capture);
      const changed: MachineProgram = {
        ...program,
        functions: program.functions.map((body) => (body === fn ? result : body)),
      };
      const region = storeRegion(
        stores(result)[0]!.storeLabel!.formation,
        program.cycleStorage!.homes,
      );
      expect(region).toBeDefined();
      expect(resultRegionUpdates(region!, changed, () => true)).toBeNull();
    },
  );

  it("should not refresh a copied label occurrence", () => {
    const { fn, stores } = fixture();
    const after: MachineFunction = {
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((step) =>
          step.storeLabel ? { ...step, storeLabel: { ...step.storeLabel } } : step,
        ),
      })),
    };
    const result = transformCachedStoreRegions(fn, after, () => {
      throw new Error("A copied label cannot select a capture to transform");
    });
    expect(stores(result)[0]!.storeLabel).toBe(stores(after)[0]!.storeLabel);
  });
});
