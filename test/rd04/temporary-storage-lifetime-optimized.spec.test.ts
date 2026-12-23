import { describe, expect, it } from "vitest";
import { buildProfileSource, profileRecord, profileRecords } from "../rd05/profile-fixture.js";
import type { LibraryArtifacts } from "../rd05/source-library-fixture.js";

/**
 * Repeating an independent step must not grow private storage. Each step's
 * intermediate is finished before the next step starts, so the values alive
 * at any moment are the same for two repetitions and for eight: one step's
 * intermediate plus whatever the helper needs. Every repetition can reuse
 * the homes the first one used, in zero page and in RAM alike, so neither
 * kind of storage, nor their total, may be larger with eight repetitions
 * than with two. This holds for every goal, because no goal weighs one
 * repetition more than another: each is the same code on different inputs.
 *
 * The three shapes are a word sum passed to a helper, a byte kept across a
 * call, and a shifted word kept across a call.
 */

const PROFILE = "c64-pal-prg-kernal-8580";
const LEFT = 0xc000;
const RIGHT = 0xc040;
const OUTPUT = 0xc100;
const STEP = 0xc1fd;
const DONE = 0xc1fe;
const COUNTER = 0xc1ff;
const SHAPES = ["word-sum", "byte-across-call", "word-shift-across-call"] as const;
const OPTIMIZED = ["size", "speed", "balanced"] as const;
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

interface Storage {
  readonly zeroPage: number;
  readonly ram: number;
  readonly total: number;
}

/**
 * True when the storage belongs to a function of the program itself, either
 * directly or as a shared block that one of its functions is a member of.
 */
function ownedByProgram(value: unknown): boolean {
  const owner = profileRecord(value);
  if (owner.kind !== "function") return false;
  if (typeof owner.id !== "string") throw new TypeError("Missing function storage identity");
  if (!owner.id.startsWith("overlay:")) return owner.id.startsWith("src/game.blend::");
  const members: unknown = JSON.parse(owner.id.slice("overlay:".length));
  if (!Array.isArray(members) || !members.every((member) => typeof member === "string"))
    throw new TypeError("Overlay membership must be a JSON array of function identities");
  return members.some((member) => member.startsWith("src/game.blend::"));
}

/**
 * Count private bytes of the whole program once per address. The helper's
 * storage is the same in both builds, and a step folded into `main` is still
 * counted, so the comparison does not depend on which function holds a step.
 */
function privateStorage(artifacts: LibraryArtifacts): Storage {
  expect(artifacts.memory).toMatchObject({ profileId: PROFILE, acmeReconciled: true });
  const zeroPage = new Set<number>();
  const ram = new Set<number>();
  for (const interval of profileRecords(artifacts.memory.intervals)) {
    if (
      interval.addressSpaceId !== "cpu16" ||
      interval.mutability !== "mutable" ||
      (interval.kind !== "sfa" && interval.kind !== "zeroPage") ||
      !ownedByProgram(interval.owner)
    )
      continue;
    const { start, end, size } = interval;
    if (
      typeof start !== "number" ||
      typeof end !== "number" ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      end - start !== size ||
      end <= start
    )
      throw new TypeError("Private storage requires a positive integral interval");
    for (let at = start; at < end; at += 1) (interval.kind === "zeroPage" ? zeroPage : ram).add(at);
  }
  return { zeroPage: zeroPage.size, ram: ram.size, total: zeroPage.size + ram.size };
}

describe("repeated steps in optimized builds", () => {
  for (const shape of SHAPES) {
    it.each(OPTIMIZED)(
      `should keep ${shape} private storage from growing between two and eight repetitions in %s`,
      async (optimization) => {
        const [reference, small, large] = await Promise.all([
          buildProfileSource(source(shape, 2), PROFILE, "none").then(privateStorage),
          buildProfileSource(source(shape, 2), PROFILE, optimization).then(privateStorage),
          buildProfileSource(source(shape, 8), PROFILE, optimization).then(privateStorage),
        ]);
        const report = `eight ${JSON.stringify(large)} against two ${JSON.stringify(small)}`;
        // Without optimization each step keeps its value or helper argument in
        // memory, so an empty count there means the storage evidence was not read.
        expect(reference.total, "unoptimized private storage is counted").toBeGreaterThan(0);
        expect.soft(large.zeroPage, `zero page: ${report}`).toBeLessThanOrEqual(small.zeroPage);
        expect.soft(large.ram, `RAM: ${report}`).toBeLessThanOrEqual(small.ram);
        expect(large.total, `total: ${report}`).toBeLessThanOrEqual(small.total);
      },
      120_000,
    );
  }
});
