import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { BindingId } from "../frontend/semantic-types.js";
import { deriveFixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { deriveDebugRecords } from "./evidence-records.js";
import { validateSizeObservers } from "./size-observers.js";

/** One loop becomes a fill; the other stores its counter, so it stays a loop. */
const SOURCE = `module Game;
  let data: byte[300];
  let other: byte[300];
  function main(): void {
    for (let i: word = 0; i < 300; i += 1) { data[i] = 7; }
    for (let k: word = 0; k < 300; k += 1) { other[k] = byte(k); }
  }`;

type Built = ReturnType<typeof effectFixture>;

/** The final debug availability of each location of one local. */
function availability(built: Built, shared: Built["candidate"]["shared"], counter: BindingId) {
  const debug = deriveDebugRecords({
    snapshot: built.checked.snapshot,
    program: built.checked.program,
    inventory: shared.certificate.inventory,
    certificate: shared.certificate.certificate,
    layout: shared.layout,
  });
  const index = debug.symbols.findIndex(
    ({ name: symbol }) => symbol === bindingIdentityKey(counter),
  );
  expect(debug.symbols[index]).toMatchObject({ kind: "local", type: "word", byteWidth: 2 });
  return debug.locations
    .filter(({ symbolIndex }) => symbolIndex === index)
    .map(({ availability }) => availability);
}

it("does not call the home of a counter a fill replaced available", () => {
  const built = effectFixture(SOURCE, "size", false, "original", undefined, false, {
    constantFills: true,
  });
  expect(validateSizeObservers(built).kind).toBe("complete");
  const main = built.candidate.shared.layout.program.functions.find(
    ({ sourceName }) => sourceName === "Game.main",
  );
  expect(main?.constantFills).toHaveLength(1);
  const i = main!.constantFills![0]!.loop.counter;
  const k = deriveFixedLoopFacts(built.checked.program, undefined, "cycle-accounting")
    .map(({ counter }) => counter)
    .find((counter) => bindingIdentityKey(counter) !== bindingIdentityKey(i));
  if (k === undefined) throw new Error("Expected the second loop");

  // The reference keeps the loop and its counter home.
  expect(availability(built, built.reference.shared, i)).toEqual([
    expect.objectContaining({ kind: "available" }),
  ]);
  // The fill never writes the counter, so its home holds nothing.
  expect(availability(built, built.candidate.shared, i)).toEqual([
    { kind: "unavailable", reason: "notMaterialized" },
  ]);
  // A counter whose loop stays a loop keeps exactly its ordinary record.
  const kept = (shared: Built["candidate"]["shared"]) =>
    availability(built, shared, k).map((value) =>
      typeof value === "object" && value !== null && "kind" in value ? value.kind : value,
    );
  expect(kept(built.candidate.shared)).toEqual(kept(built.reference.shared));
  expect(kept(built.candidate.shared)).not.toContain("unavailable");
});
