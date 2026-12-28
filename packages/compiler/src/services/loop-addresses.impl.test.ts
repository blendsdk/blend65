import { describe, expect, it } from "vitest";
import { publicBuild } from "../../test-support/model-comparison.js";
import { runPrg } from "../../test-support/mos6502-model.js";

/**
 * A function called from two places, so that both calls use the same code and the same memory.
 * The arrays have fixed places: every build leaves its results in the same memory.
 */
const program = (body: string, others = "") => `module Game;
struct Point { x: byte; y: word; }
place(at: $C100) let list: byte[600];
place(at: $C400) let rows: word[60];
place(at: $C500) let points: Point[60];
${others}
function work(at: word, value: byte): void { ${body} }
function main(): void {
  work(peek($C0F0), peek($C0F1));
  poke($C5F0, 1);
  work(word(peek($C0F2)) + 100, 9);
}`;

/** A loop from zero with a byte counter. */
const loop = (test: string, body: string, i = "i") =>
  `for (let ${i}: byte = 0; ${test}; ${i} += 1) { ${body} }`;

/** Memory from $C100 to $C5FF after one run on known contents and starts. */
function result(prg: Uint8Array): Uint8Array {
  const preset = Object.fromEntries(
    Array.from({ length: 0x510 }, (_, at) => [0xc0f0 + at, (at * 37 + 11) & 255]),
  );
  return runPrg(prg, 0x080d, preset).memory.slice(0xc100, 0xc600);
}

/** Build an optimized program and check that it leaves the same memory as the build as written. */
async function sameAsWritten(source: string, mode: "size" | "speed" = "size"): Promise<string> {
  const none = await publicBuild(source, "none");
  const { asm, prg, selected } = await publicBuild(source, mode);
  // Every build but this one starts from the simplified program.
  expect(selected).not.toBe("none");
  expect(result(prg)).toEqual(result(none.prg));
  return asm;
}

describe("a loop that forms its addresses beforehand", () => {
  it.each([
    ["two starts in one array", loop("i < 9", "list[at + i] = list[(at & 63) + 200 + i];")],
    [
      "a start that the loop changes",
      `let first: word = at; ${loop("i < 9", "list[first + i] = value; first += 3;")}`,
    ],
    [
      "an index that is needed as a value too",
      loop("i < 9", "list[at + i] = byte((at + i) ^ 3) ^ value;"),
    ],
    [
      "an index that also selects a word, which no pointer of the loop does",
      loop("i < 9", "list[at + i] = value; rows[at + i] = i;"),
    ],
    [
      "both counters in one index, each the other way round",
      loop(
        "i < 8",
        `for (let j: byte = i + 1; j < 8; j += 1) {
          list[word(i) * 8 + j] = i; list[word(j) * 8 + i] = j;
        }`,
      ),
    ],
  ])("should store the same with %s", async (_name, body) => {
    await sameAsWritten(program(body));
  });

  it("should see that a called function changes the start", async () => {
    const others = `let start: word = 0;
function step(by: byte): void { start += by; list[start + 9] = by; }`;
    const body = `start = at; ${loop("i < 6", "list[start + i] = value; step(i); step(2);")}`;
    await sameAsWritten(program(body, others));
  });

  it("should keep its pointer away from a function that it calls", async () => {
    const others = `function fill(first: word, value: byte): void {
  ${loop("k < 4", "list[first + k] = value;", "k")}
}`;
    const calls = "fill(at + 40, i); fill(at + 60, value);";
    const body = loop("i < 6", `list[at + i] = value; ${calls} list[at + i + 20] = i;`);
    await sameAsWritten(program(body, others));
  });

  it("should store a value straight from the accumulator", async () => {
    const asm = await sameAsWritten(program(loop("i < 40", "list[at + i] = value ^ i;")));
    expect(asm).toMatch(/eor[^\n]*\n(?:\s*ldy[^\n]*\n)?\s*sta \(\$\w+\),y/u);
  });

  it("should do without pointers when zero page has no room for them", async () => {
    const body = `mine[value & 127] = value;
  ${loop("i < 7", "list[at + i + 40] = value; list[at + 200 + i] = list[(at & 15) + i];")}`;
    await sameAsWritten(program(body, "zeropage { mine: byte[137]; }"));
  });
});

describe("a loop that scales its counter", () => {
  it.each([
    ["words and fields", loop("i < 50", "rows[i] = at + i; points[i].y = at;")],
    ["a counter times a constant", loop("i <= 31", "list[i * 8 + 3] = value;")],
  ])("should need no pointer for %s", async (_name, body) => {
    expect(await sameAsWritten(program(body))).not.toMatch(/\(\$\w+\),y/u);
  });

  it.each([
    ["the last product does not fit a byte", loop("i <= 32", "list[i * 8] = value;")],
    [
      "the counter changed since its test",
      "let i: byte = 0; while (i < 20) { i += 1; rows[i] = at; }",
    ],
    [
      "the loop's condition has a second part",
      `let i: byte = 0; let sum: byte = value;
      while (i < 20 && sum != 7) { points[i].y += at; list[i * 8 + 3] = sum; sum += i; i += 1; }`,
    ],
  ])("should store the same when %s", async (_name, body) => {
    await sameAsWritten(program(body));
  });
});

/**
 * Two calls that hand over different objects, so that the function reaches its array through a
 * pointer. The sum keeps the memory for temporary values busy between two accesses of one element.
 */
const twice = (parameter: string, element: string, trips: number) => `module Game;
struct Board { size: byte; cells: word[20]; }
place(at: $C100) let bytes: byte[240];
place(at: $C200) let others: byte[240];
place(at: $C300) let rows: word[30];
place(at: $C340) let last: word[30];
place(at: $C380) let boards: Board[2];
function mix(left: byte, right: byte): byte { return left * 3 ^ right; }
function work(${parameter}, value: byte): void {
  let sum: byte = value;
  for (let i: byte = 0; i < ${trips}; i += 1) {
    ${element} = mix(sum, i); sum += mix(i, value); ${element} += sum; sum ^= byte(${element});
  }
  poke($C5F0, sum);
}`;

describe("a scaled counter for an array behind a pointer", () => {
  it.each([
    [
      "bytes, with a product as the index",
      `${twice("into: byte[240]", "into[i * 8 + 3]", 29)}
function main(): void { work(bytes, peek($C0F1)); work(others, 9); }`,
    ],
    [
      "words",
      `${twice("into: word[30]", "into[i]", 30)}
function main(): void { work(rows, peek($C0F1)); work(last, 9); }`,
    ],
    [
      "words in a record",
      `${twice("board: Board", "board.cells[i]", 20)}
function main(): void { work(boards[0], peek($C0F1)); work(boards[1], 9); }`,
    ],
    [
      "words that a function returns",
      `module Game;
place(at: $C300) let rows: word[30];
place(at: $C340) let last: word[30];
function mix(left: byte, right: byte): byte { return left * 3 ^ right; }
function made(value: byte): word[30] {
  let result: word[30]; let sum: byte = value;
  for (let i: byte = 0; i < 30; i += 1) {
    result[i] = mix(sum, i); sum += mix(i, value); result[i] += sum; sum ^= byte(result[i]);
  }
  return result;
}
function main(): void { rows = made(peek($C0F1)); last = made(9); }`,
    ],
  ])("should store the same in %s", async (_name, source) => {
    await sameAsWritten(source);
    await sameAsWritten(source, "speed");
  });
});
