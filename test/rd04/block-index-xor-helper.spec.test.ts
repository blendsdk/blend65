import { describe, expect, it } from "vitest";
import { buildProfileSource } from "../rd05/profile-fixture.js";
import { libraryGlobalAddress } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const PAD_BYTES = 2400;
const BUFFER_BYTES = 9000;
const BLOCK_BYTES = 64;
const PAD = `let pad: byte[${PAD_BYTES}];`;
const BUFFER = `let buffer: byte[${BUFFER_BYTES}];`;
const FLIP = "function flip(b: byte): byte { return b ^ 1; }";

/** Hold the layout pressure fixed while varying how the byte reaches the VIC. */
function largeBufferProgram(value: string, helper = "", publishFromMain = false): string {
  const receiver = publishFromMain
    ? ""
    : `function publish(b: byte): void { c64.vic.setSpritePointer(0, ${value}); }\n`;
  const publication = publishFromMain
    ? `c64.vic.setSpritePointer(0, ${value});`
    : "publish(lo(&buffer / 64));";
  return `module Game;
${PAD}
${BUFFER}
${helper}
${receiver}function main(): void {
  pad[0] = 1;
  ${publication}
}
`;
}

/** Test the exact fetched interval against bank zero and its character-ROM aperture. */
function expectVisibleBlock(start: number): void {
  const end = start + BLOCK_BYTES;
  expect(start % BLOCK_BYTES, "sprite block alignment").toBe(0);
  expect(start, "first byte in VIC bank zero").toBeGreaterThanOrEqual(0);
  expect(end, "whole block in VIC bank zero").toBeLessThanOrEqual(0x4000);
  expect(end <= 0x1000 || start >= 0x2000, "block is not hidden by character ROM").toBe(true);
}

describe("sprite block selectors restored by XOR across helper calls", () => {
  // The XOR pairs preserve the byte, so they select only the first block, not the whole buffer.
  it.each([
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
    "$form keeps the complete 9,000-byte buffer resident and its first sprite block visible",
    async ({ value, helper, publishFromMain }) => {
      const source = largeBufferProgram(value, helper, publishFromMain);
      const artifacts = await buildProfileSource(source, PROFILE, "none");
      expect(artifacts.memory).toMatchObject({ profileId: PROFILE, acmeReconciled: true });

      // The public source symbol, CPU interval and assembled label must agree on each full object.
      libraryGlobalAddress(artifacts, source, PAD, PAD_BYTES, "src/game.blend");
      const start = libraryGlobalAddress(artifacts, source, BUFFER, BUFFER_BYTES, "src/game.blend");
      expect(start, "start of resident writable RAM").toBeGreaterThanOrEqual(0x0801);
      expect(start + BUFFER_BYTES, "complete buffer in resident writable RAM").toBeLessThanOrEqual(
        0xd000,
      );
      expectVisibleBlock(start);
    },
    120_000,
  );
});
