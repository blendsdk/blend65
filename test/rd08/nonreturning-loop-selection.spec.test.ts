import { expect, it } from "vitest";
import { buildProfileSource } from "../rd05/profile-fixture.js";
import { expectLibraryAccounting, libraryFunctionBytes } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const SOURCE = `module Game;
place(at: $C100) let rows: byte[8];
place(at: $C310) let fill: byte;
function main(): void {
  asm_sei();
  while (true) {
    fill = peek($C300);
    for (let i: word = 0; i < 8; i += 1) { rows[i] = fill; }
    poke($C2E0, peek($C100)); poke($C2E1, peek($C101));
    poke($C2E2, peek($C102)); poke($C2E3, peek($C103));
    poke($C2E4, peek($C104)); poke($C2E5, peek($C105));
    poke($C2E6, peek($C106)); poke($C2E7, peek($C107));
    poke($C2FF, peek($C2FF) + 1);
  }
}
`;

// A finite, cheaper loop body remains comparable even when the program never returns.
it("should select the cheaper steady-state loop in balanced mode", async () => {
  const original = await buildProfileSource(SOURCE, PROFILE, "none");
  const balanced = await buildProfileSource(SOURCE, PROFILE, "balanced");
  expectLibraryAccounting(original);
  expectLibraryAccounting(balanced);
  const name = "src/game.blend::Game.main";
  const originalBytes = libraryFunctionBytes(original, name);
  const selectedBytes = libraryFunctionBytes(balanced, name);
  expect(selectedBytes, "the non-returning body selects an actual code change").not.toEqual(
    originalBytes,
  );
  expect(selectedBytes.length, "register induction removes word-counter work").toBeLessThan(
    originalBytes.length,
  );
  expect(balanced.prg.length).toBeLessThan(original.prg.length);
}, 60_000);
