import { describe, expect, it } from "vitest";
import { runPrg } from "../../test-support/mos6502-model.js";
import { buildSource, record, records } from "./boing-ball-output-test-support.js";
import type { PublishedArtifacts } from "./boing-ball-output-test-support.js";

/**
 * Startup of a program with `zeropage` variables.
 *
 * The profile lends the program a part of zero page. When `main` returns, startup has to save
 * the old bytes and put them back. When it never returns nobody reads the saves, and every
 * optimized build may leave them out together with the restoration.
 */

const TARGET = "c64-pal-prg-kernal-6581";
const ENTRY = 0x080d;
/** Ordinary RAM that shows what the program computes. */
const RESULT = 0xc800;
/** The bytes of BASIC that this profile lends. $02 is lent as well, but it belongs to nobody. */
const LENT = Array.from({ length: 0x8f - 0x03 + 1 }, (_, index) => 0x03 + index);
/** A recognizable old value for every lent byte. */
const old = (address: number) => address ^ 0x5a;
const OLD_BYTES = Object.fromEntries(LENT.map((address) => [address, old(address)]));

/**
 * A sprite placed through the library next to a plain `poke`: for this mix the compiler proves
 * that the selected startup does the same as the original one.
 */
const program = (body: string) => `module Game;
const ART: byte[64] = [$FF; 0];
zeropage { lives: byte = 3; colour: byte = 9; }
function step(): void {
  lives = lives + 1; colour = colour + lives;
  c64.vic.setSpritePosition(0, 24 + word(lives), colour);
  c64.vic.setSpritePointer(0, c64.vic.vicSpriteBlock(&ART));
  poke($C800, colour);
}
function main(): void {
  ${body}
}`;
/** The values the step writes, worked out from the source: 9 + 4, then + 5, + 6 and so on. */
const COLOURS = [13, 18, 24, 31, 39];

/** Linked CPU intervals of a build. */
const intervals = ({ memory }: PublishedArtifacts) =>
  records(memory.intervals).filter(({ addressSpaceId }) => addressSpaceId === "cpu16");
const ids = (built: PublishedArtifacts) => intervals(built).map(({ id }) => String(id));

/** Addresses of the two variables. */
function variables(built: PublishedArtifacts): readonly number[] {
  const found = intervals(built).filter(
    ({ id, start }) => /^global\./u.test(String(id)) && Number(start) < 0x100,
  );
  expect(found, "both variables in zero page").toHaveLength(2);
  return found.map(({ start }) => Number(start));
}

/** Every reason why a candidate of the whole-program decision was refused. */
const refusals = ({ costs }: PublishedArtifacts) =>
  records(costs.decisions)
    .flatMap(({ candidates }) => records(candidates))
    .map(({ feasibility }) => record(feasibility))
    .flatMap(({ kind, reasons }) =>
      kind === "feasible" ? [] : records(reasons).map(({ detail }) => String(detail)),
    );

describe.each(["size", "speed"] as const)("zero-page variables in %s", (optimization) => {
  it("start without saves when main never returns", async () => {
    const built = await buildSource(
      program("step(); while (true) { step(); }"),
      TARGET,
      optimization,
    );
    expect(refusals(built)).not.toContain("The selected program changes the executed C64 startup");
    expect(ids(built)).not.toContain("platform.startup-state");
    expect(ids(built)).not.toContain("code.startup.restore");

    const homes = variables(built);
    const first = new Map<number, string>();
    const results: number[] = [];
    runPrg(built.prg, ENTRY, OLD_BYTES, undefined, {
      until: 2_000,
      read: (address) => {
        if (!first.has(address)) first.set(address, "read");
        return undefined;
      },
      write: (address, value) => {
        if (!first.has(address)) first.set(address, "write");
        if (address === RESULT) results.push(value);
      },
    });
    expect(results.slice(0, COLOURS.length)).toEqual(COLOURS);
    // Nothing looks at the old value of a byte the program takes over.
    expect(homes.map((address) => first.get(address))).toEqual(["write", "write"]);
  });

  it("put the old bytes back when main returns", async () => {
    const built = await buildSource(program("step(); step();"), TARGET, optimization);
    expect(ids(built)).toContain("platform.startup-state");
    const homes = variables(built);
    const { memory, writes } = runPrg(built.prg, ENTRY, OLD_BYTES);
    expect(memory[RESULT]).toBe(COLOURS[1]);
    for (const address of homes) expect(writes.get(address), "used").toBeGreaterThan(1);
    expect(LENT.filter((address) => memory[address] !== old(address))).toEqual([]);
  });
});
