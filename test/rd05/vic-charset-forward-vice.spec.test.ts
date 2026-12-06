import { describe, expect, test } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { normalizeDisplayBaseline } from "../m1/vice-runtime.js";
import {
  libraryEntry,
  libraryGlobalAddress,
  libraryStartup,
  withLibraryBuild,
  withLibraryVice,
} from "./source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const SOURCE_ID = "src/game.blend";
const CHARSET_DECLARATION = "let charset: byte[2][2048]";
const PAD_DECLARATION = "let pad: byte[10000]";
const FIRST_FIELD = "c64.vic.vicCharsetSelect(&charset[0])";
const D018 = 0xd018;
const DISPLAY_PAYLOAD_OFFSET = 21;
const CHARACTER_COLUMN = 4;
const CHARACTER_ROW = 2;
const GLYPH_ROW = 6;

/** The two charsets put complementary foreground pixels in the same character cell. */
function gameSource(secondField: string): string {
  return `module Game;
${PAD_DECLARATION};
${CHARSET_DECLARATION};
function waitForFrame(): void {
  while (peek($D012) == $FF) {}
  while (peek($D012) != $FF) {}
}
function main(): void {
  pad[0] = $59;
  let row: byte = 0;
  while (row < 8) {
    charset[0][word(row) + 8] = $CA;
    charset[1][word(row) + 8] = $35;
    row = row + byte(1);
  }
  poke($D015, 0);
  poke($D016, $08);
  poke($D020, 0);
  poke($D021, 0);
  poke($0454, 1);
  poke($D854, 1);
  poke($D011, $1B);
  poke($D018, $10 | ${FIRST_FIELD});
  waitForFrame();
  waitForFrame();
  waitForFrame();
  pad[9999] = $A6;
  poke($D011, $1B);
  poke($D018, $10 | (${secondField}));
  waitForFrame();
  waitForFrame();
  waitForFrame();
}
`;
}

/** Resume to exactly the next expected store checkpoint. */
async function stopOnStore(monitor: ViceMonitor, checkpoint: number): Promise<number> {
  const stopped = monitor.waitForStop(20_000);
  await monitor.resume();
  const pc = await stopped;
  expect(monitor.takeCheckpointHits(), "next store checkpoint").toEqual([checkpoint]);
  return pc;
}

/**
 * Read the byte driven by the CPU, not the VIC latch. The latch may return
 * bit 0 as set even when the CPU wrote it clear. A store checkpoint can expose
 * the store PC or the next PC, so identify the absolute store by its operand.
 */
async function readSelectorStore(monitor: ViceMonitor, checkpoint: number): Promise<number> {
  const pc = await stopOnStore(monitor, checkpoint);
  const instructions = await monitor.readMemory(pc - 3, pc + 2);
  const registers = await monitor.readCpuRegisters();
  const values = [0, 3].flatMap((offset) => {
    if (instructions[offset + 1] !== 0x18 || instructions[offset + 2] !== 0xd0) return [];
    switch (instructions[offset]) {
      case 0x8d: // STA absolute
        return [registers.a];
      case 0x8e: // STX absolute
        return [registers.x];
      case 0x8c: // STY absolute
        return [registers.y];
      default:
        return [];
    }
  });
  expect(values, "one absolute write to the VIC memory pointer").toHaveLength(1);
  return values[0]!;
}

/** Read the eight drawn pixel indices of one glyph row; $D018 readback is not pixel evidence. */
async function glyphPixels(monitor: ViceMonitor): Promise<number[]> {
  const display = await monitor.readDisplay();
  const x = display.xOffset + CHARACTER_COLUMN * 8;
  const y = display.yOffset + CHARACTER_ROW * 8 + GLYPH_ROW;
  const offset = DISPLAY_PAYLOAD_OFFSET + y * display.width + x;
  return [...display.evidence.subarray(offset, offset + 8)];
}

describe.sequential("PAL VIC-II switches to the second custom charset", () => {
  test.each([
    { name: "direct second field", field: "c64.vic.vicCharsetSelect(&charset[1])" },
    { name: "first field plus one slot", field: `${FIRST_FIELD} + 2` },
  ])(
    "$name",
    async ({ field }) => {
      const source = gameSource(field);
      await withLibraryBuild(source, "module Library;\n", PROFILE, async (artifacts, built) => {
        const pad = libraryGlobalAddress(artifacts, source, PAD_DECLARATION, 10000, SOURCE_ID);
        await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
          await normalizeDisplayBaseline(monitor);
          await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
          const selector = await monitor.setStoreCheckpoint(D018);
          const firstFrame = await monitor.setStoreCheckpoint(pad + 9999);
          try {
            const firstStore = await readSelectorStore(monitor, selector);
            await stopOnStore(monitor, firstFrame);
            const firstPixels = await glyphPixels(monitor);
            const secondStore = await readSelectorStore(monitor, selector);
            await stopAt(libraryStartup(artifacts, "startup.restore"));
            const secondPixels = await glyphPixels(monitor);

            const bankPins = (await monitor.readIo(0xdd00, 0xdd00))[0]! & 3;
            expect(bankPins, "CIA2 pins select VIC bank 0").toBe(3);
            // Screen $0400 contributes $10. The two bank-0 charset bases,
            // $2000 and $2800, contribute $08 and $0A to bits 1-3.
            expect([firstStore, secondStore], "ordered $D018 store bytes").toEqual([0x18, 0x1a]);
            expect(firstPixels, "first charset glyph $CA, most significant bit first").toEqual([
              1, 1, 0, 0, 1, 0, 1, 0,
            ]);
            expect(secondPixels, "second charset glyph $35, most significant bit first").toEqual([
              0, 0, 1, 1, 0, 1, 0, 1,
            ]);
            // Fetching the same character code from the first slot again
            // would draw the first pattern, not the second.
            expect(secondPixels).not.toEqual(firstPixels);
            expect([...(await monitor.readMemory(pad, pad))]).toEqual([0x59]);
            expect([...(await monitor.readMemory(pad + 9999, pad + 9999))]).toEqual([0xa6]);
            expect(
              libraryGlobalAddress(artifacts, source, CHARSET_DECLARATION, 4096, SOURCE_ID),
            ).toBe(0x2000);
          } finally {
            await monitor.deleteCheckpoint(firstFrame);
            await monitor.deleteCheckpoint(selector);
          }
        });
      });
    },
    90_000,
  );
});
