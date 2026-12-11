import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { libraryEntry, libraryStartup, withLibraryVice } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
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
  deliver(byte(peek($C100)), adjust(byte(peek($C102))));
}
`;

const FIRST_INPUT = 0xc100;
const SECOND_INPUT = 0xc102;
const FIRST_OUTPUT = 0xc120;
const SECOND_OUTPUT = 0xc121;
const CASES = [
  { first: 0x21, second: 0x65, expected: [0x21, 0x66] },
  { first: 0xa7, second: 0xff, expected: [0xa7, 0x00] },
] as const;

describe.sequential("nested argument delivery on PAL/6581", () => {
  it.each(["none", "balanced", "speed", "size"] as const)(
    "preserves the first argument while evaluating the second in %s mode",
    async (optimization) => {
      await withProfileProject(SOURCE, PROFILE, async (project) => {
        const built = await buildProject({ project, optimization });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const artifacts = await readProfileArtifacts(built);
        const main = libraryEntry(artifacts, "src/game.blend::Game.main");
        const restore = libraryStartup(artifacts, "startup.restore");

        for (const { first, second, expected } of CASES) {
          await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
            await stopAt(main);
            await monitor.writeMemory(FIRST_INPUT, Uint8Array.of(first));
            await monitor.writeMemory(SECOND_INPUT, Uint8Array.of(second));
            // Neither canary is a valid result, including when the byte addition wraps to zero.
            await monitor.writeMemory(FIRST_OUTPUT, Uint8Array.of(0x5a, 0x3c));

            await stopAt(restore);
            const output = await monitor.readMemory(FIRST_OUTPUT, SECOND_OUTPUT);
            expect([...output], `input bytes: ${first}, ${second}`).toEqual(expected);
          });
        }
      });
    },
    180_000,
  );
});
