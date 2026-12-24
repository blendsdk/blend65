import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { deriveFixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import type { OptimizationFacts } from "./optimization-facts.js";

/** Counter bindings of each checked program, derived once per program. */
const countersByProgram = new WeakMap<OptimizationFacts["program"], ReadonlySet<string>>();

/** One loop recognition `deriveFixedLoopFacts` offers. */
type LoopQuery = NonNullable<Parameters<typeof deriveFixedLoopFacts>[2]>;

/**
 * Every loop recognition, keyed by its name. The key set is derived from the
 * recognitions themselves, so a new one does not compile until it is listed
 * here, and its counters can never be missed.
 */
const LOOP_QUERIES: { readonly [Name in `${LoopQuery}`]: LoopQuery } = {
  false: false,
  true: true,
  "borrowed-fill": "borrowed-fill",
  "cycle-accounting": "cycle-accounting",
};

/**
 * Binding identities of every counter any counted-loop recognition admits.
 *
 * Loop rewrites, the observers that prove them, borrowed fills and cycle
 * accounting each recognize loops with their own breadth: the observers also
 * admit long word loops and `<=` tests, and cycle accounting also admits byte
 * counters. Each of them finds a counter's first value by the store the source
 * wrote, so a rewrite that must leave those stores alone takes the union.
 * @param facts The checked program's optimization facts.
 * @returns Binding identity keys of every recognized loop counter.
 * @example
 * // `for (let j: word = i + 1; j < 8; j += 1)` makes `j` a counter.
 * const counters = loopCounterBindings(facts);
 * counters.has(bindingIdentityKey(j)); // true
 */
export function loopCounterBindings(facts: OptimizationFacts): ReadonlySet<string> {
  const cached = countersByProgram.get(facts.program);
  if (cached !== undefined) return cached;
  // Loop nesting only fills in each loop's depth and never changes which
  // loops are recognized, so the program alone decides the result.
  const counters = new Set(
    Object.values(LOOP_QUERIES)
      .flatMap((query) => deriveFixedLoopFacts(facts.program, undefined, query))
      .map((loop) => bindingIdentityKey(loop.counter)),
  );
  countersByProgram.set(facts.program, counters);
  return counters;
}
