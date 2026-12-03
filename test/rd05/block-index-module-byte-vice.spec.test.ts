import { describe, expect, it } from "vitest";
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
const BLOCK_BYTES = 64;
const PAD = `let pad: byte[${PAD_BYTES}];`;
const BUFFER = `let buffer: byte[${BUFFER_BYTES}];`;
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

/** The replacement inverts every sampled sprite bit without changing the pointer. */
const ROWS = [
  { index: 4, before: [0x92, 0x37, 0x64], after: [0x6d, 0xc8, 0x9b] },
  { index: 11, before: [0x49, 0xe2, 0xbd], after: [0xb6, 0x1d, 0x42] },
] as const;

/** Each unexpanded high-resolution sprite row is three bytes in the selected block. */
function rowWrites(phase: "before" | "after"): string {
  return ROWS.flatMap((row) =>
    row[phase].map((value, byte) => `  buffer[${row.index * 3 + byte}] = ${value};`),
  ).join("\n");
}

/** Keep the same sprite setup and observation windows for each publication route. */
function spriteProgram(declarations: string, publication: string): string {
  const enable = `$${SPRITE_ENABLE.toString(16).toUpperCase()}`;
  // Leave the current raster line before waiting for its next arrival.
  const waitForFrame = `  while (peek(${VIC.rasterLine}) == byte($FF)) {}
  while (peek(${VIC.rasterLine}) != byte($FF)) {}
`;
  return `module Game;
${PAD}
${BUFFER}
${declarations}
function replaceRows(): void {
${rowWrites("after")}
}
function main(): void {
  pad[0] = 1;
  poke(${enable}, 0);
${rowWrites("before")}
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

/** Compare rendered palette indices, including one background pixel on either side. */
function expectSpriteRows(display: ViceDisplay, phase: "before" | "after"): void {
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
        [...display.evidence.subarray(firstPixel, firstPixel + expected.length)],
        `${phase} sprite row ${row.index}`,
      )
      .toEqual(expected);
  }
}

describe.sequential("module-byte block selectors on PAL/6581 VICE", () => {
  it.each([
    {
      form: "module initializer",
      declarations: "let slot: byte = lo(&buffer / 64);",
      publication: "c64.vic.setSpritePointer(0, slot);",
    },
    {
      form: "assignment in a named helper",
      declarations: `let slot: byte;
function save(): void { slot = lo(&buffer / 64); }`,
      publication: "save();\n  c64.vic.setSpritePointer(0, slot);",
    },
    {
      form: "direct publication",
      declarations: "",
      publication: "c64.vic.setSpritePointer(0, lo(&buffer / 64));",
    },
  ])(
    "$form publishes the exact block once and renders both sprite rows from RAM",
    async ({ declarations, publication }) => {
      const source = spriteProgram(declarations, publication);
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
            expectSpriteRows(await monitor.readDisplay(), "before");

            // ROM or a different block would not respond to changing these exact RAM bytes.
            await stopAt(libraryStartup(artifacts, "startup.restore"));
            expect(
              monitor.takeCheckpointHits().filter(isSpriteStore),
              "redraws without publishing again or toggling the sprite",
            ).toEqual([]);
            expectSpriteRows(await monitor.readDisplay(), "after");
            const last = buffer + BUFFER_BYTES - 1;
            const [sentinel] = await monitor.readMemory(last, last);
            expect(sentinel, "last byte of the resident buffer").toBe(0xa7);
          } finally {
            await monitor.deleteCheckpoint(enableStore);
            await monitor.deleteCheckpoint(pointerStore);
          }
        });
      });
    },
    120_000,
  );
});
