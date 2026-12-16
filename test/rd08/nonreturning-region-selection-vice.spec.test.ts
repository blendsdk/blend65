import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { libraryEntry, withLibraryVice } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";

/**
 * The fill and raw copy repeat forever without touching each other's addresses.
 * Keep this source identical to the candidate-selection witness.
 */
const SOURCE = `module Game;
place(at: $C100) let cells: byte[8];
function main(): void {
  asm_sei();
  while (true) {
    for (let i: word = 0; i < 8; i += 1) { cells[i] = 7; }
    poke($C280, peek($C300));
    poke($C2FF, 1);
  }
}
`;

// Observe finite source iterations, not a return from a deliberately infinite main.
it.sequential.each(["none", "balanced"] as const)(
  "should preserve every fill and ordered raw copy for three observed iterations in %s",
  async (optimization) => {
    await withProfileProject(SOURCE, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
        const read = await monitor.setAccessTracepoint(0xc300, "load");
        const write = await monitor.setAccessTracepoint(0xc280, "store");
        const iteration = await monitor.setStoreCheckpoint(0xc2ff);
        try {
          for (const input of [0x6d, 0x21, 0xb4]) {
            // Re-poison the array so each iteration must perform its own fill.
            // The adjacent bytes are guards, not declared program objects.
            await monitor.writeMemory(0xc0ff, new Uint8Array(10).fill(0xa5));
            await monitor.writeMemory(0xc300, Uint8Array.of(input));
            await monitor.writeMemory(0xc280, Uint8Array.of(0));
            await monitor.writeMemory(0xc2ff, Uint8Array.of(0));
            monitor.takeCheckpointHits();
            const stopped = monitor.waitForStop(20_000);
            await monitor.resume();
            expect(await stopped, "the loop must reach its next iteration marker").toBeGreaterThan(
              0,
            );
            expect(monitor.takeCheckpointHits(), "one read, its copy, then the marker").toEqual([
              read,
              write,
              iteration,
            ]);
            // Indices 0 through 7 write literal 7; neither guard is indexed.
            expect(await monitor.readMemory(0xc0ff, 0xc108)).toEqual(
              Uint8Array.of(0xa5, 7, 7, 7, 7, 7, 7, 7, 7, 0xa5),
            );
            // peek returns the injected byte; poke copies it without changing it.
            expect(await monitor.readMemory(0xc280, 0xc280)).toEqual(Uint8Array.of(input));
            expect(await monitor.readMemory(0xc300, 0xc300)).toEqual(Uint8Array.of(input));
            expect(await monitor.readMemory(0xc2ff, 0xc2ff)).toEqual(Uint8Array.of(1));
          }
        } finally {
          for (const checkpoint of [read, write, iteration])
            await monitor.deleteCheckpoint(checkpoint);
        }
      });
    });
  },
  120_000,
);
