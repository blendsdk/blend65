import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { libraryEntry, withLibraryVice } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const SOURCE = `module Game;
place(at: $C100) let rows: byte[8];
place(at: $C310) let fill: byte;
function main(): void {
  asm_sei();
  while (true) {
    fill = peek($C300);
    for (let i: word = 0; i < 8; i += 1) { rows[i] = fill; }
    poke($C2E0, peek($C100)); poke($C2E1, peek($C101));
    poke($C2E2, peek($C102)); poke($C2E3, peek($C103));
    poke($C2E4, peek($C104)); poke($C2E5, peek($C105));
    poke($C2E6, peek($C106)); poke($C2E7, peek($C107));
    poke($C2FF, peek($C2FF) + 1);
  }
}
`;

// Each iteration publishes eight input-valued bytes and increments the marker modulo 256.
it.sequential.each(["none", "balanced"] as const)(
  "%s should preserve repeated loop effects and byte wrap in serial VICE",
  async (optimization) => {
    await withProfileProject(SOURCE, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
        await monitor.writeMemory(0xc0ff, Uint8Array.of(0x5a));
        await monitor.writeMemory(0xc108, Uint8Array.of(0xa5));
        await monitor.writeMemory(0xc2ff, Uint8Array.of(0xfe));
        const input = await monitor.setAccessTracepoint(0xc300, "load");
        const rowReads = await monitor.setAccessTracepointRange(0xc100, 0xc107, "load");
        const output = await monitor.setAccessTracepointRange(0xc2e0, 0xc2e7, "store");
        const reads = await monitor.setAccessTracepoint(0xc2ff, "load");
        const completed = await monitor.setStoreCheckpoint(0xc2ff);
        try {
          for (const [index, value] of [7, 0, 128, 255].entries()) {
            await monitor.writeMemory(0xc300, Uint8Array.of(value));
            monitor.takeCheckpointHits();
            const stopped = monitor.waitForStop(20_000);
            await monitor.resume();
            expect(
              await stopped,
              "the next iteration reaches its completion store",
            ).toBeGreaterThan(0);
            expect(
              monitor.takeCheckpointHits(),
              "one input read and eight ordered observations precede the marker",
            ).toEqual([
              input,
              ...Array.from({ length: 8 }, () => [rowReads, output]).flat(),
              reads,
              completed,
            ]);
            expect(await monitor.readMemory(0xc0ff, 0xc108)).toEqual(
              Uint8Array.of(0x5a, ...new Array<number>(8).fill(value), 0xa5),
            );
            expect(await monitor.readMemory(0xc2e0, 0xc2e7)).toEqual(new Uint8Array(8).fill(value));
            expect(await monitor.readMemory(0xc2ff, 0xc2ff)).toEqual(
              Uint8Array.of((0xff + index) & 255),
            );
          }
        } finally {
          for (const checkpoint of [input, rowReads, output, reads, completed])
            await monitor.deleteCheckpoint(checkpoint);
        }
      });
    });
  },
  120_000,
);
