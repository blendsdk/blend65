import { expect, it } from "vitest";
import { buildProfileSource } from "./profile-fixture.js";
import { expectLibraryAccounting, libraryFunctionBytes } from "./source-library-fixture.js";

const source = `module Game;
place(at: $3300) let guard: boolean;
place(at: $3200) let result: boolean;

function chain(): boolean {
    return guard && (peek($3301) == 29) && (peek($3302) == 20);
}

function main(): void {
    while (true) { result = chain(); }
}`;

it("returns a guarded comparison chain within the complete expert size bound", async () => {
  const artifacts = await buildProfileSource(source, "c64-pal-prg-kernal-6581", "size");
  expect(artifacts.memory).toMatchObject({
    profileId: "c64-pal-prg-kernal-6581",
    acmeReconciled: true,
  });
  expectLibraryAccounting(artifacts);

  // Expert NMOS 6510: LDA guard / BEQ false; LDA column / CMP #29 / BNE false;
  // LDA feet / CMP #20 / BNE false; LDA #1 / RTS; false: LDA #0 / RTS.
  // Charge both returns: 3 absolute loads, 2 compares, 3 branches, 2 result loads, 2 RTS.
  const expertBytes = 3 * 3 + 2 * 2 + 3 * 2 + 2 * 2 + 2;
  const bytes = libraryFunctionBytes(artifacts, "src/game.blend::Game.chain");
  expect(bytes.length).toBeLessThanOrEqual(expertBytes);
}, 60_000);
