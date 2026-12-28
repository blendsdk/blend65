import { describe, expect, it } from "vitest";
import { functionNamed, semanticSource } from "../../test-support/semantic-source-fixture.js";
import { naturalLoops } from "./loop-addresses.js";
import type { SemanticBlock, SemanticOperation } from "./operations.js";
import { simplifySemanticProgram } from "./simplify.js";
import { splitSums } from "./split-indexes.js";
import { valueLifetimes } from "./value-lifetimes.js";

/**
 * Function `work` after the simplification.
 * @param body Statements of the function.
 * @param edit Changes its blocks first, for control flow that no source gives.
 */
function simplified(body: string, edit = (blocks: readonly SemanticBlock[]) => blocks) {
  const { program } = semanticSource(`module Game;
struct Point { x: byte; y: word; }
let list: byte[600];
let rows: word[130];
let few: word[30];
let points: Point[60];
let start: word = 0;
function step(by: byte): void { few[1] = by; }
function work(at: word, value: byte): void { ${body} }
function main(): void { start = peek($C001); work(peek($C000), 1); work(5, 2); }`);
  const work = functionNamed(program, "work");
  const functions = program.functions.map((fn) =>
    fn === work ? { ...fn, blocks: edit(fn.blocks) } : fn,
  );
  return functionNamed(simplifySemanticProgram({ ...program, functions }), "work");
}

/**
 * How the elements that function `work` stores to are addressed after the simplification.
 * @param input What {@link simplified} takes.
 */
function addressing(
  ...input: Parameters<typeof simplified>
): readonly ("pointer" | "counter" | "as before")[] {
  const { blocks } = simplified(...input);
  return blocks.flatMap(({ operations }) =>
    operations.flatMap((one) =>
      one.kind === "store"
        ? one.place.path.flatMap((step) => {
            if (step.kind !== "index") return [];
            if (step.walk === undefined) return ["as before" as const];
            return [step.walk.base === null ? ("counter" as const) : ("pointer" as const)];
          })
        : [],
    ),
  );
}

/** A loop from zero with a byte counter. */
const loop = (test: string, body: string) => `for (let i: byte = 0; ${test}; i += 1) { ${body} }`;

describe("the address of an element in a loop", () => {
  it.each([
    ["a start that does not change", loop("i < 40", "list[at + i] = value;")],
    ["a constant behind the counter", loop("i < 40", "list[at + i + 2] = value;")],
    ["a counter that counts down", "let i: byte = 9; while (i > 0) { i -= 1; list[at + i] = 1; }"],
    [
      "a start that only the loop around it changes",
      loop("i < 8", "for (let j: byte = 0; j < 8; j += 1) { list[word(i) * 8 + j] = value; }"),
    ],
  ])("should be formed before the loop with %s", (_name, body) => {
    expect(addressing(body)).toEqual(["pointer"]);
  });

  it("should be formed twice for two distances from one start", () => {
    const body = loop("i < 40", "list[at + i] = value; list[at + i + 2] = value;");
    expect(addressing(body)).toEqual(["pointer", "pointer"]);
  });

  it.each([
    ["words, up to the last byte that fits", loop("i < 128", "rows[i] = at;")],
    ["a field of a record", loop("i < 60", "points[i].y = at;")],
    ["a counter times a constant", loop("i <= 31", "list[i * 8 + 3] = value;")],
  ])("should need only the scaled counter for %s", (_name, body) => {
    expect(addressing(body)).toEqual(["counter"]);
  });

  it.each([
    [
      "the loop changes the start",
      `let first: word = at; ${loop("i < 9", "list[first + i] = value; first += 3;")}`,
    ],
    ["other code can change the start", loop("i < 9", "list[start + i] = value;")],
    ["the index is needed as a value too", loop("i < 9", "list[at + i] = byte((at + i) ^ 3);")],
    ["the last word does not fit a byte", loop("i < 129", "rows[i] = at;")],
    ["the last product does not fit a byte", loop("i <= 32", "list[i * 8] = value;")],
    [
      "the counter changed since its test",
      "let i: byte = 0; while (i < 20) { i += 1; rows[i] = at; }",
    ],
    ["the counter runs past the array", loop("i < 40", "few[i] = at;")],
    [
      "the condition has a second part, which comes behind the body",
      "let i: byte = 0; while (i < 20 && value > 3) { rows[i] = at; i += 1; }",
    ],
  ])("should stay as it is when %s", (_name, body) => {
    expect(addressing(body)).toEqual(["as before"]);
  });
});

describe("the unchanged part of an address", () => {
  it("should be needed until the address is formed, and not in the loop", () => {
    // Both accesses read the element through the same address, and a call lies in between.
    const fn = simplified(loop("i < 40", "list[(at & 511) + i] += value; step(i);"));
    const [walk] = fn.blocks.flatMap(({ operations }) =>
      operations.flatMap((one) =>
        one.kind === "store"
          ? one.place.path.flatMap((step) => (step.kind === "index" && step.walk) || [])
          : [],
      ),
    );
    const lifetimes = valueLifetimes(fn, splitSums(fn.blocks));
    const { liveAt, callsCrossed } = lifetimes.find(({ value }) => value === walk!.base)!;
    const operation = fn.blocks.find(({ id }) => id === walk!.before)!.operations.length;
    expect(liveAt).toContainEqual({ block: walk!.before, operation });
    expect(new Set(liveAt.map(({ block }) => block))).toEqual(new Set([walk!.before]));
    expect(callsCrossed).toEqual([]);
  });
});

describe("a loop body that is entered without the test", () => {
  const body = loop("i < 50", "rows[i] = at; if (value > 3) { few[2] = at; }");

  /** Let the block with the inner store go back to the start of the body, past the test. */
  function pastTheTest(blocks: readonly SemanticBlock[]): readonly SemanticBlock[] {
    const stores = ({ operations }: SemanticBlock) => operations.some(isElementStore);
    const [first, inner] = blocks.filter(stores);
    return blocks.map((block) =>
      block === inner ? { ...block, terminator: { kind: "jump", target: first!.id } } : block,
    );
  }
  const isElementStore = (one: SemanticOperation) =>
    one.kind === "store" && one.place.path.length > 0;

  it("should not scale the counter there", () => {
    expect(addressing(body)).toEqual(["counter", "as before"]);
    expect(addressing(body, pastTheTest)).toEqual(["as before", "as before"]);
  });
});

/** Blocks with nothing but their jumps: each name with the blocks it goes to. */
function graph(jumps: Readonly<Record<string, readonly string[]>>): readonly SemanticBlock[] {
  return Object.entries(jumps).map(([id, [first, second]]) => {
    const terminator =
      first === undefined
        ? { kind: "return", value: null }
        : second === undefined
          ? { kind: "jump", target: first }
          : { kind: "branch", condition: "value", whenTrue: first, whenFalse: second };
    return { id, operations: [], terminator } as unknown as SemanticBlock;
  });
}

/** The loops of such blocks, their members in alphabetical order. */
const loops = (jumps: Readonly<Record<string, readonly string[]>>) =>
  naturalLoops("entry", graph(jumps)).map(({ before, header, members }) => [
    before,
    header,
    [...members].sort().join(" "),
  ]);

describe("the loops of a function", () => {
  it("should take every jump back to one block as one loop", () => {
    const jumps = {
      entry: ["test"],
      test: ["body", "end"],
      body: ["next", "skip"],
      skip: ["test"],
      next: ["test"],
      end: [],
    };
    expect(loops(jumps)).toEqual([["entry", "test", "body next skip test"]]);
  });

  it("should name an inner loop before the loop around it", () => {
    const jumps = {
      entry: ["outer"],
      outer: ["start", "end"],
      start: ["inner"],
      inner: ["body", "next"],
      body: ["inner"],
      next: ["outer"],
      end: [],
    };
    expect(loops(jumps)).toEqual([
      ["start", "inner", "body inner"],
      ["entry", "outer", "body inner next outer start"],
    ]);
  });

  it.each([
    [
      "is entered from two blocks",
      { entry: ["left", "right"], left: ["test"], right: ["test"], test: ["body", "end"] },
    ],
    ["shares the block in front of it", { entry: ["test", "end"], test: ["body", "end"] }],
  ])("should leave out a loop that %s", (_name, jumps) => {
    expect(loops({ ...jumps, body: ["test"], end: [] })).toEqual([]);
  });
});
