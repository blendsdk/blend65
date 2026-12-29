import { isDeepStrictEqual } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import {
  comparedCost,
  publicBuild,
  type PublicBuild,
} from "../../test-support/model-comparison.js";
import { compareOptimizationCosts } from "../machine/optimization-cost.js";

/** Three addresses at once, so preparing them takes less code and more zero page. */
const WORK = `function work(at: word, value: byte): void {
  list[at + 5] = value;
  for (let i: byte = 0; i < 40; i += 1) {
    list[at + i] = value; list[(at & 63) + i] = i; list[(at >> 1) + i] = 7;
  }
}`;

/** The table ends the file, so it is as long as it is whatever the code in front of it takes. */
const program = (own: number) => `module Game;
place(at: $C100) let list: byte[600];
place(at: $2000) const table: byte[4] = [1, 2, 3, 4];
${own === 0 ? "" : `zeropage { mine: byte[${own}]; }`}
${WORK}
function main(): void {
  ${own === 0 ? "" : "mine[peek($C0F2) & 63] = 1; poke($C5F2, mine[3]);"}
  work(peek($C0F0), 3); poke($C5F0, table[peek($C0F2) & 3]); work(peek($C0F1), 9);
}`;

/** Every build with its cost, first the ones that `size` ranks first; the published one is `now`. */
function ranked({ candidates, selected }: PublicBuild) {
  const rows = candidates.flatMap((row) => {
    const cost = comparedCost(row);
    return cost === undefined ? [] : [{ now: row.id.endsWith(`:${selected}`), cost }];
  });
  const chosen = rows.find(({ now }) => now)!.cost;
  return { chosen, others: rows.filter(({ now }) => !now).map(({ cost }) => cost) };
}

describe("a file that ends with data at a fixed place", () => {
  let built: PublicBuild;
  beforeAll(async () => {
    built = await publicBuild(program(0), "size");
  }, 120_000);

  it("should be built with the least code, also when that takes more zero page", () => {
    const { chosen, others } = ranked(built);
    const zeroPage = (cost: typeof chosen) => cost.resources[0]!.value;
    expect(new Set([chosen, ...others].map((cost) => cost.programBytes)).size).toBe(1);
    expect(chosen.usedBytes!).toBeLessThan(chosen.programBytes);
    expect(chosen.usedBytes!).toBe(
      Math.min(...[chosen, ...others].map(({ usedBytes }) => usedBytes!)),
    );
    // Zero page decided here before, and another build takes less of it.
    expect(Math.min(...others.map(zeroPage))).toBeLessThan(zeroPage(chosen));
  });

  it("should have a record from which the choice can be made again", () => {
    const { chosen, others } = ranked(built);
    expect(others.length).toBeGreaterThan(2);
    for (const other of others)
      expect(compareOptimizationCosts("size", other, chosen).kind).not.toBe("less");
    // The program was searched twice, and the best build of the search that lost is among them.
    const second = built.candidates.filter(({ id }) => /:with(?:out)?-loop-addresses$/u.test(id));
    expect(second.map((row) => comparedCost(row)?.usedBytes)).toEqual([expect.any(Number)]);
  });

  it.each(["balanced", "speed"] as const)("should have the record it had in %s", async (mode) => {
    const { candidates } = await publicBuild(program(0), mode);
    expect(candidates.length).toBeGreaterThan(2);
    expect(JSON.stringify(candidates)).not.toContain("usedBytes");
    for (const { feasibility } of candidates)
      expect(feasibility.vector !== undefined).toBe(feasibility.kind === "feasible");
  });

  // Builds of so small a program cost exactly the same, so the record has to accept a tie.
  it.each(["balanced", "speed", "size"] as const)(
    "should build an empty program, whose builds all cost the same, in %s",
    async (mode) => {
      const { candidates, cost, prg } = await publicBuild(
        "module Game;\nfunction main(): void {\n}\n",
        mode,
      );
      expect(prg.length).toBeGreaterThan(0);
      expect(
        candidates.filter((row) => isDeepStrictEqual(comparedCost(row), cost)).length,
      ).toBeGreaterThan(1);
    },
    60_000,
  );

  // The profile has 142 bytes of zero page for a program; the prepared addresses take six.
  it.each([120, 134, 137, 140])("should still build beside %i bytes of its own", async (own) => {
    const { cost } = await publicBuild(program(own), "size");
    expect(cost!.resources[0]!.value).toBeGreaterThanOrEqual(own);
    expect(cost!.resources[0]!.value).toBeLessThanOrEqual(142);
  });
});
