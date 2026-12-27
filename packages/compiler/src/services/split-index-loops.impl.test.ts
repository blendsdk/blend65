import { beforeAll, describe, expect, it, vi } from "vitest";
import { publicBuild } from "../../test-support/model-comparison.js";
import { runPrg } from "../../test-support/mos6502-model.js";
import { matchLowByteOccurrences } from "./size-observer-low-byte-occurrences.js";

type Check = Parameters<typeof matchLowByteOccurrences>;

/** Every check of a byte counter that the builds in this file did, with its answer. */
const checks: { readonly input: Check; readonly answer: unknown }[] = [];

vi.mock("./size-observer-low-byte-occurrences.js", async (original) => {
  const real = await original<typeof import("./size-observer-low-byte-occurrences.js")>();
  return {
    ...real,
    matchLowByteOccurrences: (...input: Check) => {
      const answer = real.matchLowByteOccurrences(...input);
      checks.push({ input, answer });
      return answer;
    },
  };
});

/** Arrays at fixed places, so that every build leaves its results in the same memory. */
const program = (main: string, others = "") => `module Game;
place(at: $C100) let list: byte[400];
place(at: $C400) let rows: word[40];
place(at: $C500) let results: byte[2];
place(at: $C510) let low: byte[40];
${others}
function main(): void { ${main} }`;

/** Fill an array, and add up what is in it. */
const loop = (body: string, bound = 200) =>
  program(`let sum: byte = 0;
  for (let i: word = 0; i < ${bound}; i += 1) { ${body} }
  results[0] = sum;`);

const PLACES = ["main", "a function called from two places"] as const;

/** Every pair of two word counters: the loops that a byte counter can replace. */
function pairs(body: string, place: (typeof PLACES)[number], outer = "") {
  const loops = `for (let i: word = 0; i < 8; i += 1) {
    ${outer}
    for (let j: word = i + 1; j < 8; j += 1) { ${body} }
  }`;
  return place === "main"
    ? program(`${loops} results[0] = 1;`)
    : program(
        "work(); results[0] = 1; work();",
        `function work(): void { ${loops} poke($C5F0, 3); }`,
      );
}

/** Memory from $C100 to $C5FF after one run on known contents. */
function result(prg: Uint8Array): Uint8Array {
  const preset = Object.fromEntries(
    Array.from({ length: 0x500 }, (_, at) => [0xc100 + at, (at * 37 + 11) & 255]),
  );
  return runPrg(prg, 0x080d, preset).memory.slice(0xc100, 0xc600);
}

describe("a loop counter with a constant in the index", () => {
  it.each([
    ["read", "sum += list[i + 2];", "lda"],
    ["written", "list[i + 2] = byte(i);", "sta"],
  ])("should need no pointer when the element is %s", async (_name, body, opcode) => {
    const none = await publicBuild(loop(body), "none");
    for (const mode of ["size", "speed"] as const) {
      const { asm, prg } = await publicBuild(loop(body), mode);
      // The bound of the counter alone has to be known, not only that of the sum.
      expect(asm).toMatch(new RegExp(`${opcode}\\S* b65_Game_list_\\w+ \\+ \\$0002,y`, "u"));
      expect(asm).not.toMatch(/\(\$\w+\),y/u);
      expect(result(prg)).toEqual(result(none.prg));
    }
  });

  it("should keep the pointer when the counter does not fit a byte", async () => {
    const source = loop("sum += list[i + 2];", 300);
    const { asm, prg } = await publicBuild(source, "size");
    expect(asm).toMatch(/lda \(\$\w+\),y/u);
    expect(result(prg)).toEqual(result((await publicBuild(source, "none")).prg));
  });

  it.each([
    ["main", "one counter twice", "rows[i + 2] = i; rows[j + 9] = j;"],
    ...PLACES.flatMap((place) => [
      [place, "the high bytes of two counters", "rows[i + 2] = j; rows[j + 9] = i;"] as const,
      [
        place,
        "bytes, on a page boundary",
        "list[i + 2] = byte(j); list[j + 9] = byte(i);",
      ] as const,
      [place, "bytes, inside a page", "low[i + 2] = byte(j); low[j + 9] = byte(i);"] as const,
    ]),
  ] as const)(
    "should count in one byte in %s when a store reads %s",
    async (place, _name, body) => {
      const source = pairs(body, place);
      const { prg, selected } = await publicBuild(source, "size");
      expect(selected).toMatch(/^closed:low-byte:/u);
      expect(result(prg)).toEqual(result((await publicBuild(source, "none")).prg));
    },
  );

  it("should count in one byte where the word counter was known to fit one as well", async () => {
    // The limit of the outer counter is known before its inner loop starts, not after that.
    const source = pairs("low[i + 2] = byte(j);", "main", "low[i + 20] = byte(i);");
    const { prg, selected } = await publicBuild(source, "size");
    expect(selected).toMatch(/^closed:low-byte:/u);
    expect(result(prg)).toEqual(result((await publicBuild(source, "none")).prg));
  });
});

describe.each(PLACES)("the check of a counter that is read twice in one store in %s", (place) => {
  let accepted: Check;
  beforeAll(async () => {
    checks.length = 0;
    await publicBuild(pairs("rows[i + 2] = i;", place), "size");
    const found = checks.find(({ answer }) => typeof answer === "object");
    if (found === undefined) throw new Error("Expected an accepted byte counter");
    accepted = found.input;
  });

  /** The instructions of that store that load the counter, as the check sees them. */
  function reads([, packet, , selected, counters]: Check) {
    const store = packet.function.blocks
      .flatMap(({ operations }) => operations)
      .findLast((one) => one.kind === "store" && one.place.path.some((step) => "split" in step))!;
    const homes = [...counters.values()].map((counter) => counter.selected?.declared.id);
    return selected.items.filter(
      ({ source: { source, opcode, operand } }) =>
        source === store.span &&
        opcode === "lda" &&
        operand?.kind === "storage" &&
        homes.includes(operand.requestId),
    );
  }

  /** Check the same build again with another list of instructions. */
  function again(edit: (items: Check[3]["items"]) => Check[3]["items"]) {
    const [input, packet, reference, selected, ...rest] = accepted;
    return matchLowByteOccurrences(
      input,
      packet,
      reference,
      { ...selected, items: edit(selected.items) },
      ...rest,
    );
  }

  it("should accept both reads in their own places", () => {
    expect(reads(accepted)).toHaveLength(2);
    expect(again((items) => items)).toMatchObject({ source: accepted[1].function });
  });

  it.each([0, 1])("should refuse another value in read %i", (which) => {
    const read = reads(accepted)[which]!;
    const { operand } = read.source;
    if (operand?.kind !== "storage") throw new Error("Expected a read of the counter");
    // The high byte of the index: any other byte of memory than the counter will do.
    const other = { ...read.source, operand: { ...operand, offset: (operand.offset ?? 0) + 1 } };
    const outcome = again((items) =>
      items.map((item) => (item === read ? { ...item, source: other } : item)),
    );
    expect(outcome).toEqual(expect.any(String));
  });

  it.each([0, 1])("should refuse read %i in another place", (which) => {
    const read = reads(accepted)[which]!;
    const outcome = again((items) => {
      const at = items.indexOf(read);
      const next = items[at + 1]!;
      /** Another instruction in the place of an item. */
      const moved = (place: typeof read, from: typeof read) => ({
        ...from,
        key: place.key,
        index: place.index,
      });
      return items.map((item, index) =>
        index === at ? moved(read, next) : index === at + 1 ? moved(next, read) : item,
      );
    });
    expect(outcome).toEqual(expect.any(String));
  });
});
