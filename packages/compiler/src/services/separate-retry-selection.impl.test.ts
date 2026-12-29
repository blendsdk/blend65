import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildCost } from "../../test-support/build-cost-fixture.js";
import { OPEN_DECISION_REFUSAL } from "./size-retry-admission.js";
import { retryOf } from "./size-selection.js";
import * as selection from "./whole-program-selection.js";
import * as knownValues from "./known-values-candidate.js";
import * as registerValues from "./register-values-candidate.js";

/**
 * A recipe built once more with private values kept apart is an extra build. It may be
 * published when it is better, but the program must never get worse because it is there.
 */

/** A record built and used in one function, beside code that stores through an address. */
const HEAD = `module Game;
struct Rec{x:word;colour:byte;}
let wide:word=500;let tone:byte=3;
struct Cursor{column:byte;row:byte;}
struct Grid{before:byte;cells:byte[200];after:byte;}
place(at:$4000) let grid:Grid;
`;
const RECORD = "let one:Rec={x:wide,colour:tone};wide=one.x+1;tone=one.colour+1;";
const DRAW = `function draw(at:const Cursor,value:byte):void{
grid.cells[word(at.row)*40+word(at.column)]=value;`;

/** The canonical program needs less memory here than every recipe that was built once more. */
const CANONICAL_BEST = `${HEAD}let a:byte=0;let b:byte=0;let sink:byte=0;
function settle():void{sink=b;a=0;}
function derive():void{${RECORD}b=a+1;}
function draw():void{grid.cells[word(a)+word(b)*40]=9;}
function main():void{asm_sei();settle();derive();draw();}`;

/** A later step that starts from the best recipe saves two more bytes. */
const LATER_STEP = `${HEAD}let cursor:Cursor={column:0,row:0};let other:Cursor={column:0,row:0};
${DRAW}${RECORD}}
function main():void{asm_sei();
cursor.column=peek($C100)&7;cursor.row=peek($C101)&3;draw(cursor,1);
other.column=peek($C102)&7;other.row=peek($C103)&3;draw(other,3);}`;

/** The cycles of the recipe that was built once more are unknown, those of the others are not. */
const UNKNOWN_CYCLES = `${HEAD}let cursor:Cursor={column:0,row:0};
${DRAW}}
function setup():void{${RECORD}cursor={column:3,row:2};}
function main():void{asm_sei();setup();draw(cursor,1);}`;

/** The recipe that was built once more is the smallest build. */
const RETRY_BEST = `module Game;struct S{value:word;colour:byte;}
function tick():void{poke($C205,1);poke($C206,2);}
function later():void{let seed:byte=peek($C121);let w:byte=seed+3;poke($C204,peek(peekw($C110)));poke($C20A,w);poke($C20B,w);}
function main():void{tick();let first:S={value:peekw($C300),colour:peek($C302)};
pokew($C200,first.value+1);poke($C202,first.colour+1);later();}`;

const isSeparate = (id: string) => retryOf({ id }) === "separate-reference";

/** Note which builds the decision is made between, before it removes the ones it refuses. */
function watchDecision() {
  const { selectWholeProgram } = selection;
  const seen: { builds: string[]; measuredAgainst: string[]; directId: string }[] = [];
  vi.spyOn(selection, "selectWholeProgram").mockImplementation((input) => {
    const { feasible, sizeBaselineId, sizeWinnerId, directId } = input;
    const measuredAgainst = [sizeBaselineId, sizeWinnerId];
    seen.push({ builds: [...feasible.keys()], measuredAgainst, directId });
    return selectWholeProgram(input);
  });
  return seen;
}

afterEach(() => vi.restoreAllMocks());

describe("a program for which recipes were built once more", () => {
  beforeEach(() => {
    // Keep retry selection visible instead of selecting or publishing a later rebuild.
    vi.spyOn(knownValues, "knownValuesEntrant").mockReturnValue(undefined);
    vi.spyOn(registerValues, "registerValuesBuild").mockReturnValue(undefined);
  });

  it.each(["size", "speed"] as const)(
    "should in %s still be published as the canonical program when that is best",
    async (mode) => {
      const seen = watchDecision();
      const { selected } = await buildCost(CANONICAL_BEST, mode);
      const { builds, directId } = seen[0]!;
      // Without the canonical program there would be nothing else to choose from.
      const optimized = builds.filter((id) => id !== directId);
      expect(optimized.filter((id) => !isSeparate(id))).toHaveLength(1);
      expect(optimized.filter(isSeparate).length).toBeGreaterThan(0);
      expect(selected).toBe("canonical");
    },
    60_000,
  );

  it.each(["size", "speed"] as const)(
    "should in %s not be measured against a recipe that was built once more",
    async (mode) => {
      const seen = watchDecision();
      const { selected } = await buildCost(RETRY_BEST, mode);
      const { builds, measuredAgainst } = seen[0]!;
      // The smallest build is such a recipe and is published, but nothing falls back to it.
      expect(selected).toMatch(/:separate-reference$/u);
      expect(measuredAgainst.filter(isSeparate)).toEqual([]);
      expect(builds).toEqual(expect.arrayContaining(measuredAgainst));
    },
    60_000,
  );

  it.each(["size", "speed"] as const)(
    "should in %s still get the later steps that start from the best recipe",
    async (mode) => {
      const { selected, bytes } = await buildCost(LATER_STEP, mode);
      expect(selected).toMatch(/:separate-reference:known-y$/u);
      // The canonical program, from which those steps cannot start, takes 925 bytes.
      expect(bytes).toBeLessThanOrEqual(923);
    },
    60_000,
  );

  it("should not choose unknown cycles over known ones in speed", async () => {
    const { selected, cycles, refused } = await buildCost(UNKNOWN_CYCLES, "speed");
    const reasons = [...refused].filter(([id]) => id.includes("separate-reference"));
    expect(reasons.map(([, reason]) => reason)).toContainEqual([
      `unknownCost: ${OPEN_DECISION_REFUSAL}`,
    ]);
    expect(selected).toBe("canonical");
    expect(cycles).toBeDefined();
  }, 60_000);
});
