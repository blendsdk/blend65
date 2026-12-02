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
const BUFFER_BYTES = 9000;
const BUFFER_DECLARATION = `let buffer: byte[${BUFFER_BYTES}];`;
const SPRITE_POINTER = 0x07f8;
const SPRITE_ENABLE = 0xd015;
const SPRITE_X = 104;
const SPRITE_Y = 114;
const SPRITE_COLOR = 2;
const BACKGROUND_COLOR = 6;
const FIRST_PATTERN_ROW = 4;
const SECOND_PATTERN_ROW = 11;
const CPU_RESULT = 0xc000;
const DECIMAL_FLAG = 0x08;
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

/** Compare 24 rendered palette indices and one background pixel on either side. */
function expectSpriteRow(display: ViceDisplay, rowOffset: number, pattern: string): void {
  // PAL VICE maps VIC coordinates (24, 51) to the origin of its inner display.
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

/** Keep the same caller and display setup for both typed publishing helpers. */
function spriteSource(value: string): string {
  const spriteBytes = Array<number>(63).fill(0);
  spriteBytes.splice(FIRST_PATTERN_ROW * 3, 3, 0x96, 0x39, 0xc2);
  spriteBytes.splice(SECOND_PATTERN_ROW * 3, 3, 0x65, 0xd0, 0x2d);
  const imageWrites = spriteBytes.map((byte, index) => `  buffer[${index}] = ${byte};`).join("\n");
  const spriteEnable = `$${SPRITE_ENABLE.toString(16)}`;
  // Leave the current raster line first so each arrival is on a different PAL frame.
  const waitForFrame = `  while (peek(${VIC_REGISTER.rasterLine}) == byte($FF)) {}
  while (peek(${VIC_REGISTER.rasterLine}) != byte($FF)) {}
`;
  return `module Game;
let pad: byte[2400];
${BUFFER_DECLARATION}
function publish(block: byte): void { c64.vic.setSpritePointer(0, ${value}); }
function main(): void {
  pad[0] = 1;
  poke(${spriteEnable}, 0);
${imageWrites}
  buffer[8999] = $A7;
  poke(${VIC_REGISTER.sprite0X}, ${SPRITE_X});
  poke(${VIC_REGISTER.sprite0Y}, ${SPRITE_Y});
  poke(${VIC_REGISTER.spriteXHighBits}, 0);
  poke(${VIC_REGISTER.spriteExpandY}, 0);
  poke(${VIC_REGISTER.spritePriority}, 0);
  poke(${VIC_REGISTER.spriteMulticolor}, 0);
  poke(${VIC_REGISTER.spriteExpandX}, 0);
  poke(${VIC_REGISTER.sprite0Color}, ${SPRITE_COLOR});
  poke(${VIC_REGISTER.backgroundColor}, ${BACKGROUND_COLOR});
  publish(lo(&buffer / 64));
  poke(${spriteEnable}, pad[0]);
${waitForFrame.repeat(3)}}
`;
}

describe.sequential(`${PROFILE} typed block helpers in VICE`, () => {
  // The byte must reach the pointer table exactly once. Pixels distinguish a VIC
  // fetch from the intended RAM from a fetch through the character-ROM window.
  test.each([
    { form: "plain helper (control)", value: "block" },
    { form: "decimal subtraction by zero in the helper", value: "bcd_sub(block, byte(0))" },
  ])(
    "$form publishes once and renders both sprite rows from the large buffer",
    async ({ value }) => {
      const source = spriteSource(value);
      await withLibraryBuild(source, "module Library;", PROFILE, async (artifacts, built) => {
        const buffer = libraryGlobalAddress(
          artifacts,
          source,
          BUFFER_DECLARATION,
          BUFFER_BYTES,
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
            const stores = monitor
              .takeCheckpointHits()
              .filter((hit) => hit === pointerStore || hit === enableStore);
            expect(stores, "disable, publish exactly once, then enable").toEqual([
              enableStore,
              pointerStore,
              enableStore,
            ]);

            const [pointer] = await monitor.readMemory(SPRITE_POINTER, SPRITE_POINTER);
            expect(pointer! * 64, "published block in VIC bank 0").toBe(buffer);
            const [bankPins] = await monitor.readIo(0xdd00, 0xdd00);
            expect(bankPins! & 0x03, "VIC bank 0").toBe(3);
            const [screenAndCharset] = await monitor.readIo(0xd018, 0xd018);
            expect(screenAndCharset! >> 4, "screen matrix at $0400").toBe(1);

            const display = await monitor.readDisplay();
            expectSpriteRow(display, FIRST_PATTERN_ROW, "100101100011100111000010");
            expectSpriteRow(display, SECOND_PATTERN_ROW, "011001011101000000101101");
            const tail = buffer + BUFFER_BYTES - 1;
            const [lastByte] = await monitor.readMemory(tail, tail);
            expect(lastByte, "last byte of the buffer").toBe(0xa7);
            const { p } = await monitor.readCpuRegisters();
            expect(p & DECIMAL_FLAG, "CPU decimal flag clear before startup restores state").toBe(
              0,
            );
          } finally {
            await monitor.deleteCheckpoint(enableStore);
            await monitor.deleteCheckpoint(pointerStore);
          }
        });
      });
    },
    90_000,
  );

  // The same address-derived byte sent to ordinary RAM is data, not a VIC pointer.
  test("stores the block byte once through a CPU-only decimal helper", async () => {
    const source = `module Game;
let pad: byte[2400];
${BUFFER_DECLARATION}
function record(block: byte): void { poke($C000, bcd_sub(block, byte(0))); }
function main(): void {
  pad[0] = 1;
  record(lo(&buffer / 64));
}`;
    await withLibraryBuild(source, "module Library;", PROFILE, async (artifacts, built) => {
      const buffer = libraryGlobalAddress(
        artifacts,
        source,
        BUFFER_DECLARATION,
        BUFFER_BYTES,
        "src/game.blend",
      );
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
        const resultStore = await monitor.setAccessTracepoint(CPU_RESULT, "store");
        try {
          monitor.takeCheckpointHits();
          await stopAt(libraryStartup(artifacts, "startup.restore"));
          expect(monitor.takeCheckpointHits().filter((hit) => hit === resultStore)).toEqual([
            resultStore,
          ]);
          const [result] = await monitor.readMemory(CPU_RESULT, CPU_RESULT);
          expect(result, "low byte of the buffer address divided by 64").toBe(
            Math.floor(buffer / 64) & 0xff,
          );
          const { p } = await monitor.readCpuRegisters();
          expect(p & DECIMAL_FLAG, "CPU decimal flag clear before startup restores state").toBe(0);
        } finally {
          await monitor.deleteCheckpoint(resultStore);
        }
      });
    });
  }, 90_000);

  // A runtime $10 minus $01 is packed decimal $09, not binary $0F.
  test("subtracts a nonzero packed decimal byte across a typed helper call", async () => {
    const source = `module Game;
function record(value: byte): void { poke($C000, bcd_sub(value, byte(1))); }
function main(): void { record(peek($C001)); }`;
    await withLibraryBuild(source, "module Library;", PROFILE, async (artifacts, built) => {
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
        // Seed the result with a different value so a missing store cannot pass.
        await monitor.writeMemory(CPU_RESULT, Uint8Array.of(0, 0x10));
        await stopAt(libraryStartup(artifacts, "startup.restore"));
        const [result] = await monitor.readMemory(CPU_RESULT, CPU_RESULT);
        expect(result).toBe(0x09);
      });
    });
  }, 90_000);
});
