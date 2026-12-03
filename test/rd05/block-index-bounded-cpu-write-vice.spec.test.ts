import { describe, expect, it } from "vitest";
import {
  libraryEntry,
  libraryGlobalAddress,
  libraryStartup,
  withLibraryBuild,
  withLibraryVice,
} from "./source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const SHEET_BYTES = 9000;
const SHEET = `let sheet: byte[${SHEET_BYTES}];`;
const INPUT = 0x0400;
const DESTINATION_BASE = 0xc000;

/** Neither witness publishes to the VIC; the block number is only an ordinary byte value. */
function program(body: string): string {
  return `module Game;
${SHEET}
function main(): void {
${body}
}
`;
}

describe.sequential("bounded CPU writes of a block number on PAL/6581 VICE", () => {
  it.each([
    {
      name: "computed destination with an unsigned index of 255",
      index: 0xff,
      body: `  let i: byte = peek($0400);
  poke($C000 + word(i), lo(&sheet / 64));`,
    },
    {
      name: "fixed destination",
      body: "  poke($C000, lo(&sheet / 64));",
    },
    {
      name: "computed destination with an unsigned index of zero",
      index: 0,
      body: `  let i: byte = peek($0400);
  poke($C000 + word(i), lo(&sheet / 64));`,
    },
  ])(
    "$name writes the exact selector once and preserves adjacent RAM",
    async ({ body, index }) => {
      const source = program(body);
      await withLibraryBuild(source, "module Library;", PROFILE, async (artifacts, built) => {
        const sheet = libraryGlobalAddress(artifacts, source, SHEET, SHEET_BYTES, "src/game.blend");
        const selector = Math.floor(sheet / 64) & 0xff;
        const destination = DESTINATION_BASE + (index ?? 0);

        await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
          await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
          if (index !== undefined) await monitor.writeMemory(INPUT, Uint8Array.of(index));
          // A different byte at the target makes a missing store distinguishable from success.
          const before = destination - 1;
          const after = destination + 1;
          await monitor.writeMemory(before, Uint8Array.of(0x91, selector ^ 0xff, 0x6e));
          const load = await monitor.setAccessTracepoint(INPUT, "load");
          const store = await monitor.setAccessTracepoint(destination, "store");
          try {
            monitor.takeCheckpointHits();
            await stopAt(libraryStartup(artifacts, "startup.restore"));
            const accesses = monitor
              .takeCheckpointHits()
              .filter((hit) => hit === load || hit === store);
            expect(accesses, "source read and selector store in order").toEqual(
              index === undefined ? [store] : [load, store],
            );
            const bytes = await monitor.readMemory(before, after);
            expect([...bytes], "selector and adjacent bytes").toEqual([0x91, selector, 0x6e]);
          } finally {
            await monitor.deleteCheckpoint(store);
            await monitor.deleteCheckpoint(load);
          }
        });
      });
    },
    120_000,
  );

  it("writes the computed word low byte then high byte across the page boundary", async () => {
    const source = program(`  let i: byte = peek($0400);
  pokew($C000 + word(i), word(lo(&sheet / 64)));`);
    await withLibraryBuild(source, "module Library;", PROFILE, async (artifacts, built) => {
      const sheet = libraryGlobalAddress(artifacts, source, SHEET, SHEET_BYTES, "src/game.blend");
      const selector = Math.floor(sheet / 64) & 0xff;
      const index = 0xff;
      const low = DESTINATION_BASE + index;
      const high = low + 1;

      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
        await monitor.writeMemory(INPUT, Uint8Array.of(index));
        // Both destination bytes start different from the expected word.
        await monitor.writeMemory(low - 1, Uint8Array.of(0x91, selector ^ 0xff, 0xff, 0x6e));
        const load = await monitor.setAccessTracepoint(INPUT, "load");
        const lowStore = await monitor.setAccessTracepoint(low, "store");
        const highStore = await monitor.setAccessTracepoint(high, "store");
        try {
          monitor.takeCheckpointHits();
          await stopAt(libraryStartup(artifacts, "startup.restore"));
          const accesses = monitor
            .takeCheckpointHits()
            .filter((hit) => hit === load || hit === lowStore || hit === highStore);
          expect(accesses, "source read, low store, then high store").toEqual([
            load,
            lowStore,
            highStore,
          ]);
          const bytes = await monitor.readMemory(low - 1, high + 1);
          expect([...bytes], "little-endian selector and adjacent bytes").toEqual([
            0x91,
            selector,
            0,
            0x6e,
          ]);
        } finally {
          await monitor.deleteCheckpoint(highStore);
          await monitor.deleteCheckpoint(lowStore);
          await monitor.deleteCheckpoint(load);
        }
      });
    });
  }, 120_000);
});
