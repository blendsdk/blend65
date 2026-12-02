import { describe, expect, test } from "vitest";
import { normalizeDisplayBaseline } from "../m1/vice-runtime.js";
import {
  libraryEntry,
  libraryGlobalAddress,
  libraryStartup,
  withLibraryBuild,
  withLibraryVice,
} from "./source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const CHARSET_DECLARATION = "let charset: byte[2][2048]";
const VIC_MEMORY_CONTROL = 0xd018;
const CIA2_PORT_A = 0xdd00;
const DISPLAY_PAYLOAD_OFFSET = 21;

/** The two programs differ only in how they form the same positioned charset field. */
function gameSource(selector: string): string {
  return `module Game;
${CHARSET_DECLARATION};
function waitForFrame(): void {
  while (peek($D012) == $FF) {}
  while (peek($D012) != $FF) {}
}
function main(): void {
  let row: byte = 0;
  while (row < 8) {
    charset[0][word(row) + 8] = $A9;
    row = row + byte(1);
  }
  poke($D015, 0);
  poke($D011, $1B);
  poke($D016, $08);
  poke($D020, 0);
  poke($D021, 0);
  poke($0454, 1);
  poke($D854, 1);
  poke($D018, $10 | (${selector}));
  waitForFrame();
  waitForFrame();
  waitForFrame();
}
`;
}

describe.sequential("C64 VIC-II fetches the first custom charset", () => {
  // The Blend65 4.0 C64 appendix defines a positioned character-memory field;
  // Expressions and Operators defines ordinary byte subtraction, OR and poke.
  // Test the VIC fetch as well as the pointer: the CPU can fill RAM beneath
  // character ROM even when the VIC cannot see those bytes.
  test.each([
    { name: "direct field", selector: "c64.vic.vicCharsetSelect(&charset[0])" },
    { name: "field minus one slot", selector: "c64.vic.vicCharsetSelect(&charset[1]) - 2" },
  ])(
    "$name",
    async ({ selector }) => {
      const source = gameSource(selector);
      await withLibraryBuild(source, "module Library;\n", PROFILE, async (artifacts, built) => {
        const charsetAddress = libraryGlobalAddress(
          artifacts,
          source,
          CHARSET_DECLARATION,
          2 * 2048,
          "src/game.blend",
        );
        await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
          await normalizeDisplayBaseline(monitor);
          await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
          const store = await monitor.setAccessTracepoint(VIC_MEMORY_CONTROL, "store");
          try {
            await stopAt(libraryStartup(artifacts, "startup.restore"));
            const stores = monitor.takeCheckpointHits().filter((hit) => hit === store);
            expect(stores, "main stores to $D018").toHaveLength(1);

            const bankPins = (await monitor.readIo(CIA2_PORT_A, CIA2_PORT_A))[0]! & 0x03;
            expect(bankPins, "CIA2 pins select VIC bank 0").toBe(3);
            const d018 = (await monitor.readIo(VIC_MEMORY_CONTROL, VIC_MEMORY_CONTROL))[0]!;
            // Bit 0 can read as set and is not part of either address field.
            expect((d018 & 0xf0) * 64, "screen address in bank 0").toBe(0x0400);
            expect((d018 & 0x0e) * 1024, "charset address in bank 0").toBe(charsetAddress);

            // The program waits for three fresh PAL raster arrivals before
            // returning, so both sampled rows have had time to be drawn.
            const display = await monitor.readDisplay();
            const x = display.xOffset + 4 * 8;
            for (const glyphRow of [1, 6]) {
              const y = display.yOffset + 2 * 8 + glyphRow;
              const pixel = DISPLAY_PAYLOAD_OFFSET + y * display.width + x;
              expect(
                [...display.evidence.subarray(pixel, pixel + 8)],
                `glyph row ${glyphRow} at screen column 4, row 2`,
              ).toEqual([1, 0, 1, 0, 1, 0, 0, 1]);
            }
          } finally {
            await monitor.deleteCheckpoint(store);
          }
        });
      });
    },
    90_000,
  );
});
