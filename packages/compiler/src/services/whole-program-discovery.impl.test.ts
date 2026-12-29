import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildSource,
  record,
  records,
  wholeProgramDecision,
} from "./boing-ball-output-test-support.js";
import * as knownY from "./size-known-y.js";
import * as ruleWinners from "./size-rule-winners.js";
import * as knownValues from "./known-values-candidate.js";
import * as registerValues from "./register-values-candidate.js";

// Values in registers are only added to the build that the search has chosen.
beforeEach(() => {
  vi.spyOn(registerValues, "registerValuesBuild").mockReturnValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

const MODES = ["balanced", "speed", "size"] as const;
const PROFILE = "c64-pal-prg-kernal-6581";

/**
 * A byte function whose placed three-byte jump can become a direct `LDA #2; RTS`,
 * which the PAL/6581 build offers as a separate equal-size, faster image.
 */
const PREDICATE =
  "module Game;let data:byte[8]=[;0];let seed:byte=1;let other:byte=3;let answer:byte=0;function work():byte{for(let i:word=0;i<8;i+=1){data[i]=byte(i);}if(other==0&&seed>=5){return 0;}if(seed==0){if(other>=5){return 0;}}else if(other!=0){return 2;}if(seed>=5){return 0;}return 2;}function main():void{answer=work();}";

/**
 * A loop whose looped and unrolled startup spellings close to the same program
 * and cost, with the timing unknown, so only one of them may stay an entrant.
 */
const INDEXED = `module Game;
let seed: byte = 3;
let rows: byte[8];
let out: byte[16];
function row(table: const byte[8], column: word): byte { return table[column & 7]; }
function main(): void {
  for (let i: word = 0; i < 16; i += 1) { out[i] = row(rows, word(seed) + i); }
}
`;

/** Feasible decision rows with their vectors. */
function feasibleRows(decision: Record<string, unknown>) {
  return records(decision.candidates).flatMap(({ id, feasibility }) => {
    const row = record(feasibility);
    return row.kind === "feasible" ? [{ id: String(id), vector: row.vector }] : [];
  });
}

describe("every optimized mode discovers the same entrants", () => {
  it.each(MODES)(
    "should rank and publish the faster predicate-return image in %s",
    async (mode) => {
      const { costs } = await buildSource(PREDICATE, PROFILE, mode);
      const decision = wholeProgramDecision(costs, mode);
      const rows = feasibleRows(decision);
      const selected = String(decision.selectedCandidateId);
      expect(selected).toMatch(/:predicate-return$/u);
      // The image is the build it was derived from with one jump replaced, so it
      // keeps every byte and resource and is published with its own vector.
      const image = rows.find(({ id }) => id === selected);
      const base = rows.find(({ id }) => `${id}:predicate-return` === selected);
      expect(base).toBeDefined();
      expect(record(image?.vector).programBytes).toBe(record(base?.vector).programBytes);
      // An image is offered only when it is strictly better, so it is never an
      // unchanged copy of its base.
      expect(image?.vector).not.toEqual(base?.vector);
      expect(image?.vector).toEqual(costs.totals);
      expect(decision.incomparableComponents).toEqual([]);
    },
    120_000,
  );

  it.each(MODES)(
    "should drop a byte-identical looped startup before any rule winner is taken in %s",
    async (mode) => {
      const winners = vi.spyOn(ruleWinners, "ruleWinnerIds");
      const { costs } = await buildSource(INDEXED, PROFILE, mode);
      const ids = feasibleRows(wholeProgramDecision(costs, mode)).map(({ id }) => id);
      expect(ids.some((id) => id.endsWith(":compact-unrolled"))).toBe(true);
      expect(ids.filter((id) => /:compact-looped(?::|$)/u.test(id))).toEqual([]);
      // Rule winners, and every rebuild or image seeded from them, come from the
      // distinct frontier, so each winner is still a published entrant.
      expect(winners).toHaveBeenCalledTimes(1);
      const seeds = winners.mock.results[0];
      expect(seeds?.type).toBe("return");
      for (const seed of seeds?.type === "return" ? seeds.value : []) expect(ids).toContain(seed);
    },
    120_000,
  );

  it.each(MODES)(
    "should not enter a known-Y rebuild that changed nothing in %s",
    async (mode) => {
      // Keep the unchanged known-Y rebuild's original size winner visible.
      if (mode === "size") vi.spyOn(knownValues, "knownValuesEntrant").mockReturnValue(undefined);
      const rebuild = vi.spyOn(knownY, "tryKnownYCandidate");
      const { costs } = await buildSource(INDEXED, PROFILE, mode);
      const decision = wholeProgramDecision(costs, mode);
      const ids = feasibleRows(decision).map(({ id }) => id);
      // The loop's Y index has no second use, so every rebuild closes to its seed.
      expect(rebuild.mock.results.length).toBeGreaterThan(0);
      for (const result of rebuild.mock.results) {
        expect(result).toMatchObject({ type: "return", value: { kind: "complete" } });
        const value = result.type === "return" ? result.value : null;
        const id = value?.kind === "complete" ? value.value.plan.id : "";
        expect(id).toMatch(/:known-y$/u);
        expect(ids).not.toContain(id);
      }
      // With the copy gone, `size` settles on the smaller unrolled build again.
      if (mode === "size")
        expect(String(decision.selectedCandidateId)).toMatch(/:closed:original:compact-unrolled$/u);
    },
    120_000,
  );
});
