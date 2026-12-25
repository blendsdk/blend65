import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCost } from "../../test-support/build-cost-fixture.js";
import * as destinations from "../machine/copy-forward-destinations.js";

/**
 * Records that are not in use at the same time get the same bytes. Each one here is filled from
 * memory, and the cleanup stores every value into the record where it is read, just before the
 * record is built. It marks those stores, so that storage can let the record begin at the first
 * of them. Without the marks storage has to assume that the record is in use from the start of
 * the function, and no two records can share.
 */

/** One record, filled from five consecutive bytes. */
const rect = (name: string, at: number) => {
  const address = (offset: number) => `$${(at + offset).toString(16).toUpperCase()}`;
  return `let ${name}: Rect = { left: peekw(${address(0)}), top: peekw(${address(2)}), colour: peek(${address(4)}) };`;
};
const program = (body: string) => `module Game;
struct Rect { left: word; top: word; colour: byte; }
function work(): void {${body}}
function main(): void { work(); }
`;

const RECORDS = program(`
  ${rect("first", 0xc000)}
  pokew($C100, first.left + first.top);
  poke($C102, first.colour + 1);
  ${rect("second", 0xc005)}
  pokew($C103, second.left - second.top);
  poke($C105, second.colour + 2);
  ${rect("third", 0xc00a)}
  pokew($C106, third.top - third.left);
  poke($C108, third.colour + 3);
`);
const TWO_TOGETHER = program(`
  ${rect("early", 0xc000)}
  pokew($C100, early.left + early.top);
  poke($C102, early.colour + 1);
  ${rect("here", 0xc005)}
  ${rect("there", 0xc00a)}
  pokew($C103, there.left - here.left);
  pokew($C105, there.top - here.top);
  poke($C107, there.colour + here.colour);
  ${rect("late", 0xc00f)}
  pokew($C108, late.left + late.top);
  poke($C10A, late.colour + 4);
`);

/** Resident RAM with shared records. */
const CASES = [
  { name: "three records in turn", source: RECORDS, mode: "size", ram: 319 },
  { name: "three records in turn", source: RECORDS, mode: "speed", ram: 319 },
  { name: "three records in turn", source: RECORDS, mode: "balanced", ram: 903 },
  {
    name: "two records together, one before and one after",
    source: TWO_TOGETHER,
    mode: "size",
    ram: 386,
  },
  {
    name: "two records together, one before and one after",
    source: TWO_TOGETHER,
    mode: "speed",
    ram: 386,
  },
  {
    name: "two records together, one before and one after",
    source: TWO_TOGETHER,
    mode: "balanced",
    ram: 970,
  },
] as const;

/** Bytes both programs save: two of the records of five bytes need no bytes of their own. */
const SAVED = 10;

/** Leave out the marks that storage needs for the shorter life of a record. */
function withoutMarks(): void {
  const { destinationWrites } = destinations;
  vi.spyOn(destinations, "destinationWrites").mockImplementation((proofs, fn) => {
    const result = destinationWrites(proofs, fn);
    const blocks = result.fn.blocks.map((block) => ({
      ...block,
      instructions: block.instructions.map((instruction) => {
        const { earlyWrite, ...unmarked } = instruction;
        return earlyWrite?.shorterOnly === true ? Object.freeze(unmarked) : instruction;
      }),
    }));
    const obligations = result.obligations.filter(({ shorterOnly }) => shorterOnly !== true);
    return { ...result, fn: { ...result.fn, blocks }, obligations };
  });
}

afterEach(() => vi.restoreAllMocks());

describe("records that are filled, used and finished one after another", () => {
  it.each(CASES)(
    "should share their bytes in $mode, with $name",
    async ({ source, mode, ram }) => {
      expect((await buildCost(source, mode)).ram).toBeLessThanOrEqual(ram);
    },
    60_000,
  );

  it.each(CASES)(
    "should not share them in $mode when the early stores are not marked, with $name",
    async ({ source, mode }) => {
      const shared = await buildCost(source, mode);
      withoutMarks();
      const apart = await buildCost(source, mode);
      expect(apart.ram - shared.ram).toBe(SAVED);
    },
    60_000,
  );
});
