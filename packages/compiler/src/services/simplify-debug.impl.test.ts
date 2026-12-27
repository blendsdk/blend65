import { describe, expect, it } from "vitest";
import { publicBuild } from "../../test-support/model-comparison.js";

const source = `module Game;
let list: byte[400];
function main(): void { while (true) {
  let row: word = peekw($C000);
  pokew($C010, row * 40 + 1);
  pokew($C012, row * 40 + 2);
  poke($C014, list[row + 5]);
  poke($C015, list[row + next()]);
  list[row + 6] = next();
  pokew($C016, row + 3);
} }
function next(): byte { return peek($C002); }`;

type Span = { readonly startByte: number; readonly endByte: number };
interface Debug {
  readonly ranges: readonly {
    readonly machine: { readonly start: number; readonly end: number };
    readonly origin: { readonly span?: Span };
  }[];
  readonly symbols: readonly {
    readonly kind: string;
    readonly name: string;
    readonly origin: { readonly span?: Span };
    readonly locationIndexes: readonly number[];
  }[];
  readonly locations: readonly {
    readonly liveRangeIndexes: readonly number[];
    readonly availability: { readonly kind: string; readonly pieces?: readonly Piece[] };
  }[];
}
interface Piece {
  readonly machine?: { readonly start: number; readonly end: number };
}

/** Source text of a published span. */
const textOf = (span: Span | undefined) =>
  span === undefined ? "" : source.slice(span.startByte, span.endByte);

describe("debug evidence of a simplified program", () => {
  it.each(["size", "speed"] as const)(
    "should say in %s that a value is gone, where its expression runs",
    async (mode) => {
      const debug = (await publicBuild(source, mode)).debug as unknown as Debug;
      const gone = debug.symbols.filter((symbol) =>
        symbol.locationIndexes.some(
          (index) => debug.locations[index]!.availability.kind === "optimizedAway",
        ),
      );
      const names = gone.map(({ origin }) => textOf(origin.span)).sort();
      // The second product, and the index sums that went into the address.
      expect(names).toEqual(expect.arrayContaining(["row * 40", "row + 5", "row + 6"]));
      expect(names.filter((name) => name === "row * 40").length).toBe(1);
      expect(names).not.toContain("row * 40 + 1");
      for (const symbol of gone)
        for (const index of symbol.locationIndexes) {
          const { liveRangeIndexes, availability } = debug.locations[index]!;
          // No address is claimed, and the place is the statement the value came from.
          expect(availability.pieces).toBeUndefined();
          expect(liveRangeIndexes.length).toBeGreaterThan(0);
          const around = liveRangeIndexes.map((one) => textOf(debug.ranges[one]!.origin.span));
          const name = textOf(symbol.origin.span);
          expect(around.some((text) => text.includes(name) || name.includes(text))).toBe(true);
        }
    },
  );

  it.each(["size", "speed"] as const)(
    "should claim a home in %s only for a value that is really stored there",
    async (mode) => {
      const { debug, prg } = await publicBuild(source, mode);
      const { symbols, locations } = debug as unknown as Debug;
      /** Whether some instruction in the program writes this address. */
      const written = (address: number) =>
        prg.some(
          (opcode, at) =>
            ([0x85, 0x86, 0x84].includes(opcode) && prg[at + 1] === address) ||
            ([0x8d, 0x8e, 0x8c].includes(opcode) &&
              (prg[at + 1] ?? 0) + (prg[at + 2] ?? 0) * 256 === address),
        );
      for (const { kind, name, locationIndexes } of symbols)
        if (kind === "temporary")
          for (const index of locationIndexes)
            for (const { machine } of locations[index]!.availability.pieces ?? [])
              if (machine !== undefined)
                expect([name, written(machine.start)]).toEqual([name, true]);
    },
  );

  it.each(["none", "size", "speed"] as const)(
    "should point from each output back to its own statement in %s",
    async (mode) => {
      const { debug, prg } = await publicBuild(source, mode);
      const origin = prg[0]! + prg[1]! * 256;
      for (const [address, statement] of [
        [0xc010, "pokew($C010, row * 40 + 1)"],
        [0xc012, "pokew($C012, row * 40 + 2)"],
        [0xc014, "poke($C014, list[row + 5])"],
        [0xc015, "poke($C015, list[row + next()])"],
        [0xc016, "pokew($C016, row + 3)"],
      ] as const) {
        const at = prg.findIndex(
          (opcode, index) =>
            [0x8d, 0x8e, 0x8c].includes(opcode) &&
            prg[index + 1] === (address & 255) &&
            prg[index + 2] === address >> 8,
        );
        expect([statement, at > 0]).toEqual([statement, true]);
        const pc = origin + at - 2;
        const covering = (debug as unknown as Debug).ranges.filter(
          ({ machine }) => machine.start <= pc && pc < machine.end,
        );
        expect(covering.map((range) => textOf(range.origin.span))).toEqual([statement]);
      }
    },
  );
});
