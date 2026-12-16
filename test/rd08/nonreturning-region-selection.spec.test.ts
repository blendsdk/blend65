import { expect, it } from "vitest";
import { buildProfileSource } from "../rd05/profile-fixture.js";
import { expectLibraryAccounting, libraryFunctionBytes } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const MAIN = "src/game.blend::Game.main";

/**
 * Each steady-state iteration contains a finite fill and disjoint raw accesses.
 * The raw addresses are outside the only placed object, at $C100 through $C107.
 * Keep this source identical to the serial runtime witness.
 */
const SOURCE = `module Game;
place(at: $C100) let cells: byte[8];
function main(): void {
  asm_sei();
  while (true) {
    for (let i: word = 0; i < 8; i += 1) { cells[i] = 7; }
    poke($C280, peek($C300));
    poke($C2FF, 1);
  }
}
`;

// A routine need not return for a proved steady-state improvement to be selected.
it("should select a smaller balanced main when size proves a non-returning fill can shrink", async () => {
  const original = await buildProfileSource(SOURCE, PROFILE, "none");
  const size = await buildProfileSource(SOURCE, PROFILE, "size");
  const balanced = await buildProfileSource(SOURCE, PROFILE, "balanced");
  for (const artifacts of [original, size, balanced]) expectLibraryAccounting(artifacts);

  const originalBytes = libraryFunctionBytes(original, MAIN);
  const sizeBytes = libraryFunctionBytes(size, MAIN);
  const balancedBytes = libraryFunctionBytes(balanced, MAIN);
  expect(
    sizeBytes.length,
    "size must demonstrate a genuine candidate for the same main",
  ).toBeLessThan(originalBytes.length);
  expect(balancedBytes, "balanced must not retain the unoptimized main").not.toEqual(originalBytes);
  expect(balancedBytes.length, "the selected main must contain fewer encoded bytes").toBeLessThan(
    originalBytes.length,
  );
  expect(
    balanced.prg.length,
    "the main improvement must also reduce the complete PRG",
  ).toBeLessThan(original.prg.length);
}, 120_000);
