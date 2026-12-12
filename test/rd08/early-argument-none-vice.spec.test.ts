import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";

import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { libraryEntry, withLibraryVice } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const BASIC_RETURN = 0xe147;
const INTERRUPT_AND_DECIMAL_FLAGS = 0x0c;

describe.sequential("Unoptimized byte argument evaluation", () => {
  it.each(["0002", "008F"])(
    "samples arguments in source order without overwriting the input at $%s",
    async (lastHex) => {
      const source = `module Game;
function deliver(first: byte, second: byte, third: byte): void {
  poke($C120, first);
  poke($C121, second);
  poke($C122, third);
}
function adjust(value: byte): byte { return value + 1; }
function main(): void {
  deliver(byte(peek($C100)), byte(peek($0ADC)), byte(peek($${lastHex})));
}`;

      await withProfileProject(source, PROFILE, async (project) => {
        const built = await buildProject({ project, optimization: "none" });
        if (built.kind !== "success") {
          throw new Error(JSON.stringify(built.diagnostics));
        }

        const artifacts = await readProfileArtifacts(built);
        expect.soft(artifacts.prg.length).toBeLessThanOrEqual(681);

        await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
          const caller = await monitor.readCpuRegisters();
          await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));

          const lastAddress = Number.parseInt(lastHex, 16);
          await monitor.writeMemory(0xc100, Uint8Array.of(0x35));
          await monitor.writeMemory(0x0adc, Uint8Array.of(0x9a));
          await monitor.writeMemory(lastAddress, Uint8Array.of(0x47));
          await monitor.writeMemory(0xc120, Uint8Array.of(0xa5, 0x5a, 0xff));

          const inputs: { address: number; load: number; store: number }[] = [];
          const outputStores: number[] = [];
          const checkpoints: number[] = [];

          try {
            for (const address of [0xc100, 0x0adc, lastAddress]) {
              const load = await monitor.setAccessTracepoint(address, "load");
              checkpoints.push(load);
              const store = await monitor.setAccessTracepoint(address, "store");
              checkpoints.push(store);
              inputs.push({ address, load, store });
            }

            for (const address of [0xc120, 0xc121, 0xc122]) {
              const store = await monitor.setAccessTracepoint(address, "store");
              checkpoints.push(store);
              outputStores.push(store);
            }

            monitor.takeCheckpointHits();
            await stopAt(BASIC_RETURN);
            const hits = monitor.takeCheckpointHits();
            const returned = await monitor.readCpuRegisters();

            // An input may become private storage only after its value has been sampled.
            let previousLoad = -1;
            for (const { address, load, store } of inputs) {
              const firstLoad = hits.indexOf(load);
              const label = `$${address.toString(16).toUpperCase().padStart(4, "0")}`;
              expect(firstLoad, `First load from ${label} in argument order`).toBeGreaterThan(
                previousLoad,
              );
              expect(
                hits.slice(0, firstLoad),
                `Store to ${label} before its first load`,
              ).not.toContain(store);
              previousLoad = firstLoad;
            }

            // Delivery starts only after all three arguments have been evaluated.
            expect(
              hits.slice(0, previousLoad + 1).filter((id) => outputStores.includes(id)),
            ).toEqual([]);
            expect(hits.filter((id) => outputStores.includes(id))).toEqual(outputStores);
            expect(Array.from(await monitor.readMemory(0xc120, 0xc122))).toEqual([
              0x35, 0x9a, 0x47,
            ]);

            expect(returned.p & INTERRUPT_AND_DECIMAL_FLAGS).toBe(
              caller.p & INTERRUPT_AND_DECIMAL_FLAGS,
            );
            expect(returned.sp).toBe((caller.sp + 2) & 0xff);
          } finally {
            for (const id of checkpoints) {
              await monitor.deleteCheckpoint(id);
            }
          }
        });
      });
    },
    180_000,
  );
});
