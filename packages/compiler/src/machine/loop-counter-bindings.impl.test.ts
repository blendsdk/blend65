import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { deriveFixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { loopCounterBindings } from "./loop-counter-bindings.js";

/**
 * Each loop below is recognized by a different set of loop queries: the short
 * nested pair by every query but the observers', the long `<=` word loop only
 * by the observers' query, and the byte loop only by cycle accounting. The
 * counter set must hold all of them, so no rewrite hides a counter store some
 * check reads.
 */
const SOURCE = `module Game;
let data: byte[8] = [;0];
function main(): void {
  for (let i: word = 0; i < 8; i += 1) {
    for (let j: word = i + 1; j < 8; j += 1) {
      data[j] = byte(i);
    }
  }
  let q: word = 0;
  while (q <= 300) {
    poke($C000, byte(q));
    q += 1;
  }
  for (let b: byte = 0; b < 10; b += 1) {
    poke($C001, b);
  }
}`;

const fixture = effectFixture(SOURCE, "size", false, "original", undefined, true);
const facts = fixture.loweringInput!.optimizationFacts!;
const program = facts.program;

/** Counter identities one loop query recognizes. */
const counters = (
  loops: readonly { readonly counter: Parameters<typeof bindingIdentityKey>[0] }[],
) => new Set(loops.map(({ counter }) => bindingIdentityKey(counter)));

const plain = counters([...facts.functions.values()].flatMap((entry) => entry.loops));
const observed = counters(deriveFixedLoopFacts(program, undefined, true));
const cycles = counters(deriveFixedLoopFacts(program, undefined, "cycle-accounting"));

describe("the counters of recognized loops", () => {
  const found = loopCounterBindings(facts);

  it("should hold every counter the loop rewrites recognize, the nested one included", () => {
    expect(plain.size).toBe(2);
    for (const key of plain) expect(found.has(key)).toBe(true);
  });

  it("should hold a counter only the observers' loop query recognizes", () => {
    const only = [...observed].filter((key) => !plain.has(key) && !cycles.has(key));
    expect(only).toHaveLength(1);
    expect(found.has(only[0]!)).toBe(true);
  });

  it("should hold a counter only cycle accounting recognizes", () => {
    const only = [...cycles].filter((key) => !plain.has(key) && !observed.has(key));
    expect(only).toHaveLength(1);
    expect(found.has(only[0]!)).toBe(true);
  });

  it("should hold nothing else", () => {
    expect(found).toEqual(new Set([...plain, ...observed, ...cycles]));
  });
});
