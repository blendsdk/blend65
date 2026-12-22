import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const ENTRY_TO_RETURN = "program.entry-to-return";
const MODES = ["none", "balanced"] as const;

/**
 * Twelve counted loops with constant bounds, so every trip count and the whole
 * entry-to-return route are fixed: byte and word counters, unit and larger
 * steps, a count-down, fills through placed arrays and, in a called routine,
 * two fills through a borrowed array.
 * Keep this source identical to the serial runtime witness.
 */
const SOURCE = `module Game;
place(at: $4000) let big: byte[600];
place(at: $4300) let small: byte[32];
place(at: $4400) let words: word[16];
place(at: $4500) let lane: byte[200];
function fillBorrowed(cells: byte[200], value: byte): void {
  for (let i: byte = 0; i < 200; i += 1) { cells[i] = value; }
  for (let j: word = 0; j < 200; j += 2) { cells[j] = value + 1; }
}
function main(): void {
  asm_sei();
  for (let a: byte = 0; a < 32; a += 1) { small[a] = a; }
  for (let b: word = 0; b < 600; b += 1) { big[b] = 7; }
  for (let c: byte = 0; c < 16; c += 1) { words[c] = word(c) * 3; }
  for (let d: word = 0; d < 600; d += 3) { big[d] = 1; }
  for (let e: byte = 31; e > 0; e -= 1) { small[e] = small[e - 1]; }
  for (let f: byte = 0; f < 8; f += 1) { lane[f] = f + 1; }
  for (let g: word = 0; g < 512; g += 64) { big[g] = 2; }
  for (let h: byte = 0; h < 16; h += 2) { small[h] = 9; }
  for (let k: byte = 0; k < 10; k += 1) { lane[k + 100] = k; }
  for (let m: word = 100; m < 300; m += 1) { big[m] = 5; }
  fillBorrowed(lane, 3);
}
`;

it("should contain exactly twelve counted loops", () => {
  // Precondition: the witness is about pricing many loops at once.
  expect(SOURCE.match(/\bfor \(/gu)).toHaveLength(12);
});

it.each(MODES)(
  "should publish a known entry-to-return bound for all twelve loops in %s",
  async (optimization) => {
    await withProfileProject(SOURCE, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      const totals = profileRecord(artifacts.costs.totals);
      expect(totals.programBytes).toBe(artifacts.prg.length - 2);
      const paths = profileRecords(totals.pathCycles);
      expect(paths.map((path) => path.pathId)).toEqual([ENTRY_TO_RETURN]);
      const entries = profileRecords(artifacts.costs.entries).filter(
        (entry) => entry.kind === "cycles" && entry.pathId === ENTRY_TO_RETURN,
      );
      expect(entries).toHaveLength(1);
      const cycles = profileRecord(entries[0]!.cycles);
      expect(cycles).toEqual(profileRecord(paths[0]!.cycles));
      // Every trip count is a compile-time constant, so the route is priced.
      expect(cycles.kind, `${optimization}: every loop is priced`).toMatch(/^(exact|range)$/u);
      const minimum = cycles.kind === "exact" ? cycles.value : cycles.minimum;
      const maximum = cycles.kind === "exact" ? cycles.value : cycles.maximum;
      for (const endpoint of [minimum, maximum])
        if (typeof endpoint !== "number" || !Number.isSafeInteger(endpoint) || endpoint <= 0)
          throw new TypeError("Known bounds need positive integral clock endpoints");
      expect(maximum as number).toBeGreaterThanOrEqual(minimum as number);
    });
  },
  120_000,
);
