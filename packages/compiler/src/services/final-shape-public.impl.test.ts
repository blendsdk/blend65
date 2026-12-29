import { describe, expect, it } from "vitest";
import { comparedCost, publicBuild, visibleTrace } from "../../test-support/model-comparison.js";

/** Two functions whose arms begin differently and end the same. */
const source = `module Game;
place(at: $C100) let list: byte[8];
function ready(a: byte, b: byte): boolean { return a == 3 || b == 5; }
function mark(value: byte): void {
  if (value > 9) { poke($C020, 1); poke($C021, value); poke($C022, 7); poke($C023, 8); }
  else { poke($C020, 2); poke($C021, value); poke($C022, 7); poke($C023, 8); }
  poke($C024, 9);
}
function paint(value: byte): void {
  if (value > 9) { list[3] = 1; poke($C025, value); poke($C026, 7); poke($C027, 8); }
  else { list[4] = 2; poke($C025, value); poke($C026, 7); poke($C027, 8); }
}
function main(): void { while (true) {
  let y: byte = peek($C000);
  if (ready(y, peek($C005))) { poke($C016, 1); }
  if (ready(peek($C003), y)) { poke($C017, 1); }
  mark(y); mark(peek($C005)); paint(y); paint(peek($C004));
} }`;

const passes = [
  [0, 0, 0, 3, 200, 5],
  [3, 0, 0, 0, 9, 0],
  [10, 0, 0, 3, 10, 9],
  [255, 0, 0, 5, 0, 10],
  [9, 0, 0, 9, 255, 255],
];

interface Debug {
  readonly optimizations: readonly {
    readonly rule: string;
    readonly sourceSpans: readonly { readonly startByte: number; readonly endByte: number }[];
    readonly outputRangeIndexes: readonly number[];
  }[];
}

describe("a published program with shared ends", () => {
  it("does in `size` what it does without optimization, in fewer bytes and the same time", async () => {
    const [plain, small] = [await publicBuild(source, "none"), await publicBuild(source, "size")];
    expect(small.selected).toMatch(/:shared-ends$/u);
    const trace = visibleTrace(small.prg, passes);
    expect(trace.length).toBeGreaterThan(60);
    expect(trace).toEqual(visibleTrace(plain.prg, passes));
    // The build it was made from stays in the record.
    const before = small.candidates.find(({ id }) =>
      id.endsWith(small.selected.replace(/:shared-ends$/u, "")),
    );
    expect(before?.usedBytes).toBe(264);
    expect(small.cost?.usedBytes).toBe(231);
    // The arm that jumps to the shared code left with a jump before as well.
    expect(small.cost?.pathCycles).toEqual(comparedCost(before)?.pathCycles);
  }, 60_000);

  it("names the source of every copy of the shared code", async () => {
    const { debug } = await publicBuild(source, "size");
    const shared = (debug as unknown as Debug).optimizations.filter(
      ({ rule }) => rule === "shared-end",
    );
    const texts = shared.map(({ sourceSpans }) =>
      sourceSpans.map(({ startByte, endByte }) => source.slice(startByte, endByte)),
    );
    expect(texts).toEqual([
      ["poke($C020, 1)", "poke($C020, 2)"],
      ...["$C021, value", "$C022, 7", "$C023, 8", "$C025, value", "$C026, 7", "$C027, 8"].map(
        (write) => [`poke(${write})`, `poke(${write})`],
      ),
    ]);
    expect(shared.every(({ outputRangeIndexes }) => outputRangeIndexes.length > 0)).toBe(true);
  }, 60_000);

  it.each(["none", "balanced", "speed"] as const)(
    "has none in `%s`",
    async (mode) => {
      const { selected } = await publicBuild(source, mode);
      expect(selected).not.toMatch(/:(?:shared-ends|placed-again)$/u);
    },
    60_000,
  );
});
