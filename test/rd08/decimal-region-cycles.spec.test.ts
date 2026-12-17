import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import { expectLibraryAccounting } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const PATH = "program.entry-to-return";

// Runtime operands prevent constant folding. Each decimal operation clears D
// before ordinary word induction begins; the unrelated loop still has a bound.
const SOURCE = `module Game;
place(at: $C100) let cells: byte[8];
function main(): void {
  asm_sei();
  poke($C280, bcd_add(peek($C300), peek($C301)));
  poke($C281, bcd_sub(peek($C302), peek($C303)));
  pokew($C282, bcd_add(peekw($C304), peekw($C306)));
  pokew($C284, bcd_sub(peekw($C308), peekw($C30A)));
  for (let i: word = 0; i < 8; i += 1) { cells[i] = 7; }
}
`;

it.each(["none", "balanced", "speed", "size"] as const)(
  "should keep entry-to-return cycles known after byte and word decimal arithmetic in %s",
  async (optimization) => {
    await withProfileProject(SOURCE, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      expectLibraryAccounting(artifacts);
      const entries = profileRecords(artifacts.costs.entries).filter(
        (entry) => entry.kind === "cycles",
      );
      expect(entries).toHaveLength(1);
      expect(entries[0]!.pathId).toBe(PATH);
      const cycles = profileRecord(entries[0]!.cycles);
      expect(profileRecord(artifacts.costs.totals).pathCycles).toEqual([{ pathId: PATH, cycles }]);
      expect(
        cycles.kind,
        "a decimal region closed by CLD cannot make the following finite loop unknown",
      ).toMatch(/^(exact|range)$/u);
      const minimum = cycles.kind === "exact" ? cycles.value : cycles.minimum;
      const maximum = cycles.kind === "exact" ? cycles.value : cycles.maximum;
      if (typeof minimum !== "number" || typeof maximum !== "number")
        throw new TypeError("Known cycles require numeric endpoints");
      expect(Number.isSafeInteger(minimum)).toBe(true);
      expect(Number.isSafeInteger(maximum)).toBe(true);
      expect(minimum).toBeGreaterThan(0);
      expect(maximum).toBeGreaterThanOrEqual(minimum);
    });
  },
  60_000,
);
