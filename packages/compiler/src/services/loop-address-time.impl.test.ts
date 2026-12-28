import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { simplifySemanticProgram } from "../semantic/simplify.js";
import { closeWholeProgram } from "../semantic/whole-program.js";
import { cycleWriteAssumptions } from "./entry-cycle-assumptions.js";
import { deriveProgramPathCycles } from "./entry-path-cycles.js";
import { closeCanonicalReference, closeCanonicalStorage } from "./size-selection.js";

/** The index is not proved, so this store can leave its array. */
const OPEN = "list[a] = a";
/** Homes of the two things a loop prepares. */
const SCALED = /:retained-value:.*:offset:\d+$/u;
const POINTER = /:aggregate-address:loop:/u;

/** Lower and place a program whose loops prepared their addresses; `trip` runs after the open store. */
function placed(trip: string, after = "") {
  const source = `module Game;
place(at: $4000) let list: byte[40];
place(at: $5000) let field: byte[600];
place(at: $5300) let grid: byte[8];
function main(): void {
  let a: byte = peek($C100);
  let b: byte = peek($C102);
  let at: word = word(b) * 2;
  asm_sei();
  for (let i: byte = 0; i < 10; i += 1) { ${OPEN}; ${trip} }
  ${after}
  while (true) { poke($C113, 1); }
}`;
  const { checked } = effectFixture(source, "none", false);
  const { interrupts, storage } = checked.profile;
  const simpler = simplifySemanticProgram({ ...checked.program.semantic, boundsChecked: false });
  const closed = closeWholeProgram(simpler, interrupts, storage, true);
  if (closed.kind !== "complete") throw new Error("The program does not close");
  const lowered = closeCanonicalStorage({ ...checked, program: closed.program });
  if (lowered.kind !== "complete") throw new Error("The program has no storage");
  const reference = closeCanonicalReference(lowered.value);
  if (reference.kind !== "feasible") throw new Error("The program has no layout");
  return { program: reference.shared.layout.program, source };
}

/** Stores named in the published time when one home lies right behind the array, or where it is. */
function named({ program, source }: ReturnType<typeof placed>, home: RegExp, behind: boolean) {
  const storage = program.cycleStorage!;
  expect(storage.homes.filter(({ requestId }) => home.test(requestId))).toHaveLength(1);
  const homes = storage.homes.map((one) =>
    behind && home.test(one.requestId) ? { ...one, address: 0x4028 } : one,
  );
  const moved = { ...program, cycleStorage: { ...storage, homes } };
  expect(deriveProgramPathCycles(moved).some(({ cycles }) => cycles.kind !== "unknown")).toBe(true);
  return cycleWriteAssumptions(moved)
    .flatMap(({ sourceSites }) => sourceSites)
    .map(({ startByte, endByte }) => Buffer.from(source).subarray(startByte, endByte).toString());
}

describe("a store that can hit what a loop prepared", () => {
  it.each([
    ["the scaled counter of another store", SCALED, "field[i * 8] = 7;", ""],
    ["the scaled counter behind an index", SCALED, "b = field[i * 8];", "grid[b & 7] = 1;"],
    ["a saved address", POINTER, "poke($C110, field[at + i]);", ""],
  ])("should be named in the published time for %s", (_name, home, trip, after) => {
    const program = placed(trip, after);
    // Nothing else that steers the program is within reach of the array.
    expect(named(program, home, false)).toEqual([]);
    expect(named(program, home, true)).toEqual([OPEN]);
  });

  it("should not be named for a scaled counter that only selects data to read", () => {
    expect(named(placed("poke($C110, field[i * 8]);"), SCALED, true)).toEqual([]);
  });
});
