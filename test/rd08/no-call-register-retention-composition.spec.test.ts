import { beforeAll, describe, expect, it } from "vitest";
import { buildProfileSource } from "../rd05/profile-fixture.js";
import { builtAs } from "../rd05/selection-evidence.js";

/** Keep the loops and declarations fixed when switching between indexed reads and writes. */
function sourceWithAccess(access: string): string {
  return `module Game;
place(at: $3400) let answers: byte[80] = [; 0];
let input: byte = 4;
let stop: byte = 0;
let result: byte = 0;
let data: byte[256];

function touch(): void {
  stop += 1;
}

function main(): void {
  let sum: byte = 0;
  let count: byte = 0;
  for (let ordinal: word = 0; ordinal < 8; ordinal += 1) {
    answers[ordinal + 2] = byte(ordinal);
    sum += byte(ordinal);
    count += 1;
  }
  answers[0] = sum;
  answers[1] = count;
  let output: byte = 10;
  for (let column: word = 0; column < 8; column += 1) {
    for (let other: word = column + 1; other < 8; other += 1) {
      answers[output] = byte(column);
      output += 1;
      answers[output] = byte(other);
      output += 1;
    }
  }
  answers[66] = output;
  let index: byte = input >> 3;
  ${access}
}
`;
}

/**
 * Find the indexed access to the named array. Walk back within its instruction
 * block only, stopping at a label or directive rather than entering other code.
 */
function tailAccess(assembly: string, opcode: "lda" | "sta") {
  const lines = assembly
    .split("\n")
    .map((line) =>
      line
        .replace(/;.*$/u, "")
        .trim()
        .replace(/^([a-z]{3})(?:\+[12])?\s+/u, "$1 "),
    )
    .filter((line) => line !== "");
  const namedAccess = new RegExp(`^${opcode} b65_Game_data_\\w+\\s*,\\s*[xy]$`, "u");
  const access = lines.findLastIndex((line) => namedAccess.test(line));
  expect(access, `expected a directly indexed ${opcode} of Game.data`).toBeGreaterThanOrEqual(0);
  expect(lines[access], "the tail indexes data with Y").toMatch(/,\s*y$/u);

  let start = access;
  while (start > 0 && /^[a-z]{3}(?:\s|$)/u.test(lines[start - 1]!)) {
    start -= 1;
  }
  return { body: lines.slice(start, access + 1), use: access - start };
}

/** Locate the store of the declared index and the last instruction to set Y before use. */
function indexFlow(body: readonly string[], use: number) {
  const beforeAccess = body.slice(0, use);
  const store = beforeAccess.findLastIndex((instruction) => /^sta [^,]+$/u.test(instruction));
  expect(store, "the private index store remains").toBeGreaterThanOrEqual(0);
  const defineY = beforeAccess.findLastIndex((instruction) =>
    /^(?:ldy|tay|iny|dey)(?:\s|$)/u.test(instruction),
  );
  expect(defineY, "Y has a definition before the indexed access").toBeGreaterThanOrEqual(0);
  const indexLifetime = body.slice(Math.min(store, defineY) + 1, use);
  expect(indexLifetime, "there is no call between saving and using the index").not.toContainEqual(
    expect.stringMatching(/^jsr /u),
  );
  return { store, defineY };
}

describe.each([
  { access: "read", statement: "result = data[index];", opcode: "lda" },
  { access: "write", statement: "data[index] = 42;", opcode: "sta" },
] as const)("loop selection with a no-call indexed $access", ({ statement, opcode }) => {
  const source = sourceWithAccess(statement);
  let size: Awaited<ReturnType<typeof buildProfileSource>>;

  beforeAll(async () => {
    size = await buildProfileSource(source, "c64-pal-prg-kernal-6581", "size");
  });

  it("selects the full closed low-byte loop construction", () => {
    expect(size.costs.decisions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          selectedCandidateId: expect.stringMatching(builtAs("closed:low-byte:full")),
        }),
      ]),
    );
  });

  it("feeds the array access from TAY", () => {
    const { body, use } = tailAccess(size.assembly, opcode);
    const defineY = body.findLastIndex(
      (line, at) => at < use && /^(?:ldy|tay|iny|dey)\b/u.test(line),
    );
    expect(body[defineY], "last definition of the Y used by the array access").toBe("tay");

    // The index goes straight from its calculation to Y. Its own store may stand between them, or be
    // gone, because nothing reads the index again.
    const start = body.findLastIndex(
      (line, at) => at < use && line.startsWith("lda b65_Game_input_"),
    );
    expect(start).toBeGreaterThanOrEqual(0);
    const calculation = body.slice(start + 1, defineY).filter((line) => !/^sta \$/u.test(line));
    expect(calculation, "the transfer consumes the index").toEqual(["lsr", "lsr", "lsr"]);
  });

  it("reloads Y from the stored index with optimization disabled", async () => {
    const none = await buildProfileSource(source, "c64-pal-prg-kernal-6581", "none");
    const { body, use } = tailAccess(none.assembly, opcode);
    const { store, defineY } = indexFlow(body, use);
    expect(defineY, "the reload follows the index store").toBeGreaterThan(store);
    expect(body[defineY]).toBe(`ldy ${body[store]!.slice("sta ".length)}`);
  });
});
