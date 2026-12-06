import { expect, test } from "vitest";
import { buildProfileSource } from "../rd05/profile-fixture.js";
import { libraryGlobalAddress } from "../rd05/source-library-fixture.js";
import { linkedRoutine } from "../rd08/call-linkage-support.js";
import { evaluate } from "../rd08/word-update-support.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const PAD = "let pad: byte[10000];";
const CHARSET = "let charset: byte[2][2048];";
const VIC_MEMORY = 0xd018;

/** Build the ordinary, unpinned layout and trace the source writes from the linked routine. */
async function observePublications(secondScreenBits: "$10" | "$20") {
  const source = `module Game;
${PAD}
${CHARSET}
function main(): void {
  pad[0] = 1;
  poke($D011,$1B);
  poke($D016,$08);
  poke($D018,$10 | (c64.vic.vicCharsetSelect(&charset[0])+2));
  poke($D018,${secondScreenBits} | (c64.vic.vicCharsetSelect(&charset[0])+2));
}`;
  const artifacts = await buildProfileSource(source, PROFILE);
  const pad = libraryGlobalAddress(artifacts, source, PAD, 10_000, "src/game.blend");
  const charset = libraryGlobalAddress(artifacts, source, CHARSET, 2 * 2048, "src/game.blend");
  const main = linkedRoutine(artifacts, "main");
  const loadStart = artifacts.prg.readUInt16LE(0);
  const loadEnd = loadStart + artifacts.prg.length - 2;
  expect(main.entry).toBeGreaterThanOrEqual(loadStart);
  expect(main.entry).toBeLessThan(loadEnd);

  // Evaluate effects, not a particular load/store sequence or register allocation.
  const writes = evaluate(main, new Map())
    .writes.filter(({ address }) => address === pad || (address >= 0xd000 && address <= 0xd3ff))
    .map(({ address, value }): [number, number] => [address, value]);
  // The upper nibble of each D018 write selects a 1 KiB screen page within the VIC bank.
  const screens = writes
    .filter(([address]) => address === VIC_MEMORY)
    .map(([, value]) => (value >>> 4) * 0x400);
  return { pad, charset, screens, writes };
}

test("keeps both screen pages when the charset step also sets a screen bit", async () => {
  const { pad, charset, screens, writes } = await observePublications("$20");

  // At $3800 the positioned charset field is $0E. Adding two yields $10:
  // $10 | $10 is $10, but $20 | $10 is $30. Keeping only the first screen is not enough.
  expect(screens).toEqual([0x0400, 0x0c00]);
  expect(writes).toEqual([
    [pad, 1],
    [0xd011, 0x1b],
    [0xd016, 0x08],
    [VIC_MEMORY, 0x10],
    [VIC_MEMORY, 0x30],
  ]);
  expect(charset).toBe(0x3800);
});

test("advances the charset when both publications can keep the same screen page", async () => {
  const { pad, charset, screens, writes } = await observePublications("$10");

  // At $2000 the positioned field is $08. Stepping to $0A selects the second
  // charset at $2800 without changing either $0400 screen selection.
  expect(screens).toEqual([0x0400, 0x0400]);
  expect(writes).toEqual([
    [pad, 1],
    [0xd011, 0x1b],
    [0xd016, 0x08],
    [VIC_MEMORY, 0x1a],
    [VIC_MEMORY, 0x1a],
  ]);
  expect(charset).toBe(0x2000);
});
