import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import {
  libraryEntry,
  libraryGlobalAddress,
  libraryStartup,
} from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const SOURCE_ID = "src/game.blend";
const WORK = `${SOURCE_ID}::Game.work`;
const VIC_RASTER = 0xd012;

const cases = [
  { name: "single trip with size", optimization: "size", trips: 1, displaced: false },
  {
    name: "displaced single trip with balanced",
    optimization: "balanced",
    trips: 1,
    displaced: true,
  },
  { name: "single trip without optimization", optimization: "none", trips: 1, displaced: false },
  { name: "zero trips", optimization: "balanced", trips: 0, displaced: false },
  {
    name: "three trips with a raster read each",
    optimization: "balanced",
    trips: 3,
    displaced: false,
  },
] as const;

/** Arm the monitor before resuming so even an adjacent destination can be observed. */
async function stopAt(monitor: ViceMonitor, address: number): Promise<void> {
  const checkpoint = await monitor.setExecuteCheckpoint(address);
  try {
    const [stopped] = await Promise.all([monitor.waitForStop(15_000), monitor.resume()]);
    expect(stopped).toBe(address);
  } finally {
    await monitor.deleteCheckpoint(checkpoint);
  }
}

describe.sequential("finite-loop behavior on PAL/6581", () => {
  it.each(cases)(
    "$name",
    async ({ optimization, trips, displaced }) => {
      const types = displaced ? "struct Sheet { pad: byte[9]; row: byte[8]; }" : "";
      const declaration = displaced ? "let sheet: Sheet;" : "let rows: byte[8] = [;0];";
      const target = displaced ? "sheet.row" : "rows";
      const value = trips === 3 ? "peek($D012)" : "7";
      // Keep an observable work entry even when the compiler removes a zero-trip loop.
      const continuation = trips === 0 ? `\n  ${target}[7] = 9;` : "";
      const source = `module Game;
${types}
${declaration}
function work(): void {
  for (let i: word = 0; i < ${trips}; i += 1) { ${target}[i] = ${value}; }${continuation}
}
function main(): void { work(); }`;

      await withProfileProject(source, PROFILE, async (project) => {
        const built = await buildProject({ project, optimization });
        if (built.kind !== "success") throw new Error(`Fixture build returned ${built.kind}`);
        const artifacts = await readProfileArtifacts(built);
        const home = libraryGlobalAddress(
          artifacts,
          source,
          declaration,
          displaced ? 17 : 8,
          SOURCE_ID,
        );
        const entry = libraryEntry(artifacts, WORK);
        const restore = libraryStartup(artifacts, "startup.restore");
        expect(entry).not.toBe(restore);

        const started = await startVice(
          join(built.generation.directory, built.generation.primaryArtifact),
          100_000_000,
          PROFILE,
        );
        if ("kind" in started) {
          throw new Error(`VICE startup could not be verified: ${started.reason}`);
        }
        try {
          const { monitor } = started;
          await stopAt(monitor, entry);

          // Seed after startup has initialized storage. All eight array bytes are owned by
          // the fixture; the struct also provides a safe byte directly before element zero.
          const destination = home + (displaced ? 9 : 0);
          const start = destination - (displaced ? 1 : 0);
          const seed = [0x51, 0x62, 0x73, 0x84, 0x95, 0xa6, 0xb7, 0xc8];
          if (displaced) seed.unshift(0xde);
          await monitor.writeMemory(start, Uint8Array.from(seed));
          const stores: number[] = [];
          for (let index = 0; index < seed.length; index += 1) {
            stores.push(await monitor.setAccessTracepoint(start + index, "store"));
          }
          const raster =
            trips === 3 ? await monitor.setAccessTracepoint(VIC_RASTER, "load") : undefined;
          monitor.takeCheckpointHits();

          // Observing execution at restoration proves the live continuation without
          // requiring a particular transfer instruction or startup implementation.
          await stopAt(monitor, restore);
          if (trips === 1 && optimization !== "none") {
            // VICE flushes a store trace on the next executed instruction.
            expect((await monitor.readMemory(restore, restore))[0]).toBe(0x78); // SEI
            await stopAt(monitor, restore + 1);
          }
          const hits = monitor
            .takeCheckpointHits()
            .filter((hit) => stores.includes(hit) || hit === raster);
          const actual = Array.from(await monitor.readMemory(start, start + seed.length - 1));
          if (raster !== undefined) {
            // Raster values depend on timing. The bus events, not those values, prove
            // that each read precedes its own store and was not replaced by a cached read.
            expect(hits).toEqual([raster, stores[0], raster, stores[1], raster, stores[2]]);
            expect(actual.slice(3)).toEqual(seed.slice(3));
          } else if (trips === 1) {
            const index = destination - start;
            const expected = [...seed];
            expected[index] = 7;
            expect(hits).toEqual([stores[index]]);
            expect(actual).toEqual(expected);
          } else {
            const marker = destination - start + 7;
            const expected = [...seed];
            expected[marker] = 9;
            expect(hits).toEqual([stores[marker]]);
            expect(actual).toEqual(expected);
          }
        } finally {
          await stopVice(started);
        }
      });
    },
    60_000,
  );
});
