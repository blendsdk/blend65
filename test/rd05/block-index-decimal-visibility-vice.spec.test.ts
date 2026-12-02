import { expect, test } from "vitest";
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
const SPRITE_ENABLE = 0xd015;
const SPRITE_X = 104;
const SPRITE_Y = 114;
const SPRITE_COLOR = 2;
const BACKGROUND_COLOR = 6;
const FIRST_PATTERN_ROW = 4;
const SECOND_PATTERN_ROW = 11;
const VIC_REGISTER = {
  sprite0X: "$D000",
  sprite0Y: "$D001",
  spriteXHighBits: "$D010",
  rasterLine: "$D012",
  spriteExpandY: "$D017",
  spritePriority: "$D01B",
  spriteMulticolor: "$D01C",
  spriteExpandX: "$D01D",
  backgroundColor: "$D021",
  sprite0Color: "$D027",
};

/** Read the rendered palette indices, including one background pixel on either side. */
function expectSpriteRow(display: ViceDisplay, rowOffset: number, pattern: string): void {
  // The PAL VICE monitor image maps VIC coordinates (24, 51) to its inner origin.
  const column = SPRITE_X - 24;
  const row = SPRITE_Y - 51 + rowOffset;
  expect(column - 1).toBeGreaterThanOrEqual(0);
  expect(column + 24).toBeLessThan(display.innerWidth);
  expect(row).toBeGreaterThanOrEqual(0);
  expect(row).toBeLessThan(display.innerHeight);

  const indexedPixelsStart = 21;
  const firstPixel =
    indexedPixelsStart + (display.yOffset + row) * display.width + display.xOffset + column - 1;
  const expected = [
    BACKGROUND_COLOR,
    ...Array.from(pattern, (bit) => (bit === "1" ? SPRITE_COLOR : BACKGROUND_COLOR)),
    BACKGROUND_COLOR,
  ];
  expect
    .soft(
      Array.from(display.evidence.subarray(firstPixel, firstPixel + 26)),
      `sprite row ${rowOffset}`,
    )
    .toEqual(expected);
}

// The CPU can publish the right pointer while the VIC fetches character ROM.
// Distinct literal rows establish what the VIC actually fetched, not merely what RAM contains.
test.each([
  { form: "plain block selector", selector: "lo(&buffer / 64)" },
  { form: "decimal block selector", selector: "bcd_sub(lo(&buffer / 64), byte(0))" },
])(
  "$form publishes once and renders the RAM sprite in bank 0",
  async ({ selector }) => {
    const spriteBytes = Array<number>(63).fill(0);
    spriteBytes.splice(FIRST_PATTERN_ROW * 3, 3, 0x96, 0x39, 0xc2);
    spriteBytes.splice(SECOND_PATTERN_ROW * 3, 3, 0x65, 0xd0, 0x2d);
    const imageWrites = spriteBytes
      .map((value, index) => `  buffer[${index}] = ${value};`)
      .join("\n");
    const spriteEnable = `$${SPRITE_ENABLE.toString(16)}`;
    // Leave the current $FF line first so each arrival is on a different PAL frame.
    const waitForRaster = `  while (peek(${VIC_REGISTER.rasterLine}) == byte($FF)) {}
  while (peek(${VIC_REGISTER.rasterLine}) != byte($FF)) {}
`;
    const source = `module Game;
let pad: byte[2400];
${BUFFER_DECLARATION}
function main(): void {
  pad[0] = 1;
  poke(${spriteEnable}, 0);
${imageWrites}
  poke(${VIC_REGISTER.sprite0X}, ${SPRITE_X});
  poke(${VIC_REGISTER.sprite0Y}, ${SPRITE_Y});
  poke(${VIC_REGISTER.spriteXHighBits}, 0);
  poke(${VIC_REGISTER.spriteExpandY}, 0);
  poke(${VIC_REGISTER.spritePriority}, 0);
  poke(${VIC_REGISTER.spriteMulticolor}, 0);
  poke(${VIC_REGISTER.spriteExpandX}, 0);
  poke(${VIC_REGISTER.sprite0Color}, ${SPRITE_COLOR});
  poke(${VIC_REGISTER.backgroundColor}, ${BACKGROUND_COLOR});
  c64.vic.setSpritePointer(0, ${selector});
  poke(${spriteEnable}, pad[0]);
${waitForRaster.repeat(3)}}
`;

    await withLibraryBuild(source, "module Library;", PROFILE, async (artifacts, built) => {
      const buffer = libraryGlobalAddress(
        artifacts,
        source,
        BUFFER_DECLARATION,
        64,
        "src/game.blend",
      );
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        await normalizeDisplayBaseline(monitor);
        await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
        const pointerStore = await monitor.setAccessTracepoint(SPRITE_POINTER, "store");
        const enableStore = await monitor.setAccessTracepoint(SPRITE_ENABLE, "store");
        try {
          monitor.takeCheckpointHits();
          await stopAt(libraryStartup(artifacts, "startup.restore"));
          const spriteStores = monitor
            .takeCheckpointHits()
            .filter((hit) => hit === pointerStore || hit === enableStore);

          const display = await monitor.readDisplay();
          expectSpriteRow(display, FIRST_PATTERN_ROW, "100101100011100111000010");
          expectSpriteRow(display, SECOND_PATTERN_ROW, "011001011101000000101101");

          expect(spriteStores, "disable, publish exactly once, then enable").toEqual([
            enableStore,
            pointerStore,
            enableStore,
          ]);

          const [pointer] = await monitor.readMemory(SPRITE_POINTER, SPRITE_POINTER);
          expect(pointer! * 64, "published sprite block").toBe(buffer);
          const [bankPins] = await monitor.readIo(0xdd00, 0xdd00);
          expect(bankPins! & 0x03, "VIC bank 0").toBe(3);
          const [screenAndCharset] = await monitor.readIo(0xd018, 0xd018);
          expect(screenAndCharset! >> 4, "screen matrix at $0400").toBe(1);
          const { p } = await monitor.readCpuRegisters();
          expect(p & 0x08, "CPU decimal flag clear").toBe(0);
        } finally {
          await monitor.deleteCheckpoint(enableStore);
          await monitor.deleteCheckpoint(pointerStore);
        }
      });
    });
  },
  90_000,
);
