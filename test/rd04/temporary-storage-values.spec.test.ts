import { expect, it } from "vitest";
import { buildProfileSource, profileRecord, profileRecords } from "../rd05/profile-fixture.js";
import type { LibraryArtifacts } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const ROUTINE = "src/game.blend::Game.exercise";
const LEFT = 0xc000;
const RIGHT = 0xc040;
const OUTPUT = 0xc100;
const STEP = 0xc1fd;
const DONE = 0xc1fe;
const COUNTER = 0xc1ff;
const SHAPES = ["word-sum", "byte-across-call", "word-shift-across-call"] as const;
type Shape = (typeof SHAPES)[number];

/** Render fixed addresses so each repetition reads a different, externally seeded input. */
function address(value: number): string {
  return `$${value.toString(16).toUpperCase()}`;
}

/** Return the width of the intermediate whose lifetime is under test. */
function width(shape: Shape): number {
  return shape === "byte-across-call" ? 1 : 2;
}

/**
 * Keep helper bodies identical between builds; only the number of independent steps changes.
 * The marker follows the complete result store, so observation assumes no word-lane order.
 */
function source(shape: Shape, count: 2 | 8): string {
  const statements = Array.from({ length: count }, (_, index) => {
    const input = address(LEFT + width(shape) * index);
    const output = address(OUTPUT + width(shape) * index);
    if (shape === "word-sum")
      return `  sink(peekw(${input}) + peekw(${address(RIGHT + 2 * index)}));`;
    const declaration =
      shape === "byte-across-call"
        ? `let t${index}: byte = peek(${input}) + 1;`
        : `let t${index}: word = peekw(${input}) << 3;`;
    const store = shape === "byte-across-call" ? "poke" : "pokew";
    return `  ${declaration}
  note();
  ${store}(${output}, t${index});
  poke(${address(STEP)}, 1);`;
  }).join("\n");
  const helper =
    shape === "word-sum"
      ? `function sink(v: word): void {
  pokew(${address(OUTPUT)}, v);
  poke(${address(STEP)}, 1);
}`
      : `function note(): void {
  poke(${address(COUNTER)}, peek(${address(COUNTER)}) + 1);
}`;
  return `module Game;
${helper}

function exercise(): void {
${statements}
}

function main(): void {
  exercise();
  poke(${address(DONE)}, 1);
}`;
}

/**
 * Recognize direct function ownership and the public JSON-encoded overlay membership.
 * Malformed overlay evidence is a setup failure, never an empty storage measurement.
 */
function ownsExercise(value: unknown): boolean {
  const owner = profileRecord(value);
  if (owner.kind !== "function") return false;
  if (typeof owner.id !== "string") throw new TypeError("Missing function storage identity");
  if (owner.id === ROUTINE) return true;
  if (!owner.id.startsWith("overlay:")) return false;
  const members: unknown = JSON.parse(owner.id.slice("overlay:".length));
  if (!Array.isArray(members) || !members.every((member) => typeof member === "string"))
    throw new TypeError("Overlay membership must be a JSON array of function identities");
  return members.includes(ROUTINE);
}

/** Sum physical private homes, not compiler reservations or duplicate VIC projections. */
function privateStorage(artifacts: LibraryArtifacts): { bytes: number; zeroPageBytes: number } {
  expect(artifacts.memory).toMatchObject({ profileId: PROFILE, acmeReconciled: true });
  const intervals = profileRecords(artifacts.memory.intervals);
  expect(intervals.some((interval) => interval.addressSpaceId === "cpu16")).toBe(true);
  let bytes = 0;
  let zeroPageBytes = 0;
  for (const interval of intervals) {
    if (
      interval.addressSpaceId !== "cpu16" ||
      interval.mutability !== "mutable" ||
      (interval.kind !== "sfa" && interval.kind !== "zeroPage") ||
      !ownsExercise(interval.owner)
    )
      continue;
    const { size, start, end } = interval;
    if (
      typeof size !== "number" ||
      !Number.isInteger(size) ||
      size <= 0 ||
      typeof start !== "number" ||
      !Number.isInteger(start) ||
      typeof end !== "number" ||
      !Number.isInteger(end) ||
      end - start !== size
    )
      throw new TypeError("Private storage requires a positive integral physical interval");
    bytes += size;
    if (interval.kind === "zeroPage") zeroPageBytes += size;
  }
  return { bytes, zeroPageBytes };
}

for (const shape of SHAPES) {
  // Optimized value handling needs at most two intermediates, regardless of statement count.
  it.each([2, 8] as const)(
    `${shape} bounds private storage for %i repetitions with size optimization`,
    async (count) => {
      const storage = privateStorage(
        await buildProfileSource(source(shape, count), PROFILE, "size"),
      );
      expect
        .soft(storage.bytes, `${shape}, ${count} steps: at most two intermediates`)
        .toBeLessThanOrEqual(2 * width(shape));
      expect
        .soft(storage.zeroPageBytes, `${shape}, ${count} steps: bounded zero-page use`)
        .toBeLessThanOrEqual(2 * width(shape));
    },
    120_000,
  );
}
