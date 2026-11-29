import { buildProject } from "@blend65/compiler";
import { describe, expect, test } from "vitest";
import {
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import {
  libraryEntry,
  libraryGlobalAddress,
  libraryStartup,
  withLibraryVice,
} from "../rd05/source-library-fixture.js";

const SOURCE = `module Game;
let data: byte[8] = [;0];
let seed: byte = 7;
let stop: byte = 0;
function touch(): void { stop += 1; }
function main(): void {
  for (let i: word = 0; i < 8; i += 1) { data[i] = byte(i); }
  let ordinal: byte = seed;
  if (ordinal >= 64) { return; }
  let column: byte = ordinal >> 3;
  touch();
  data[column] = 42;
}
`;

const SOURCE_ID = "src/game.blend";
const PROFILE = "c64-pal-prg-kernal-6581";
const DECIMAL_FLAG = 0x08;
const INTERRUPT_DISABLE_FLAG = 0x04;

describe.sequential("register-backed column across a call", () => {
  test.each([0, 7, 8, 63, 64, 255])(
    "runs the guarded column store with seed %i",
    async (value) => {
      await withProfileProject(SOURCE, PROFILE, async (project) => {
        const built = await buildProject({
          project,
          optimization: "size",
          boundsChecks: true,
        });
        if (built.kind !== "success") {
          throw new Error(
            `Expected a successful build: ${JSON.stringify(built.diagnostics)}`,
          );
        }
        const artifacts = await readProfileArtifacts(built);
        const data = libraryGlobalAddress(
          artifacts,
          SOURCE,
          "let data: byte[8] = [;0];",
          8,
          SOURCE_ID,
        );
        const seed = libraryGlobalAddress(
          artifacts,
          SOURCE,
          "let seed: byte = 7;",
          1,
          SOURCE_ID,
        );
        const stop = libraryGlobalAddress(
          artifacts,
          SOURCE,
          "let stop: byte = 0;",
          1,
          SOURCE_ID,
        );
        const main = libraryEntry(artifacts, "src/game.blend::Game.main");
        const touch = libraryEntry(artifacts, "src/game.blend::Game.touch");
        const restore = libraryStartup(artifacts, "startup.restore");

        await withLibraryVice(
          built,
          artifacts,
          PROFILE,
          async (monitor, stopAt) => {
            await stopAt(main);
            const mainEntry = await monitor.readCpuRegisters();
            await monitor.writeMemory(seed, Uint8Array.of(value));

            const expectedData = Uint8Array.of(0, 1, 2, 3, 4, 5, 6, 7);
            const dataEnd = data + expectedData.length - 1;
            const valid = value < 64;

            if (valid) {
              await stopAt(touch);
              const touchEntry = await monitor.readCpuRegisters();
              const column = value >>> 3;
              expect(touchEntry.y, "column at touch entry").toBe(column);
              expect(touchEntry.sp, "live touch return address").toBe(
                (mainEntry.sp - 2) & 0xff,
              );
              expect(
                await monitor.readMemory(stop, stop),
                "touch has not run its body",
              ).toEqual(Uint8Array.of(0));
              expect(
                await monitor.readMemory(data, dataEnd),
                "array before the final store",
              ).toEqual(expectedData);

              expectedData[column] = 42;
              await stopAt(restore);
            } else {
              // An unexpected call stops at touch rather than reaching the required restore entry.
              const unexpectedTouch = await monitor.setExecuteCheckpoint(touch);
              try {
                await stopAt(restore);
              } finally {
                await monitor.deleteCheckpoint(unexpectedTouch);
              }
            }

            const restoreEntry = await monitor.readCpuRegisters();
            expect(
              restoreEntry.sp,
              "caller frame remains live at restore entry",
            ).toBe(mainEntry.sp);
            expect(restoreEntry.p & DECIMAL_FLAG, "decimal flag").toBe(
              mainEntry.p & DECIMAL_FLAG,
            );
            expect(
              restoreEntry.p & INTERRUPT_DISABLE_FLAG,
              "interrupt-disable flag",
            ).toBe(mainEntry.p & INTERRUPT_DISABLE_FLAG);
            expect(
              await monitor.readMemory(stop, stop),
              "touch call count",
            ).toEqual(Uint8Array.of(valid ? 1 : 0));
            expect(
              await monitor.readMemory(data, dataEnd),
              "final array",
            ).toEqual(expectedData);
          },
        );
      });
    },
    120_000,
  );
});
