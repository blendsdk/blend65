import { describe, expect, it } from "vitest";
import { functionNamed, semanticSource } from "../../test-support/semantic-source-fixture.js";
import type { SemanticFunction, SemanticOperation } from "./operations.js";
import { simplifySemanticProgram } from "./simplify.js";
import { splitSums } from "./split-indexes.js";

/** Function `main` before and after the simplification, with the values it leaves out. */
function simplified(text: string, boundsCheck = false, name = "main") {
  const { program } = semanticSource(text, boundsCheck);
  const shorter = simplifySemanticProgram(program);
  return {
    before: functionNamed(program, name),
    after: functionNamed(shorter, name),
    omitted: shorter.omittedValues ?? [],
  };
}

type Kind = SemanticOperation["kind"];
/** Every operation of one kind, in block order. */
function all<K extends Kind>(fn: SemanticFunction, kind: K) {
  return fn.blocks.flatMap(({ operations }) =>
    operations.filter((one): one is Extract<SemanticOperation, { kind: K }> => one.kind === kind),
  );
}

/** Operators of the computations that are left. */
const operators = (fn: SemanticFunction) => all(fn, "binary").map(({ operator }) => operator);
/** Everything that has an effect, which no simplification may touch. */
const effects = (fn: SemanticFunction) =>
  fn.blocks.flatMap(({ operations }) =>
    operations
      .filter(({ kind }) => ["store", "memory-read", "memory-write", "call"].includes(kind))
      .map(({ kind, span }) => [kind, span] as const),
  );

const inputs = "let a: word = peekw($C000); let b: word = peekw($C002); let k: byte = peek($C004);";
const main = (body: string, before = "") =>
  `module Game;\n${before}\nfunction main(): void { ${inputs}\n${body}\n}`;

describe("results that are known before the program runs", () => {
  const pinned = "place(at: $C800) let inputs: byte[16];";

  it("should calculate with the address of a pinned variable", () => {
    const { before, after } = simplified(main("pokew($C010, word(&inputs[0]) + 40 + a);", pinned));
    expect(operators(before)).toEqual(["+", "+"]);
    expect(operators(after)).toEqual(["+"]);
    const values = all(after, "constant").map(({ value }) => value);
    expect(values).toContain(0xc800n + 40n);
    expect(all(after, "place-address")).toEqual([]);
    expect(effects(after)).toEqual(effects(before));
  });

  it.each([
    ["the address is used directly", "poke(&inputs[2], k);", pinned],
    ["the address is an argument as well", "pokew($C010, word(&inputs[2]));", pinned],
    [
      "the compiler places the variable",
      "pokew($C010, word(&inputs[0]) + a);",
      "let inputs: byte[16];",
    ],
    ["the index is not known", "pokew($C010, word(&inputs[k]) + a);", pinned],
  ])("should keep the address when %s", (_name, body, declaration) => {
    const { before, after } = simplified(main(body, declaration));
    expect(all(after, "place-address")).toEqual(all(before, "place-address"));
    expect(operators(after)).toEqual(operators(before));
  });

  it.each(["(word(&inputs[0]) - $C800)", "word(byte(word(&inputs[0]) - $C700))"])(
    "should not turn the divisor %s into zero",
    (divisor) => {
      const { after } = simplified(main(`pokew($C010, a / ${divisor});`, pinned));
      expect(operators(after)).toEqual(["-", "/"]);
    },
  );

  it.each(["word(&inputs[0]) - $C7F0", "byte(word(&inputs[0]) - $C7F0)"])(
    "should leave the index %s to its run-time check",
    (index) => {
      const text = main(`poke($C010, inputs[${index}]);`, pinned);
      expect(operators(simplified(text, false).after)).toEqual([]);
      expect(operators(simplified(text, true).after)).toEqual(["-"]);
    },
  );
});

describe("values that are computed again", () => {
  const twice = "pokew($C010, a * 5 + 1); pokew($C012, a * 5 + 2);";

  it("should compute the equal part once and name what it leaves out", () => {
    const { before, after, omitted } = simplified(main(twice));
    expect(operators(before)).toEqual(["*", "+", "*", "+"]);
    expect(operators(after)).toEqual(["*", "+", "+"]);
    const second = all(before, "binary")[2]!;
    expect(omitted).toContainEqual({
      owner: before.id,
      value: second.result,
      type: second.type,
      source: second.span,
    });
    expect(effects(after)).toEqual(effects(before));
  });

  const list = "let list: byte[400];";
  it.each([
    ["another variable changes", "pokew($C010, a * 5 + 1); b = 1; pokew($C012, a * 5 + 2);", ""],
    [
      "a call and a raw write cannot reach the variable",
      "pokew($C010, a * 5 + 1); f(); poke(b, 1); pokew($C012, a * 5 + 2);",
      "function f(): void { poke($D020, 3); }",
    ],
    ["an index uses it", "poke($C010, list[a * 5]); poke($C011, list[a * 5]);", list],
  ])("should compute it once when %s", (_name, body, declarations) => {
    const { before, after } = simplified(main(body, declarations));
    const products = (fn: SemanticFunction) => operators(fn).filter((one) => one === "*").length;
    expect([products(before), products(after)]).toEqual([2, 1]);
    expect(effects(after)).toEqual(effects(before));
  });

  it("should let a read and a write of one element go on sharing their place", () => {
    const { after } = simplified(main("poke($C010, list[a * 5]); list[a * 5] += 1;", list));
    const [first, second] = all(after, "load").filter(({ place }) => place.path.length > 0);
    const store = all(after, "store").find(({ place }) => place.path.length > 0)!;
    expect(operators(after)).toEqual(["*", "+"]);
    expect(store.place).toBe(second!.place);
    expect(second!.place).toEqual(first!.place);
  });

  const twiceOf = (value: string) => `pokew($C010, ${value} * 5 + 1); pokew($C012, ${value} * 5);`;
  it.each([
    [
      "the variable changes in between",
      "pokew($C010, a * 5 + 1); a = b; pokew($C012, a * 5 + 2);",
      "",
    ],
    ["the variable belongs to the module", twiceOf("g"), "let g: word = 0;"],
    ["the variable is a field", twiceOf("p.x"), "struct P { x: word; } let p: P = { x: 1 };"],
    ["the address of the variable is taken", `${twiceOf("a")} poke(word(&a), 1);`, ""],
    [
      "the block is another one",
      "pokew($C010, a * 5 + 1); if (k == 1) { pokew($C012, a * 5 + 2); }",
      "",
    ],
    [
      "a byte is about as cheap to compute again",
      "poke($C010, (k + 3) * 5); poke($C011, (k + 3) * 5);",
      "",
    ],
    ["the operands trade places", "pokew($C010, (a - b) + 1); pokew($C012, (b - a) + 1);", ""],
    ["the type differs", "pokew($C010, (a >> 1) + 1); pokew($C012, word(sword(a) >> 1) + 1);", ""],
    ["the operator differs", "pokew($C010, (a & b) + 1); pokew($C012, (a | b) + 1);", ""],
    ["a division can stop the program", "pokew($C010, a / b + 1); pokew($C012, a / b + 2);", ""],
    [
      "the result is a flag",
      "let on: boolean = k > 1; let p: boolean = (a < b) == on; let q: boolean = (a < b) != on; if (p != q) { poke($C010, 1); }",
      "",
    ],
  ])("should compute it again when %s", (_name, body, declarations) => {
    const { before, after } = simplified(main(body, declarations));
    expect(operators(before).length).toBeGreaterThan(0);
    expect(operators(after)).toEqual(operators(before));
  });
});

describe("constants inside an index", () => {
  const lists = "let list: byte[400]; let short: byte[4]; let rows: word[40];";
  const splits = (fn: SemanticFunction) =>
    [...all(fn, "load"), ...all(fn, "store")].flatMap(({ place }) =>
      place.path.flatMap((step) => ("split" in step ? [step.split.offset] : [])),
    );

  it("should move the constant into the address and leave out the sum", () => {
    const { before, after, omitted } = simplified(
      main("list[a + 5] = k; poke($C010, list[300 + a]); pokew($C012, rows[b + 7]);", lists),
    );
    expect(splits(after).sort()).toEqual([300, 5, 7]);
    expect(splitSums(after.blocks).size).toBe(3);
    // The complete index stays readable for everything that does not know about the split.
    expect(operators(after)).toEqual(operators(before));
    const sums = all(before, "binary").map(({ result }) => result);
    expect(omitted.map(({ value }) => value)).toEqual(expect.arrayContaining(sums));
  });

  it("should let a read and a write of one element share the new place", () => {
    const { after } = simplified(main("list[a + 5] += 3;", lists));
    const load = all(after, "load").find(({ place }) => place.path.length > 0)!;
    const store = all(after, "store").find(({ place }) => place.path.length > 0)!;
    expect(splits(after)).toEqual([5, 5]);
    expect(store.place).toBe(load.place);
  });

  it.each([
    ["the sum has eight bits", "let i: byte = k + 5; poke($C010, list[i]);"],
    [
      "the program uses the sum itself",
      "let i: word = a + 5; poke($C010, list[i]); pokew($C012, i);",
    ],
    ["the sum is stored in the element", "rows[b] = a + 5;"],
    ["the constant is past the array", "poke($C010, short[a + 9]);"],
    ["the address itself is wanted", "pokew($C010, word(&list[a + 5]));"],
    ["there is no constant", "poke($C010, list[a + b]);"],
    ["the constant is subtracted", "poke($C010, list[a - 5]);"],
  ])("should keep the index when %s", (_name, body) => {
    const { before, after } = simplified(main(body, lists));
    expect(splits(after)).toEqual([]);
    expect(operators(after)).toEqual(operators(before));
  });

  it("should keep every index when run-time checks compare it with the length", () => {
    const text = main("poke($C010, list[a + 5]);", lists);
    expect(splits(simplified(text, false).after)).toEqual([5]);
    const { before, after, omitted } = simplified(text, true);
    expect(after.blocks).toEqual(before.blocks);
    expect(omitted).toEqual([]);
  });
});
