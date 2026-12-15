import { expect, it } from "vitest";
import { buildProfileSource } from "../rd05/profile-fixture.js";
import { expectLibraryAccounting, libraryFunctionBytes } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const CLEAN = "src/game.blend::Game.clean";
const BLOCKED = "src/game.blend::Game.blocked";

/**
 * Keep the independent routine and its source position identical in both inputs.
 * The second loop observes an address supplied at run time, so a proof cannot
 * assume that its raw read misses storage changed by a proposed loop rewrite.
 */
function source(rawObservation: boolean): string {
  return `module Game;
place(at: $C100) let left: byte[8];
place(at: $C110) let right: byte[8];
export function clean(): void {
  for (let i: word = 0; i < 8; i += 1) { left[i] = 7; }
}
export function blocked(): void {
  for (let j: word = 0; j < 8; j += 1) {
    right[j] = 9;
    ${rawObservation ? "poke($C280, peek(peekw($C2F0)));" : ""}
  }
}
function main(): void {
  clean(); blocked(); clean(); blocked(); poke($C2FF, 1);
}
`;
}

// An unavailable proof in one body must not discard an independent body's size win.
it("should retain the independent routine's improvement beside a runtime raw observation", async () => {
  const control = await buildProfileSource(source(false), PROFILE, "size");
  const original = await buildProfileSource(source(true), PROFILE, "none");
  const mixed = await buildProfileSource(source(true), PROFILE, "size");
  for (const artifacts of [control, original, mixed]) expectLibraryAccounting(artifacts);

  const controlBytes = libraryFunctionBytes(control, CLEAN);
  const originalBytes = libraryFunctionBytes(original, CLEAN);
  const mixedBytes = libraryFunctionBytes(mixed, CLEAN);
  expect(controlBytes.length, "the control contains a genuine independent size win").toBeLessThan(
    originalBytes.length,
  );
  // Compare encoded lengths: absolute operands may relocate between complete programs.
  expect(mixedBytes.length, "the independent routine retains its isolated encoded size").toBe(
    controlBytes.length,
  );
  expect(mixedBytes.length).toBeLessThan(originalBytes.length);
  expect(
    libraryFunctionBytes(mixed, BLOCKED).length,
    "the observing body is still emitted",
  ).toBeGreaterThan(0);
  expect(
    mixed.prg.length,
    "the complete program is smaller than with both improvements off",
  ).toBeLessThan(original.prg.length);
}, 120_000);
