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
const PAD_BYTES = 2400;
const BUFFER_BYTES = 9000;
const PAD = `let pad: byte[${PAD_BYTES}];`;
const BUFFER = `let buffer: byte[${BUFFER_BYTES}];`;
const FLIP = "function flip(b: byte): byte { return b ^ 1; }";
const BLOCK_BYTES = 64;
const SPRITE_POINTER = 0x07f8;
const SPRITE_ENABLE = 0xd015;
const SPRITE_X = 104;
const SPRITE_Y = 114;
const SPRITE_COLOR = 2;
const BACKGROUND_COLOR = 6;

const VIC = {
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

/** Replacing the two rows flips every sampled sprite bit without changing the pointer. */
const ROWS = [
  { index: 4, initial: [0xa4, 0x69, 0x32], replacement: [0x5b, 0x96, 0xcd] },
  { index: 11, initial: [0x1d, 0xc3, 0x56], replacement: [0xe2, 0x3c, 0xa9] },
] as const;

/** Each unexpanded high-resolution sprite row consumes three consecutive bytes. */
function rowWrites(phase: "initial" | "replacement"): string {
  return ROWS.flatMap((row) =>
    row[phase].map((value, byte) => `  buffer[${row.index * 3 + byte}] = ${value};`),
  ).join("\n");
}

/** Keep the same memory pressure, device setup, and observation windows for all selectors. */
function spriteSource(value: string, helper = "", publishFromMain = false): string {
  const enable = `$${SPRITE_ENABLE.toString(16).toUpperCase()}`;
  const receiver = publishFromMain
    ? ""
    : `function publish(b: byte): void { c64.vic.setSpritePointer(0, ${value}); }\n`;
  const publication = publishFromMain
    ? `c64.vic.setSpritePointer(0, ${value});`
    : "publish(lo(&buffer / 64));";
  // Leave the current raster line before waiting for its next arrival. This lets
  // VICE finish drawing a frame after either set of bytes is written.
  const waitForFrame = `  while (peek(${VIC.rasterLine}) == byte($FF)) {}
  while (peek(${VIC.rasterLine}) != byte($FF)) {}
`;
  return `module Game;
${PAD}
${BUFFER}
${helper}
${receiver}function replaceRows(): void {
${rowWrites("replacement")}
}
function main(): void {
  pad[0] = 1;
  poke(${enable}, 0);
${rowWrites("initial")}
  buffer[${BUFFER_BYTES - 1}] = $A7;
  poke(${VIC.sprite0X}, ${SPRITE_X});
  poke(${VIC.sprite0Y}, ${SPRITE_Y});
  poke(${VIC.spriteXHighBits}, 0);
  poke(${VIC.spriteExpandY}, 0);
  poke(${VIC.spritePriority}, 0);
  poke(${VIC.spriteMulticolor}, 0);
  poke(${VIC.spriteExpandX}, 0);
  poke(${VIC.sprite0Color}, ${SPRITE_COLOR});
  poke(${VIC.backgroundColor}, ${BACKGROUND_COLOR});
  ${publication}
  poke(${enable}, pad[0]);
${waitForFrame.repeat(3)}  replaceRows();
${waitForFrame.repeat(3)}}
`;
}

/** Compare the VIC's rendered palette indices, including one background pixel on either side. */
function expectSpriteRows(display: ViceDisplay, phase: "initial" | "replacement"): void {
  // PAL VICE maps VIC coordinates (24, 51) to the origin of the inner display.
  const column = SPRITE_X - 24;
  expect(column - 1).toBeGreaterThanOrEqual(0);
  expect(column + 24).toBeLessThan(display.innerWidth);
  for (const row of ROWS) {
    const line = SPRITE_Y - 51 + row.index;
    expect(line).toBeGreaterThanOrEqual(0);
    expect(line).toBeLessThan(display.innerHeight);

    const indexedPixelsStart = 21;
    const firstPixel =
      indexedPixelsStart + (display.yOffset + line) * display.width + display.xOffset + column - 1;
    const expected = [BACKGROUND_COLOR];
    for (const byte of row[phase]) {
      for (let mask = 0x80; mask > 0; mask >>= 1) {
        expected.push((byte & mask) !== 0 ? SPRITE_COLOR : BACKGROUND_COLOR);
      }
    }
    expected.push(BACKGROUND_COLOR);
    expect
      .soft(
        Array.from(display.evidence.subarray(firstPixel, firstPixel + expected.length)),
        `${phase} sprite row ${row.index}`,
      )
      .toEqual(expected);
  }
}

describe.sequential("sprite block selectors restored by XOR on PAL/6581 VICE", () => {
  test.each([
    { form: "plain typed publication", value: "b" },
    { form: "matching byte XORs in the receiving helper", value: "(b ^ byte(1)) ^ byte(1)" },
    {
      form: "two nested calls to a byte XOR helper",
      value: "flip(flip(b))",
      helper: FLIP,
    },
    {
      form: "two nested calls to a byte XOR helper published directly by main",
      value: "flip(flip(lo(&buffer / 64)))",
      helper: FLIP,
      publishFromMain: true,
    },
    {
      form: "a byte XOR in main canceled by a helper before direct publication",
      value: "flip(lo(&buffer / 64) ^ byte(1))",
      helper: FLIP,
      publishFromMain: true,
    },
  ])(
    "$form publishes the exact block once and renders both sprite rows from RAM",
    async ({ value, helper, publishFromMain }) => {
      const source = spriteSource(value, helper, publishFromMain);
      await withLibraryBuild(source, "module Library;", PROFILE, async (artifacts, built) => {
        libraryGlobalAddress(artifacts, source, PAD, PAD_BYTES, "src/game.blend");
        const buffer = libraryGlobalAddress(
          artifacts,
          source,
          BUFFER,
          BUFFER_BYTES,
          "src/game.blend",
        );
        await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
          await normalizeDisplayBaseline(monitor);
          await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
          const pointerStore = await monitor.setAccessTracepoint(SPRITE_POINTER, "store");
          const enableStore = await monitor.setAccessTracepoint(SPRITE_ENABLE, "store");
          const isSpriteStore = (hit: number) => hit === pointerStore || hit === enableStore;
          try {
            monitor.takeCheckpointHits();
            await stopAt(libraryEntry(artifacts, "src/game.blend::Game.replaceRows"));
            expect(
              monitor.takeCheckpointHits().filter(isSpriteStore),
              "disable, publish exactly once, then enable",
            ).toEqual([enableStore, pointerStore, enableStore]);
            const [bankPins] = await monitor.readIo(0xdd00, 0xdd00);
            expect(bankPins! & 0x03, "VIC bank zero").toBe(3);
            const [screenAndCharset] = await monitor.readIo(0xd018, 0xd018);
            expect(screenAndCharset! >> 4, "screen matrix at $0400").toBe(1);
            const [pointer] = await monitor.readMemory(SPRITE_POINTER, SPRITE_POINTER);
            expect(pointer! * BLOCK_BYTES, "published block starts at the buffer").toBe(buffer);
            expectSpriteRows(await monitor.readDisplay(), "initial");

            // ROM or a different block would not respond to changing these exact RAM bytes.
            await stopAt(libraryStartup(artifacts, "startup.restore"));
            expect(
              monitor.takeCheckpointHits().filter(isSpriteStore),
              "redraws without publishing again or toggling the sprite",
            ).toEqual([]);
            expectSpriteRows(await monitor.readDisplay(), "replacement");
            const lastAddress = buffer + BUFFER_BYTES - 1;
            const [lastByte] = await monitor.readMemory(lastAddress, lastAddress);
            expect(lastByte, "last byte of the resident buffer").toBe(0xa7);
          } finally {
            await monitor.deleteCheckpoint(enableStore);
            await monitor.deleteCheckpoint(pointerStore);
          }
        });
      });
    },
    90_000,
  );
});
