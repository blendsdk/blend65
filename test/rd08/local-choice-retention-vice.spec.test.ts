import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { libraryEntry, withLibraryVice } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const SOURCE = `module Game;
place(at: $C100) let left: byte[8];
place(at: $C110) let right: byte[8];
export function clean(): void {
  for (let i: word = 0; i < 8; i += 1) { left[i] = 7; }
}
export function blocked(): void {
  for (let j: word = 0; j < 8; j += 1) {
    right[j] = 9;
    poke($C280, peek(peekw($C2F0)));
  }
}
function main(): void {
  clean(); blocked(); clean(); blocked(); poke($C2FF, 1);
}
`;

// Keeping an independent optimization must preserve all runtime-address observations.
it.sequential.each(["none", "size"] as const)(
  "%s should preserve both fills and the raw read/write sequence in serial VICE",
  async (optimization) => {
    await withProfileProject(SOURCE, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
        await monitor.writeMemory(0xc0ff, new Uint8Array(0x1a).fill(0xa5));
        await monitor.writeMemory(0xc2f0, Uint8Array.of(0, 0xc3));
        await monitor.writeMemory(0xc300, Uint8Array.of(0x6d));
        const pointer = await monitor.setAccessTracepointRange(0xc2f0, 0xc2f1, "load");
        const read = await monitor.setAccessTracepoint(0xc300, "load");
        const write = await monitor.setAccessTracepoint(0xc280, "store");
        const done = await monitor.setStoreCheckpoint(0xc2ff);
        try {
          monitor.takeCheckpointHits();
          const stopped = monitor.waitForStop(20_000);
          await monitor.resume();
          expect(await stopped).toBeGreaterThan(0);
          expect(monitor.takeCheckpointHits()).toEqual([
            ...Array.from({ length: 16 }, () => [pointer, pointer, read, write]).flat(),
            done,
          ]);
          expect(await monitor.readMemory(0xc0ff, 0xc108)).toEqual(
            Uint8Array.of(0xa5, ...new Array<number>(8).fill(7), 0xa5),
          );
          expect(await monitor.readMemory(0xc10f, 0xc118)).toEqual(
            Uint8Array.of(0xa5, ...new Array<number>(8).fill(9), 0xa5),
          );
          expect(await monitor.readMemory(0xc280, 0xc280)).toEqual(Uint8Array.of(0x6d));
        } finally {
          for (const checkpoint of [pointer, read, write, done])
            await monitor.deleteCheckpoint(checkpoint);
        }
      });
    });
  },
  120_000,
);
