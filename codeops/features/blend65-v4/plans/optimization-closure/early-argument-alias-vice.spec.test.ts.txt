import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { libraryEntry, libraryStartup, withLibraryVice } from "../rd05/source-library-fixture.js";

/**
 * Value arguments sample volatile memory once, from left to right. Delivering the first
 * value must not change the byte that the second argument is about to read.
 */
const SOURCE = `
module Game;

function deliver(first: byte, second: byte): void {
  poke($C120, first);
  poke($C121, second);
}

function adjust(value: byte): byte {
  return value + 1;
}

function main(): void {
  deliver(byte(peek($C100)), byte(peek($0002)));
}
`;

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["size", "speed", "balanced", "none"] as const;
const BASIC_RETURN = 0xe147;
const INTERRUPT_AND_DECIMAL = 0x0c;

/** Seed the inputs after startup so that only execution from main can affect the samples. */
async function checkDelivery(optimization: (typeof MODES)[number], first: number, second: number) {
  await withProfileProject(SOURCE, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization });
    if (built.kind !== "success") {
      throw new Error(JSON.stringify(built.diagnostics));
    }

    const artifacts = await readProfileArtifacts(built);
    await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
      const caller = await monitor.readCpuRegisters();
      await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
      await monitor.writeMemory(0xc100, Uint8Array.of(first));
      await monitor.writeMemory(0x0002, Uint8Array.of(second));
      await monitor.writeMemory(0xc120, Uint8Array.of(0x55, 0xaa));

      const firstLoad = await monitor.setAccessTracepoint(0xc100, "load");
      const secondLoad = await monitor.setAccessTracepoint(0x0002, "load");
      const firstStore = await monitor.setAccessTracepoint(0xc120, "store");
      const secondStore = await monitor.setAccessTracepoint(0xc121, "store");
      const tracked = [firstLoad, secondLoad, firstStore, secondStore];

      // The last store notification can trail the instruction that performed it.
      await stopAt(libraryStartup(artifacts, "startup.restore"));
      await stopAt(BASIC_RETURN);
      const hits = monitor.takeCheckpointHits().filter((id) => tracked.includes(id));
      for (const id of tracked) {
        await monitor.deleteCheckpoint(id);
      }

      const returned = await monitor.readCpuRegisters();
      expect(await monitor.readMemory(0xc120, 0xc121)).toEqual(Uint8Array.of(first, second));
      expect(hits.slice(0, 2)).toEqual([firstLoad, secondLoad]);
      // After the second sample, private reads of $02 can occur anywhere among the stores.
      expect(hits.slice(2).filter((id) => id !== secondLoad)).toEqual([firstStore, secondStore]);

      // At startup the stack still holds the two bytes of BASIC's return address.
      expect(returned.sp).toBe((caller.sp + 2) & 0xff);
      expect(returned.p & INTERRUPT_AND_DECIMAL).toBe(caller.p & INTERRUPT_AND_DECIMAL);
    });
  });
}

describe.sequential("ordered value arguments in VICE", () => {
  for (const optimization of MODES) {
    it.each([
      { first: 0x35, second: 0x9a },
      { first: 0xc6, second: 0x27 },
    ] as const)(
      `${optimization}: delivers $first and the original second input $second`,
      ({ first, second }) => checkDelivery(optimization, first, second),
      180_000,
    );
  }
});
