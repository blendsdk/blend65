import { buildProject } from "@blend65/compiler";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { libraryEntry, withLibraryVice } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
/**
 * A placed array is filled, read back at the address it was placed at, refilled
 * and read again. Each read must see the bytes of the fill that precedes it.
 */
const SOURCE = `module Game;
place(at: $C100) let rows: byte[8];
function main(): void {
  for (let i: word = 0; i < 8; i += 1) { rows[i] = peek($C300); }
  poke($C200, peek($C100));
  poke($C201, peek($C107));
  for (let j: word = 0; j < 8; j += 1) { rows[j] = 3; }
  poke($C202, peek($C103));
  poke($C2FF, 1);
}
`;

it.sequential.each(["none", "size"] as const)(
  "%s should read the placed array's current bytes back at its fixed address in serial VICE",
  async (optimization) => {
    await withProfileProject(SOURCE, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      if (optimization === "size") {
        // The read-back must not force the whole program back to its canonical form.
        const costs = JSON.parse(
          await readFile(join(built.generation.directory, ".costs.json"), "utf8"),
        ) as { readonly decisions: readonly { readonly selectedCandidateId?: string }[] };
        expect(costs.decisions[0]?.selectedCandidateId).not.toMatch(
          /:canonical(?::known-values)?$/,
        );
      }
      const artifacts = await readProfileArtifacts(built);
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
        await monitor.writeMemory(0xc0ff, new Uint8Array(0x0a).fill(0xa5));
        await monitor.writeMemory(0xc200, new Uint8Array(3).fill(0xa5));
        await monitor.writeMemory(0xc300, Uint8Array.of(0x6d));
        const done = await monitor.setStoreCheckpoint(0xc2ff);
        try {
          const stopped = monitor.waitForStop(20_000);
          await monitor.resume();
          expect(await stopped).toBeGreaterThan(0);
          // First fill copies $6D into all eight rows; the second fill stores 3.
          expect(await monitor.readMemory(0xc200, 0xc202)).toEqual(Uint8Array.of(0x6d, 0x6d, 3));
          // The final fill leaves eight 3s and does not touch the guard bytes beside the array.
          expect(await monitor.readMemory(0xc0ff, 0xc108)).toEqual(
            Uint8Array.of(0xa5, ...new Array<number>(8).fill(3), 0xa5),
          );
        } finally {
          await monitor.deleteCheckpoint(done);
        }
      });
    });
  },
  120_000,
);
