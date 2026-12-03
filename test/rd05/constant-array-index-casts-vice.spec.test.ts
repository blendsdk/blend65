import { describe, expect, it } from "vitest";
import {
  libraryEntry,
  libraryGlobalAddress,
  libraryStartup,
  withLibraryBuild,
  withLibraryVice,
} from "./source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const EXTENT = 256;
const DATA = `let data: byte[${EXTENT}];`;
const OUTPUT = 0xc000;
const VALUE = 37;

/** Both witnesses change only the source spelling of ordinal 255. */
function program(index: string): string {
  return `module Game;
const NEG: sbyte = -1;
${DATA}
function main(): void {
  data[${index}] = ${VALUE};
  poke($C000, data[${index}]);
}
`;
}

/** RTS advances the little-endian return word already on the caller's hardware stack. */
function callerResumeAddress(stackPage: Uint8Array, sp: number): number {
  const low = stackPage[(sp + 1) & 0xff];
  const high = stackPage[(sp + 2) & 0xff];
  if (low === undefined || high === undefined) throw new Error("Missing caller return word");
  return ((low | (high << 8)) + 1) & 0xffff;
}

describe.sequential("constant array index casts on PAL/6581 VICE", () => {
  it.each([
    { form: "same-width reinterpretation", index: "byte(NEG)" },
    { form: "unsigned literal cast", index: "byte(255)" },
  ])(
    "$form writes element 255, preserves element 0, publishes once, and returns to the caller",
    async ({ index }) => {
      const source = program(index);
      await withLibraryBuild(source, "module Library;", PROFILE, async (artifacts, built) => {
        const base = libraryGlobalAddress(artifacts, source, DATA, EXTENT, "src/game.blend");
        const last = base + EXTENT - 1;
        expect(OUTPUT < base || OUTPUT > last, "output does not alias the array").toBe(true);

        await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
          const { sp } = await monitor.readCpuRegisters();
          const caller = callerResumeAddress(await monitor.readMemory(0x0100, 0x01ff), sp);
          await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
          // Seed after startup so a wrong ordinal or a missing store cannot pass on initial RAM.
          const elementZero = 0xa5;
          await monitor.writeMemory(base, Uint8Array.of(elementZero));
          await monitor.writeMemory(last, Uint8Array.of(0x6e));
          await monitor.writeMemory(OUTPUT, Uint8Array.of(0xf1));

          const outputStore = await monitor.setAccessTracepoint(OUTPUT, "store");
          try {
            monitor.takeCheckpointHits();
            await stopAt(libraryStartup(artifacts, "startup.restore"));
            const hits = [...monitor.takeCheckpointHits()];
            expect((await monitor.readMemory(last, last))[0], "element 255").toBe(VALUE);
            expect((await monitor.readMemory(base, base))[0], "element 0 sentinel").toBe(
              elementZero,
            );
            expect((await monitor.readMemory(OUTPUT, OUTPUT))[0], "published value").toBe(VALUE);

            await stopAt(caller);
            hits.push(...monitor.takeCheckpointHits());
            expect(hits.filter((hit) => hit === outputStore)).toEqual([outputStore]);
            expect((await monitor.readCpuRegisters()).sp, "stack after caller resumes").toBe(
              (sp + 2) & 0xff,
            );
          } finally {
            await monitor.deleteCheckpoint(outputStore);
          }
        });
      });
    },
    120_000,
  );
});
