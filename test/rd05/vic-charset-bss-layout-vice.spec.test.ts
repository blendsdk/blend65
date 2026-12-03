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
const PAD_BYTES = 14_500;
const CHARSET_BYTES = 2048;
const PAD = `let pad: byte[${PAD_BYTES}];`;
const CHARSET = `let charset: byte[${CHARSET_BYTES}];`;
const VIC_MEMORY_CONTROL = 0xd018;
const CIA2_PORT_A = 0xdd00;

/** Use glyph 1 at screen column 4, row 2; write two distinct rows and let the display settle. */
function displayProgram(pad: string, charset: string): string {
  const preparePad = pad === "" ? "" : `  pad[0] = $A6;\n  pad[${PAD_BYTES - 1}] = $6D;\n`;
  const firstRow = pad === "" ? "$A6" : "pad[0]";
  return `module Game;
${pad}
${charset}
function waitForFrame(): void {
  while (peek($D012) == $FF) {}
  while (peek($D012) != $FF) {}
}
function main(): void {
${preparePad}  charset[9] = ${firstRow};
  charset[14] = $59;
  poke($D015, 0);
  poke($D011, $1B);
  poke($D016, $08);
  poke($D020, 0);
  poke($D021, 0);
  poke($0454, 1);
  poke($D854, 1);
  poke($D018, $10 | c64.vic.vicCharsetSelect(&charset));
  waitForFrame();
  waitForFrame();
  waitForFrame();
}
`;
}

/** Compare the actual rendered palette indices, not a CPU read of the glyph bytes. */
function expectGlyphRows(display: ViceDisplay): void {
  const column = display.xOffset + 4 * 8;
  const displayPayloadOffset = 21;
  const readRow = (index: number) => {
    // In this PAL capture the inner-display Y origin is one raster line below
    // the glyph-cell top, so subtract one when mapping a glyph row to pixels.
    const y = display.yOffset + 2 * 8 + index - 1;
    const firstPixel = displayPayloadOffset + y * display.width + column;
    return [...display.evidence.subarray(firstPixel, firstPixel + 8)];
  };
  // Include one row above and below the cell to distinguish a misplaced sample
  // from a wrong glyph fetch. Identical glyph rows would hide a vertical offset.
  const neighborhood = Array.from({ length: 10 }, (_, offset) => {
    const index = offset - 1;
    return `${index}: [${readRow(index).join(", ")}]`;
  }).join("; ");
  const rows = [
    { index: 1, pixels: [1, 0, 1, 0, 0, 1, 1, 0] },
    { index: 6, pixels: [0, 1, 0, 1, 1, 0, 0, 1] },
  ];
  for (const { index, pixels } of rows) {
    expect(readRow(index), `glyph row ${index}; cell neighborhood: ${neighborhood}`).toEqual(
      pixels,
    );
  }
}

describe.sequential("VIC fetches character memory from trailing BSS on PAL/6581", () => {
  it.each([
    { name: "automatic charset after a live padding declaration", pad: PAD, charset: CHARSET },
    { name: "automatic charset without the pad", pad: "", charset: CHARSET },
    {
      name: "charset pinned at $2000 with an automatic pad",
      pad: PAD,
      charset: `place(at: $2000) ${CHARSET}`,
    },
    {
      name: "charset pinned at $2000 and pad pinned at $2800",
      pad: `place(at: $2800) ${PAD}`,
      charset: `place(at: $2000) ${CHARSET}`,
    },
  ])(
    "publishes the charset once and displays both glyph rows: $name",
    async ({ pad, charset }) => {
      const source = displayProgram(pad, charset);
      await withLibraryBuild(source, "module Library;", PROFILE, async (artifacts, built) => {
        const glyphs = libraryGlobalAddress(
          artifacts,
          source,
          CHARSET,
          CHARSET_BYTES,
          "src/game.blend",
        );
        const padStart =
          pad === ""
            ? undefined
            : libraryGlobalAddress(artifacts, source, PAD, PAD_BYTES, "src/game.blend");
        await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
          await normalizeDisplayBaseline(monitor);
          await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
          const publication = await monitor.setAccessTracepoint(VIC_MEMORY_CONTROL, "store");
          try {
            monitor.takeCheckpointHits();
            await stopAt(libraryStartup(artifacts, "startup.restore"));
            expect(monitor.takeCheckpointHits().filter((hit) => hit === publication)).toEqual([
              publication,
            ]);
            const [bankPins] = await monitor.readIo(CIA2_PORT_A, CIA2_PORT_A);
            expect(bankPins! & 0x03, "VIC bank zero").toBe(3);
            const [d018] = await monitor.readIo(VIC_MEMORY_CONTROL, VIC_MEMORY_CONTROL);
            // Bit zero is not part of either address field.
            expect((d018! & 0xf0) * 64, "screen address in bank zero").toBe(0x0400);
            expect((d018! & 0x0e) * 1024, "published charset address in bank zero").toBe(glyphs);
            const [row1] = await monitor.readMemory(glyphs + 9, glyphs + 9);
            const [row6] = await monitor.readMemory(glyphs + 14, glyphs + 14);
            expect(row1, "glyph row 1 in CPU RAM").toBe(0xa6);
            expect(row6, "glyph row 6 in CPU RAM").toBe(0x59);
            expectGlyphRows(await monitor.readDisplay());

            if (padStart !== undefined) {
              const last = padStart + PAD_BYTES - 1;
              const [sentinel] = await monitor.readMemory(last, last);
              expect(sentinel, "last byte of the complete pad").toBe(0x6d);
            }
          } finally {
            await monitor.deleteCheckpoint(publication);
          }
        });
      });
    },
    120_000,
  );
});
