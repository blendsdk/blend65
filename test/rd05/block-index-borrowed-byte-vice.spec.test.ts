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
const SHEET_BYTES = 9000;
const BLOCK_BYTES = 64;
const PAD = `let pad: byte[${PAD_BYTES}];`;
const SHEET = `let sheet: byte[${SHEET_BYTES}];`;
const BORROW = `let xs: byte[1];
  xs[0] = lo(&sheet / 64);
  consume(xs);`;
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

/** Distinct rows invert every sampled bit when the sheet changes, without another publication. */
const ROWS = [
  { index: 4, before: [0x93, 0x46, 0xd1], after: [0x6c, 0xb9, 0x2e] },
  { index: 11, before: [0x2d, 0xc8, 0x57], after: [0xd2, 0x37, 0xa8] },
] as const;

/** Each unexpanded high-resolution sprite row occupies three consecutive bytes. */
function rowWrites(phase: "before" | "after"): string {
  return ROWS.flatMap((row) =>
    row[phase].map((value, byte) => `  sheet[${row.index * 3 + byte}] = ${value};`),
  ).join("\n");
}

/** Keep the same sprite setup and frame windows for the borrowed and direct readers. */
function spriteProgram(reader: string, publish: string): string {
  const enable = `$${SPRITE_ENABLE.toString(16).toUpperCase()}`;
  // Leave the current raster line before waiting for its next arrival.
  const waitForFrame = `  while (peek(${VIC.rasterLine}) == byte($FF)) {}
  while (peek(${VIC.rasterLine}) != byte($FF)) {}
`;
  return `module Game;
${PAD}
${SHEET}
${reader}
function replaceRows(): void {
${rowWrites("after")}
}
function main(): void {
  pad[0] = 1;
  poke(${enable}, 0);
${rowWrites("before")}
  sheet[${SHEET_BYTES - 1}] = $A7;
  poke(${VIC.sprite0X}, ${SPRITE_X});
  poke(${VIC.sprite0Y}, ${SPRITE_Y});
  poke(${VIC.spriteXHighBits}, 0);
  poke(${VIC.spriteExpandY}, 0);
  poke(${VIC.spritePriority}, 0);
  poke(${VIC.spriteMulticolor}, 0);
  poke(${VIC.spriteExpandX}, 0);
  poke(${VIC.sprite0Color}, ${SPRITE_COLOR});
  poke(${VIC.backgroundColor}, ${BACKGROUND_COLOR});
  ${publish}
  poke(${enable}, pad[0]);
${waitForFrame.repeat(3)}  replaceRows();
${waitForFrame.repeat(3)}}
`;
}

/** Read the rendered palette indices, including one background pixel on either side. */
function expectSpriteRows(display: ViceDisplay, phase: "before" | "after"): void {
  // PAL VICE maps VIC coordinates (24, 51) to the origin of its inner display.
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

describe.sequential("borrowed byte block selectors on PAL/6581 VICE", () => {
  it.each([
    {
      form: "borrowed byte publication",
      reader: "function consume(xs: byte[]): void { c64.vic.setSpritePointer(0, xs[0]); }",
      publish: BORROW,
    },
    {
      form: "direct publication",
      reader: "",
      publish: "c64.vic.setSpritePointer(0, lo(&sheet / 64));",
    },
  ])(
    "$form publishes the exact block once and renders two rows that follow the RAM bytes",
    async ({ reader, publish }) => {
      const source = spriteProgram(reader, publish);
      await withLibraryBuild(source, "module Library;", PROFILE, async (artifacts, built) => {
        libraryGlobalAddress(artifacts, source, PAD, PAD_BYTES, "src/game.blend");
        const sheet = libraryGlobalAddress(artifacts, source, SHEET, SHEET_BYTES, "src/game.blend");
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
            expect(pointer! * BLOCK_BYTES, "published block starts at the sheet").toBe(sheet);
            expectSpriteRows(await monitor.readDisplay(), "before");

            // ROM or a different block would not respond to changing these exact RAM bytes.
            await stopAt(libraryStartup(artifacts, "startup.restore"));
            expect(
              monitor.takeCheckpointHits().filter(isSpriteStore),
              "redraws without publishing again or toggling the sprite",
            ).toEqual([]);
            expectSpriteRows(await monitor.readDisplay(), "after");
            const last = sheet + SHEET_BYTES - 1;
            const [sentinel] = await monitor.readMemory(last, last);
            expect(sentinel, "last byte of the resident sheet").toBe(0xa7);
          } finally {
            await monitor.deleteCheckpoint(enableStore);
            await monitor.deleteCheckpoint(pointerStore);
          }
        });
      });
    },
    120_000,
  );

  it("writes the borrowed block byte once to ordinary RAM without changing its neighbors", async () => {
    const output = 0xc000;
    const source = `module Game;
${PAD}
${SHEET}
function consume(xs: byte[]): void { poke($C000, xs[0]); }
function main(): void {
  pad[0] = 1;
  ${BORROW}
}
`;
    await withLibraryBuild(source, "module Library;", PROFILE, async (artifacts, built) => {
      libraryGlobalAddress(artifacts, source, PAD, PAD_BYTES, "src/game.blend");
      const sheet = libraryGlobalAddress(artifacts, source, SHEET, SHEET_BYTES, "src/game.blend");
      const selector = Math.floor(sheet / BLOCK_BYTES) & 0xff;
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
        await monitor.writeMemory(output - 1, Uint8Array.of(0x91, selector ^ 0xff, 0x6e));
        const store = await monitor.setAccessTracepoint(output, "store");
        try {
          monitor.takeCheckpointHits();
          await stopAt(libraryStartup(artifacts, "startup.restore"));
          expect(monitor.takeCheckpointHits().filter((hit) => hit === store)).toEqual([store]);
          const bytes = await monitor.readMemory(output - 1, output + 1);
          expect([...bytes], "selector and adjacent bytes").toEqual([0x91, selector, 0x6e]);
        } finally {
          await monitor.deleteCheckpoint(store);
        }
      });
    });
  }, 120_000);

  it("reads each borrow's own word length and first byte in call order", async () => {
    const source = `module Game;
${PAD}
${SHEET}
function consume(xs: byte[]): void {
  let count: word = length(xs);
  if (count == 1) {
    pokew($C010, count);
  } else {
    pokew($C012, count);
  }
  poke($C000, xs[0]);
}
function betweenCalls(): void { asm_nop(); }
function main(): void {
  pad[0] = 1;
  ${BORROW}
  betweenCalls();
  let wider: byte[257];
  wider[0] = $E7;
  consume(wider);
}
`;
    await withLibraryBuild(source, "module Library;", PROFILE, async (artifacts, built) => {
      libraryGlobalAddress(artifacts, source, PAD, PAD_BYTES, "src/game.blend");
      const sheet = libraryGlobalAddress(artifacts, source, SHEET, SHEET_BYTES, "src/game.blend");
      const selector = Math.floor(sheet / BLOCK_BYTES) & 0xff;
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
        await monitor.writeMemory(0xc000, Uint8Array.of(selector ^ 0xff));
        await monitor.writeMemory(0xc010, Uint8Array.of(0xa5, 0xa5, 0xa5, 0xa5));
        const valueStore = await monitor.setAccessTracepoint(0xc000, "store");
        const shortLow = await monitor.setAccessTracepoint(0xc010, "store");
        const shortHigh = await monitor.setAccessTracepoint(0xc011, "store");
        const wideLow = await monitor.setAccessTracepoint(0xc012, "store");
        const wideHigh = await monitor.setAccessTracepoint(0xc013, "store");
        const stores = [valueStore, shortLow, shortHigh, wideLow, wideHigh];
        try {
          monitor.takeCheckpointHits();
          // Read the first value before the second call overwrites the output byte.
          await stopAt(libraryEntry(artifacts, "src/game.blend::Game.betweenCalls"));
          expect(monitor.takeCheckpointHits().filter((hit) => stores.includes(hit))).toEqual([
            shortLow,
            shortHigh,
            valueStore,
          ]);
          const firstLengths = await monitor.readMemory(0xc010, 0xc013);
          expect([...firstLengths], "first length and untouched second result").toEqual([
            0x01, 0x00, 0xa5, 0xa5,
          ]);
          expect((await monitor.readMemory(0xc000, 0xc000))[0], "first borrowed byte").toBe(
            selector,
          );

          await stopAt(libraryStartup(artifacts, "startup.restore"));
          expect(monitor.takeCheckpointHits().filter((hit) => stores.includes(hit))).toEqual([
            wideLow,
            wideHigh,
            valueStore,
          ]);
          const bothLengths = await monitor.readMemory(0xc010, 0xc013);
          expect([...bothLengths], "both little-endian lengths").toEqual([0x01, 0x00, 0x01, 0x01]);
          expect((await monitor.readMemory(0xc000, 0xc000))[0], "second borrowed byte").toBe(0xe7);
        } finally {
          for (const store of stores) await monitor.deleteCheckpoint(store);
        }
      });
    });
  }, 120_000);
});
