import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { ArrayType, SemanticType, StructType } from "../frontend/semantic-types.js";
import {
  BYTE,
  VOID,
  semanticBlock,
  semanticFunction,
  sourceBinding,
  sourceParameter,
  sourceSpan,
  wholeProgramFor,
} from "../machine/lowering-test-support.js";
import { deriveReplacedObjectLifetimes } from "./local-storage-lifetimes.js";
import type {
  AggregateOperation,
  SemanticOperation,
  SemanticPlacePath,
  ValueId,
} from "./operations.js";

/**
 * Building a whole object ends the life of whatever its bytes held before. These
 * tests state from which operation on an object's bytes are occupied: from the
 * construction when it writes every byte, and from the start of the function
 * whenever an old byte could survive or still be read.
 */

/** Two adjacent bytes without a gap. */
const POINT = struct(300, { x: BYTE, y: BYTE });
/** A record with one nested record. */
const BOX = struct(310, { corner: POINT, colour: BYTE });
const PAIR: ArrayType = { kind: "array", element: BYTE, length: 2, size: 2 };
/** A record with one nested array. */
const ROW = struct(320, { cells: PAIR, colour: BYTE });
const OBJECT = sourceBinding(100);

/** Lay out fields one after another, as the language does. */
function struct(start: number, members: Readonly<Record<string, SemanticType>>): StructType {
  let size = 0;
  const fields = Object.entries(members).map(([name, type]) => {
    const offset = size;
    size += type.kind === "struct" || type.kind === "array" ? type.size : 1;
    return { name, type, offset };
  });
  return { kind: "struct", binding: sourceBinding(start), size, fields };
}

const field = (name: string): SemanticPlacePath => ({ kind: "field", name });

/** One operation still missing the source position its index in the block gives it. */
type Draft = SemanticOperation extends infer Operation
  ? Operation extends SemanticOperation
    ? Omit<Operation, "span">
    : never
  : never;

const constant = (result: ValueId): Draft => ({
  kind: "constant",
  result,
  value: 7n,
  type: BYTE,
  integer: null,
});

/** Construct `type` from named fields, or from array elements when names are null. */
function build(
  type: SemanticType,
  elements: readonly (readonly [string | null, ValueId])[],
  options: {
    readonly result?: ValueId;
    readonly path?: readonly SemanticPlacePath[];
    readonly fill?: ValueId;
    readonly rootType?: SemanticType;
    readonly root?: typeof OBJECT;
    readonly fresh?: boolean;
  } = {},
): Draft {
  const {
    result = "built",
    path = [],
    fill = null,
    rootType,
    root = OBJECT,
    fresh = true,
  } = options;
  return {
    kind: "aggregate",
    result,
    type,
    integer: null,
    elements: elements.map(([name, value]) => ({ field: name, value })),
    fill,
    destination: {
      kind: "place",
      ...(fresh ? { freshConstant: true as const } : {}),
      place: { root, ...(rootType === undefined ? {} : { rootType }), path },
    },
  } satisfies Omit<AggregateOperation, "span">;
}

/** Read one byte of the object. */
const read = (result: ValueId, rootType: SemanticType, ...path: SemanticPlacePath[]): Draft => ({
  kind: "load",
  result,
  place: { root: OBJECT, rootType, path },
  type: BYTE,
  integer: null,
});

/** The whole object as the place a call returns a point into. */
const RETURNED = {
  kind: "place",
  place: { root: OBJECT, rootType: POINT, path: [] },
} as const;

/** Call a function that returns a whole point into the object. */
const returning = (values: readonly ValueId[]): Draft => ({
  kind: "call",
  result: "built",
  callee: sourceBinding(10),
  arguments: values,
  type: POINT,
  aggregateDestination: RETURNED,
});

/** Call a function without a result. */
const effect = (): Draft => ({
  kind: "call",
  result: null,
  callee: sourceBinding(10),
  arguments: [],
  type: VOID,
});

/** Give every operation of a block its own source position. */
function block(
  id: string,
  drafts: readonly Draft[],
  terminator: Parameters<typeof semanticBlock>[2] = { kind: "return", value: null },
  at = 400,
) {
  return semanticBlock(
    id,
    drafts.map((draft, index) => ({ ...draft, span: sourceSpan(at + index) })),
    terminator,
  );
}

/** Derive the object's life in a function of the given blocks. */
function lifetime(blocks: readonly ReturnType<typeof block>[], borrowed?: SemanticType) {
  const parameters = borrowed === undefined ? [] : [{ ...sourceParameter(100, borrowed) }];
  const program = wholeProgramFor([semanticFunction(0, "main", parameters, VOID, blocks)]);
  return deriveReplacedObjectLifetimes(program).get(bindingIdentityKey(OBJECT))!;
}

/** Occupied operation indexes of one block. */
const occupied = (life: ReturnType<typeof lifetime>, id = "main"): readonly number[] =>
  life.liveAt.filter((position) => position.block === id).map((position) => position.operation);

/** Occupied operation indexes of a single-block function. */
const straight = (...drafts: Draft[]): readonly number[] =>
  occupied(lifetime([block("main", drafts)]));

/** Two evaluated bytes, and a point listing both. */
const BYTES = [constant("a"), constant("b")];
const X = ["x", "a"] as const;
const Y = ["y", "b"] as const;
const XY = [X, Y];

describe("construction of a whole private object", () => {
  it.each([
    ["record", build(POINT, XY), read("seen", POINT, field("x"))],
    [
      "listed array",
      build(PAIR, [
        [null, "a"],
        [null, "b"],
      ]),
      read("seen", PAIR),
    ],
    ["filled array", build(PAIR, [[null, "a"]], { fill: "b" }), read("seen", PAIR)],
  ] as const)("should occupy a complete %s from its construction to its last read", (...row) => {
    const [, construction, use] = row;
    expect(straight(...BYTES, construction, use, constant("after"))).toEqual([2, 3]);
  });

  it("should start at the earliest member built directly in its final place", () => {
    const outer = struct(330, { box: BOX, last: BYTE });
    const inside = { rootType: outer };
    const operations = [
      ...BYTES,
      build(POINT, XY, { ...inside, result: "corner", path: [field("box"), field("corner")] }),
      constant("c"),
      build(
        BOX,
        [
          ["corner", "corner"],
          ["colour", "c"],
        ],
        { ...inside, result: "box", path: [field("box")] },
      ),
      constant("d"),
      build(outer, [
        ["box", "box"],
        ["last", "d"],
      ]),
      read("seen", outer, field("last")),
    ];
    expect(straight(...operations)).toEqual([2, 3, 4, 5, 6, 7]);
  });

  it("should start at its own construction when a member was built in another object", () => {
    const other = build(POINT, XY, { result: "corner", root: sourceBinding(200) });
    const outer = build(BOX, [
      ["corner", "corner"],
      ["colour", "a"],
    ]);
    expect(straight(...BYTES, other, constant("c"), outer, read("seen", BOX))).toEqual([4, 5]);
  });

  it("should leave the bytes free between two complete constructions", () => {
    const first = build(POINT, XY, { result: "first" });
    const second = build(
      POINT,
      [
        ["x", "b"],
        ["y", "a"],
      ],
      { result: "second" },
    );
    const use = (result: ValueId) => read(result, POINT, field("x"));
    expect(straight(...BYTES, first, use("p"), constant("c"), second, use("q"))).toEqual([
      2, 3, 5, 6,
    ]);
  });

  it("should stay occupied across a call made before the last read", () => {
    const seen = read("seen", POINT, field("x"));
    const life = lifetime([block("main", [...BYTES, build(POINT, XY), effect(), seen])]);
    expect(occupied(life)).toEqual([2, 3, 4]);
    expect(life.callsCrossed).toEqual([sourceSpan(403)]);
  });

  it.each(["call", "indirect-call"] as const)(
    "should include the %s that returns into the object and its callee's frame",
    (kind) => {
      const indirect: Draft = {
        kind: "indirect-call",
        result: "built",
        target: "a",
        arguments: [],
        signature: { kind: "function", parameters: [], returnType: POINT },
        type: POINT,
        aggregateDestination: RETURNED,
      };
      const call = kind === "call" ? returning([]) : indirect;
      const life = lifetime([block("main", [...BYTES, call, read("seen", POINT, field("x"))])]);
      expect(occupied(life)).toEqual([2, 3]);
      expect(life.callsCrossed).toEqual([sourceSpan(402)]);
    },
  );
});

describe("construction that keeps or reads old bytes", () => {
  const gap: StructType = {
    ...POINT,
    size: 3,
    fields: [POINT.fields[0]!, { ...POINT.fields[1]!, offset: 2 }],
  };
  const tail: StructType = { ...POINT, size: 3 };

  it.each([
    ["misses a field", POINT, build(POINT, [X])],
    ["names a field twice", POINT, build(POINT, [X, Y, Y])],
    ["skips a byte between fields", gap, build(gap, XY)],
    ["skips a byte after the last field", tail, build(tail, XY)],
    ["omits trailing elements", PAIR, build(PAIR, [[null, "a"]])],
    ["writes one member only", BOX, build(POINT, XY, { path: [field("corner")] })],
    ["has another type than the object", BOX, build(POINT, XY, { rootType: BOX })],
  ] as const)(
    "should occupy the object from the start when it %s",
    (_reason, type, construction) => {
      expect(straight(...BYTES, construction, read("seen", type))).toEqual([0, 1, 2, 3]);
    },
  );

  it("should occupy the object from the start when a directly built member is partial", () => {
    const cells = build(PAIR, [[null, "a"]], {
      rootType: ROW,
      result: "cells",
      path: [field("cells")],
    });
    const outer = build(ROW, [
      ["cells", "cells"],
      ["colour", "b"],
    ]);
    expect(straight(...BYTES, cells, outer, read("seen", ROW))).toEqual([0, 1, 2, 3, 4]);
  });

  it("should keep the old value while the construction still reads it", () => {
    const swap = build(POINT, [
      ["x", "old"],
      ["y", "a"],
    ]);
    expect(straight(constant("a"), read("old", POINT, field("y")), swap)).toEqual([0, 1, 2]);
  });

  it("should keep the old value when it is read after a member is already in place", () => {
    const corner = build(POINT, XY, {
      rootType: BOX,
      result: "corner",
      path: [field("corner")],
    });
    const outer = build(BOX, [
      ["corner", "corner"],
      ["colour", "old"],
    ]);
    const old = read("old", BOX, field("colour"));
    expect(straight(...BYTES, corner, old, outer)).toEqual([0, 1, 2, 3, 4]);
  });

  it.each([
    ["a call runs between a member and the whole", [effect()], {}],
    ["a member is not part of an effect-free literal", [], { fresh: false }],
  ] as const)("should occupy the object from the start when %s", (_reason, between, options) => {
    const corner = build(POINT, XY, {
      rootType: BOX,
      result: "corner",
      path: [field("corner")],
      ...options,
    });
    const outer = build(BOX, [
      ["corner", "corner"],
      ["colour", "a"],
    ]);
    const life = straight(...BYTES, corner, ...between, outer);
    expect(life).toEqual([...Array(BYTES.length + between.length + 2).keys()]);
  });

  it("should occupy the object from the start when a member was built in an earlier block", () => {
    const corner = build(POINT, XY, {
      rootType: BOX,
      result: "corner",
      path: [field("corner")],
    });
    const outer = build(BOX, [
      ["corner", "corner"],
      ["colour", "a"],
    ]);
    const life = lifetime([
      block("main", [...BYTES, corner], { kind: "jump", target: "next" }),
      block("next", [outer, read("seen", BOX)], undefined, 500),
    ]);
    expect(occupied(life)).toEqual([0, 1, 2, 3]);
    expect(occupied(life, "next")).toEqual([0, 1]);
  });

  it("should keep a partly built object that nothing reads afterwards", () => {
    expect(straight(...BYTES, build(PAIR, [[null, "a"]]))).toEqual([0, 1, 2]);
  });

  it("should keep the old value up to its last read before the object is replaced", () => {
    const old = read("old", POINT, field("x"));
    const seen = read("seen", POINT, field("y"));
    expect(straight(...BYTES, old, constant("c"), build(POINT, XY), seen)).toEqual([0, 1, 2, 4, 5]);
  });

  it("should keep another object that the construction reads until the construction", () => {
    const source = sourceBinding(200);
    const view: Draft = {
      kind: "load",
      result: "view",
      place: { root: source, rootType: POINT, path: [field("x")] },
      type: BYTE,
      integer: null,
    };
    const construction = build(POINT, [["x", "view"], Y]);
    const program = wholeProgramFor([
      semanticFunction(0, "main", [], VOID, [
        block("main", [...BYTES, view, constant("c"), construction, constant("d")]),
      ]),
    ]);
    const lives = deriveReplacedObjectLifetimes(program);
    expect(occupied(lives.get(bindingIdentityKey(source))!)).toEqual([0, 1, 2, 3, 4]);
    expect(occupied(lives.get(bindingIdentityKey(OBJECT))!)).toEqual([4]);
  });

  it("should keep an object whose address goes into the call that returns into it", () => {
    const address: Draft = {
      kind: "place-address",
      result: "address",
      place: { root: OBJECT, rootType: POINT, path: [] },
      type: POINT,
      integer: null,
    };
    expect(straight(...BYTES, address, returning(["address"]), constant("c"))).toEqual([
      0, 1, 2, 3, 4, 5,
    ]);
  });

  it("should keep a borrowed parameter's address through a construction", () => {
    const construction = build(POINT, XY);
    const life = lifetime([block("main", [...BYTES, construction, constant("c")])], POINT);
    expect(occupied(life)).toEqual([0, 1, 2]);
  });
});

describe("construction inside a loop", () => {
  /** Enter a loop whose body runs the given operations; report header and body occupancy. */
  function loop(...body: readonly Draft[]) {
    const life = lifetime([
      block("main", BYTES, { kind: "jump", target: "header" }),
      block(
        "header",
        [constant("go")],
        { kind: "branch", condition: "go", whenTrue: "body", whenFalse: "exit" },
        500,
      ),
      block("body", body, { kind: "jump", target: "header" }, 600),
      block("exit", [], undefined, 700),
    ]);
    return { header: occupied(life, "header"), body: occupied(life, "body") };
  }
  const construction = build(POINT, XY);

  it("should free the bytes between rounds when every round builds the object first", () => {
    const { header, body } = loop(constant("c"), construction, read("seen", POINT, field("x")));
    expect(header).toEqual([]);
    expect(body).toEqual([1, 2]);
  });

  it("should keep the object into the next round when that round reads it", () => {
    const { header, body } = loop(read("seen", POINT, field("x")), constant("c"), construction);
    expect(header).toEqual([0, 1]);
    // Between the last read of the old object and its replacement the bytes are free.
    expect(body).toEqual([0, 2, 3]);
  });
});

describe("array returned by a function that fills only part of it", () => {
  const MAKE = `module Game;
function make(): byte[2] { let made: byte[2] = [peek($C300)]; return made; }
function main(): void {
`;

  /** Statements of `main`, one per line, during which its array is occupied, and the calls it crosses. */
  function occupiedStatements(body: string) {
    const source = `${MAKE}${body}\n}`;
    const { program } = effectFixture(source).checked;
    const { functions } = program.semantic;
    const isArray = (type: SemanticType | undefined) => type?.kind === "array";
    const main = functions.find((fn) => source.startsWith("function main", fn.id.span.start))!;
    const operations = new Map(main.blocks.map(({ id, operations: list }) => [id, list]));
    const array = [...operations.values()]
      .flat()
      .find((operation) => operation.kind === "store" && isArray(operation.place.rootType));
    if (array?.kind !== "store") throw new Error("Expected main to store its array");
    const life = deriveReplacedObjectLifetimes(program).get(bindingIdentityKey(array.place.root))!;
    const starts = life.liveAt.flatMap(
      (position) => operations.get(position.block)?.[position.operation]?.span.start ?? [],
    );
    const lineOf = (start: number) => source.slice(0, start).split("\n").length - 1;
    const lines = [...new Set(starts.map(lineOf))].sort((left, right) => left - right);
    return {
      statements: lines.map((line) => source.split("\n")[line]),
      calls: life.callsCrossed.length,
    };
  }

  it("should occupy a declared array from the call that returns it", () => {
    const declaration = ["let p: byte[2] = make();", "poke($C201, p[0]);"];
    const { statements, calls } = occupiedStatements(
      ["poke($C200, 1);", ...declaration, "poke($C202, 1);"].join("\n"),
    );
    expect(statements).toEqual(declaration);
    expect(calls).toBe(1);
  });

  it("should free an existing array between its last read and the call assigned to it", () => {
    const old = ["let p: byte[2] = [1, 2];", "poke($C200, p[1]);"];
    const assignment = ["p = make();", "poke($C201, p[0]);"];
    const { statements, calls } = occupiedStatements(
      [...old, "poke($C202, 5);", ...assignment].join("\n"),
    );
    expect(statements).toEqual([...old, ...assignment]);
    expect(calls).toBe(1);
  });

  it("should free the array between rounds and after leaving the loop early", () => {
    const round = ["let p: byte[2] = make();", "if (p[0] == 3) { break; }", "poke($C201, p[1]);"];
    const { statements, calls } = occupiedStatements(
      ["for (let i: byte = 0; i < 9; i += 1) {", ...round, "}", "poke($C202, 1);"].join("\n"),
    );
    expect(statements).toEqual(round);
    expect(calls).toBe(1);
  });
});
