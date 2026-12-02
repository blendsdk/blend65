import { describe, expect, test } from "vitest";
import type { ViceDisplay } from "../m1/vice-monitor.js";
import { normalizeDisplayBaseline } from "../m1/vice-runtime.js";
import {
  libraryEntry,
  libraryGlobalAddress,
  libraryStartup,
  withLibraryBuild,
  withLibraryVice,
} from "./source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const BUFFER_DECLARATION = "let buffer: byte[64];";
const SPRITE_POINTER = 0x07f8;
const ROW_BYTES = [0x3c, 0xa5, 0x5a];
// In the standard 40-column, 25-row display, sprite coordinates (24, 50)
// correspond to the top-left of the inner screen.
const SCREEN_X = 80;
const SCREEN_Y = 64;

/** Write the sprite at runtime so only a real VIC fetch of RAM can supply its pattern. */
function spriteSource(selector: string): string {
  const row = ROW_BYTES.map(
    (value, column) => `buffer[i + byte(${column})] = $${value.toString(16)};`,
  ).join("\n        ");
  return `module Game;
let pad: byte[2400];
${BUFFER_DECLARATION}

function waitForFrame(): void {
    while (peek($D012) == $FF) {}
    while (peek($D012) != $FF) {}
}

function main(): void {
    let i: byte = 0;
    pad[0] = 1;
    while (i < 63) {
        ${row}
        i = i + byte(3);
    }

    poke($D015, 0);
    poke($D011, $1B);
    poke($D016, $08);
    poke($D010, 0);
    poke($D017, 0);
    poke($D01B, 0);
    poke($D01C, 0);
    poke($D01D, 0);
    poke($D000, ${24 + SCREEN_X});
    poke($D001, ${50 + SCREEN_Y});
    poke($D020, 0);
    poke($D021, 0);
    poke($D027, 1);
    c64.vic.setSpritePointer(0, ${selector});
    poke($D015, 1);

    waitForFrame();
    waitForFrame();
    waitForFrame();
}
`;
}

/** Read 24 indexed sprite pixels and the immediately adjacent background on both sides. */
function displayRow(display: ViceDisplay, row: number): number[] {
  const x = display.xOffset + SCREEN_X - 1;
  const y = display.yOffset + SCREEN_Y + row;
  const count = 26;
  expect(SCREEN_X - 1 + count).toBeLessThanOrEqual(display.innerWidth);
  expect(SCREEN_Y + row).toBeLessThan(display.innerHeight);
  // The binary monitor's display header occupies the first 21 bytes.
  const offset = 21 + y * display.width + x;
  expect(offset + count).toBeLessThanOrEqual(display.evidence.length);
  return [...display.evidence.subarray(offset, offset + count)];
}

describe.sequential("sprite bytes fetched by the PAL/6581 VIC", () => {
  test.each([
    ["plain typed selector", "lo(&buffer / 64)"],
    ["selector restored by XOR", "(lo(&buffer / 64) ^ byte(1)) ^ byte(1)"],
  ])(
    "%s draws the generated RAM pattern",
    async (_name, selector) => {
      const source = spriteSource(selector);
      await withLibraryBuild(source, "module Support;\n", PROFILE, async (artifacts, built) => {
        const address = libraryGlobalAddress(
          artifacts,
          source,
          BUFFER_DECLARATION,
          64,
          "src/game.blend",
        );
        await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
          // Remove loader text from the background without changing the sprite data or pointer.
          await normalizeDisplayBaseline(monitor);
          await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
          expect((await monitor.readIo(0xdd00, 0xdd00))[0]! & 3, "VIC bank 0").toBe(3);
          expect((await monitor.readIo(0xd018, 0xd018))[0]! >> 4, "screen at $0400").toBe(1);

          const pointerWrite = await monitor.setAccessTracepoint(SPRITE_POINTER, "store");
          try {
            // PAL has only one raster line with low byte $FF. Waiting for three arrivals
            // gives the VIC two complete frames before startup restores the machine state.
            await stopAt(libraryStartup(artifacts, "startup.restore"));
            const display = await monitor.readDisplay();
            const whiteOrBlack = ROW_BYTES.flatMap((byte) =>
              Array.from({ length: 8 }, (_, bit) => (byte >> (7 - bit)) & 1),
            );
            expect
              .soft(displayRow(display, 4), "VIC pixels on sprite row 4")
              .toEqual([0, ...whiteOrBlack, 0]);
            expect
              .soft(displayRow(display, 12), "VIC pixels on sprite row 12")
              .toEqual([0, ...whiteOrBlack, 0]);
            const pointer = (await monitor.readMemory(SPRITE_POINTER, SPRITE_POINTER))[0]!;
            expect
              .soft(pointer * 64, "published block starts at the assembled buffer address")
              .toBe(address);
            expect(
              monitor.takeCheckpointHits().filter((hit) => hit === pointerWrite),
              "sprite 0 pointer writes in main",
            ).toHaveLength(1);
          } finally {
            await monitor.deleteCheckpoint(pointerWrite);
          }
        });
      });
    },
    90_000,
  );
});
