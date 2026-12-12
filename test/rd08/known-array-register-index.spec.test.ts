/**
 * A computed unsigned byte index addresses a known byte array directly through
 * Y. Computing a store's value must not lose its independently computed index.
 * Behavior checks use source values, not optimized-versus-reference agreement.
 */
import { describe, expect, it } from "vitest";
import { routineBody } from "../rd04/routine-reader.js";
import { buildProfileSource } from "../rd05/profile-fixture.js";
import { linkedRoutine } from "./call-linkage-support.js";
import { globalAddress } from "./emitted-routine-support.js";
import { evaluate } from "./word-update-support.js";

const target = "c64-pal-prg-kernal-6581";
const optimizing = ["balanced", "size"] as const;
const values = [11, 23, 37, 49, 61, 73, 89, 101];

/** The byte-array operations whose source and destination indices are independent. */
type Operation = "read" | "write" | "copy" | "word-index";

/** A placed array makes page-crossing and neighbouring bytes observable. */
function source(operation: Operation): string {
  const statement = {
    read: "result = data[seed & 7];",
    write: "data[seed & 7] = other;",
    copy: "data[seed & 7] = data[other & 7];",
    "word-index": "result = data[column & 7];",
  }[operation];
  return `module Game;
place(at: $30FB) let before: byte = 165;
place(at: $30FC) let data: byte[8] = [11, 23, 37, 49, 61, 73, 89, 101];
place(at: $3104) let after: byte = 90;
let seed: byte = 7;
let column: word = 65535;
let other: byte = 3;
let result: byte = 0;
function main(): void { ${statement} }
`;
}

/** A fixed const borrow has the same known object at every call site. */
const borrowed = `module Game;
let rows: byte[8];
let seed: byte = 7;
let result: byte = 0;
function row(table: const byte[8], column: word): byte {
  return table[column & 7];
}
function main(): void { result = row(rows, word(seed)); }
`;

describe.each(optimizing)("known-object register indexing in %s mode", (mode) => {
  it("should use the selected mode's sequence for the sole borrowed object", async () => {
    const artifacts = await buildProfileSource(borrowed, target, mode);
    const body = routineBody(artifacts.assembly, "row");
    const shown = body.join("\n");
    const compactRead = [
      expect.stringMatching(/^lda (?:\$[0-9a-f]+|[A-Za-z_][\w]*)$/u),
      "and #$07",
      "tay",
      "lda b65_Game_rows_,y",
      "rts",
    ];
    if (mode === "balanced") {
      const reference = await buildProfileSource(borrowed, target, "none");
      expect(body, shown).toEqual(routineBody(reference.assembly, "row"));
      expect(body, shown).not.toEqual(compactRead);
      return;
    }

    expect(body, shown).toEqual(compactRead);
    const row = linkedRoutine(artifacts, "row");
    expect(row.decoded[0]!.instruction.mode, shown).toMatch(/^(zeroPage|absolute)$/u);
    expect(row.decoded[3]!.instruction.mode, shown).toBe("absoluteIndexed");
    expect(row.decoded[3]!.instruction.address, shown).toBe(globalAddress(row.labels, "rows"));
  }, 180_000);

  it.each(["read", "write", "word-index"] as const)(
    "should deliver the computed index directly for a %s",
    async (operation) => {
      const artifacts = await buildProfileSource(source(operation), target, mode);
      const body = routineBody(artifacts.assembly, "main");
      const shown = body.join("\n");
      const input = operation === "word-index" ? "column" : "seed";
      const window = [
        `lda b65_Game_${input}_`,
        "and #$07",
        "tay",
        ...(operation === "write"
          ? ["lda b65_Game_other_", "sta b65_Game_data_,y"]
          : ["lda b65_Game_data_,y"]),
      ];
      expect(body.slice(0, window.length), shown).toEqual(window);
      expect(
        body.filter((line) => /\([^()]+\),y$/u.test(line)),
        shown,
      ).toEqual([]);
      const main = linkedRoutine(artifacts, "main");
      const access = main.decoded[window.length - 1]!.instruction;
      expect(access.mode, shown).toBe("absoluteIndexed");
      expect(access.address, shown).toBe(0x30fc);
    },
    180_000,
  );

  it("should restore the destination index after computing a different array element", async () => {
    const artifacts = await buildProfileSource(source("copy"), target, mode);
    const body = routineBody(artifacts.assembly, "main");
    const shown = body.join("\n");
    expect(
      body.filter((line) => /\([^()]+\),y$/u.test(line)),
      shown,
    ).toEqual([]);
    const read = body.indexOf("lda b65_Game_data_,y");
    const store = body.indexOf("sta b65_Game_data_,y");
    expect(read, shown).toBeGreaterThanOrEqual(0);
    expect(store, shown).toBeGreaterThan(read);
    expect(
      body.slice(read + 1, store).some((line) => /^(ldy |tay$)/u.test(line)),
      `destination Y is re-established after the source read:\n${shown}`,
    ).toBe(true);
  }, 180_000);

  it.each(["read", "write", "copy", "word-index"] as const)(
    "should preserve every byte and neighbour for all inputs to %s",
    async (operation) => {
      const artifacts = await buildProfileSource(source(operation), target, mode);
      const main = linkedRoutine(artifacts, "main");
      const shown = routineBody(artifacts.assembly, "main").join("\n");
      const data = globalAddress(main.labels, "data");
      expect(data, shown).toBe(0x30fc);
      const input = globalAddress(main.labels, operation === "word-index" ? "column" : "seed");
      const other =
        operation === "write" || operation === "copy"
          ? globalAddress(main.labels, "other")
          : undefined;
      const result =
        operation === "read" || operation === "word-index"
          ? globalAddress(main.labels, "result")
          : undefined;
      for (let seed = 0; seed < 256; seed += 1) {
        // Every destination byte is paired with all eight source elements.
        // A high word byte of $FF also proves that masking discards it.
        const otherInputs = operation === "copy" ? [0, 1, 2, 3, 4, 5, 6, 255] : [213];
        for (const otherValue of otherInputs) {
          const initial = new Map<number, number>([
            [data - 1, 165],
            ...values.map((value, index): [number, number] => [data + index, value]),
            [data + 8, 90],
            [input, seed],
          ]);
          if (operation === "word-index") initial.set(input + 1, 255);
          if (other !== undefined) initial.set(other, otherValue);
          const evaluation = evaluate(main, initial);
          const expected = [...values];
          const writing = operation === "write" || operation === "copy";
          if (writing)
            expected[seed & 7] = operation === "write" ? otherValue : values[otherValue & 7]!;
          const context = `seed ${seed}, other ${otherValue}:\n${shown}`;
          expect(
            Array.from({ length: 10 }, (_, index) => evaluation.memory.get(data - 1 + index)),
            context,
          ).toEqual([165, ...expected, 90]);
          expect(
            evaluation.writes
              .filter(({ address }) => address >= data - 1 && address <= data + 8)
              .map(({ address, value }) => ({ address, value })),
            context,
          ).toEqual(writing ? [{ address: data + (seed & 7), value: expected[seed & 7] }] : []);
          if (result !== undefined)
            expect(evaluation.memory.get(result), context).toBe(values[seed & 7]);
        }
      }
    },
    180_000,
  );
});

describe("unoptimized computed indices retain their canonical forms", () => {
  it("should retain the indirect indexed access for read", async () => {
    const artifacts = await buildProfileSource(source("read"), target, "none");
    const body = routineBody(artifacts.assembly, "main");
    expect(
      body.some((line) => /^lda \([^()]+\),y$/u.test(line)),
      body.join("\n"),
    ).toBe(true);
  }, 180_000);

  it.each(["write", "copy"] as const)(
    "should reload the computed index from its home before the %s store",
    async (operation) => {
      const artifacts = await buildProfileSource(source(operation), target, "none");
      const body = routineBody(artifacts.assembly, "main");
      const shown = body.join("\n");
      expect(
        body.filter((line) => line === "sta b65_Game_data_,y"),
        shown,
      ).toHaveLength(1);
      const masks = body.flatMap((line, position) => (line === "and #$07" ? [position] : []));
      expect(masks.length, `computed index remains:\n${shown}`).toBeGreaterThan(0);
      for (const position of masks)
        expect(body[position + 1], `no direct mask-to-Y transfer:\n${shown}`).not.toBe("tay");

      // The last instruction changing Y before the destination store must load
      // the staged index. Resolve that home numerically so label normalization
      // cannot confuse two different temporary homes.
      const main = linkedRoutine(artifacts, "main");
      const instructions = main.decoded.map(({ instruction }) => instruction);
      const data = globalAddress(main.labels, "data");
      const store = instructions.findIndex(
        (instruction) =>
          instruction.mnemonic === "sta" &&
          instruction.address === data &&
          instruction.index === "y",
      );
      expect(store, shown).toBeGreaterThanOrEqual(0);
      const reload = instructions.findLastIndex(
        (instruction, position) =>
          position < store && ["ldy", "tay", "iny", "dey", "jsr"].includes(instruction.mnemonic),
      );
      expect(reload, `Y is established before the store:\n${shown}`).toBeGreaterThanOrEqual(0);
      const load = instructions[reload]!;
      expect(load.mnemonic, shown).toBe("ldy");
      expect(load.mode, `Y comes from a direct memory home:\n${shown}`).toMatch(
        /^(zeroPage|absolute)$/u,
      );
      expect(load.address, shown).toBeDefined();
      expect(
        instructions
          .slice(0, reload)
          .some(
            (instruction) =>
              instruction.mnemonic === "sta" &&
              instruction.address === load.address &&
              instruction.index === undefined,
          ),
        `the computed index was stored to its reload home:\n${shown}`,
      ).toBe(true);
    },
    180_000,
  );
});
