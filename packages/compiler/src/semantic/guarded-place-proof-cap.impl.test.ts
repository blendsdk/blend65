import { expect, it } from "vitest";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { IntegerFacts, SemanticType } from "../frontend/semantic-types.js";
import {
  BYTE,
  WORD,
  semanticBlock,
  sourceBinding,
  sourceSpan,
} from "../machine/lowering-test-support.js";
import {
  literalResolver,
  ordinalBoundResolver,
  valueDefinitions,
} from "./aggregate-place-proof.js";
import { guardedOrdinalBounds } from "./guarded-place-proof.js";
import type { SteppedCounter } from "./guarded-place-proof.js";
import type { LoadOperation, SemanticBlock, SemanticOperation } from "./operations.js";

const unsigned: IntegerFacts = { width: 16, signed: false, wrap: true };
const boolean: SemanticType = { kind: "scalar", name: "boolean" };

/**
 * Prioritizing each forward skip edge delays its nearer predecessor's larger
 * bound. This finite, acyclic graph reaches the real iteration cap without
 * changing that cap or mocking the numeric analysis.
 */
function cappedFixture() {
  const count = 512;
  const span = sourceSpan(1);
  const counter = { root: sourceBinding(1), rootType: WORD, path: [] };
  const offset = { root: sourceBinding(2), rootType: WORD, path: [] };
  const nodes: SemanticBlock[] = [];
  let marker: SemanticOperation | undefined;
  for (let index = 0; index < count; index += 1) {
    const read = `read-${index}`;
    const one = `one-${index}`;
    const operations: SemanticOperation[] = [
      { kind: "load", result: read, place: counter, type: WORD, integer: unsigned, span },
      { kind: "constant", result: one, value: 1n, type: WORD, integer: unsigned, span },
      {
        kind: "binary",
        result: `scaled-${index}`,
        operator: "*",
        left: read,
        right: one,
        type: WORD,
        integer: unsigned,
        span,
      },
      {
        kind: "binary",
        result: `next-${index}`,
        operator: "+",
        left: read,
        right: one,
        type: WORD,
        integer: unsigned,
        span,
      },
      { kind: "store", place: counter, value: `next-${index}`, type: WORD, span },
    ];
    if (index === 0) marker = operations.at(-1);
    nodes.push(
      semanticBlock(`node-${index}`, operations, {
        kind: "branch",
        condition: "opaque-condition",
        whenTrue: index + 2 < count ? `node-${index + 2}` : "guard",
        whenFalse: index + 1 < count ? `node-${index + 1}` : "guard",
      }),
    );
  }
  const use: LoadOperation = {
    kind: "load",
    result: "answer",
    type: BYTE,
    integer: { width: 8, signed: false, wrap: true },
    span,
    place: {
      root: sourceBinding(3),
      rootType: { kind: "array", element: BYTE, length: 8000, size: 8000 },
      path: [{ kind: "index", value: "offset" }],
    },
  };
  const blocks = [
    semanticBlock(
      "entry",
      [
        {
          kind: "load",
          result: "opaque-condition",
          place: { root: sourceBinding(4), rootType: boolean, path: [] },
          type: boolean,
          integer: null,
          span,
        },
        { kind: "constant", result: "zero", value: 0n, type: WORD, integer: unsigned, span },
        { kind: "store", place: counter, value: "zero", type: WORD, span },
      ],
      { kind: "jump", target: "node-0" },
    ),
    ...nodes.reverse(),
    semanticBlock(
      "guard",
      [
        { kind: "load", result: "offset", place: offset, type: WORD, integer: unsigned, span },
        { kind: "constant", result: "limit", value: 8000n, type: WORD, integer: unsigned, span },
        {
          kind: "binary",
          result: "condition",
          operator: "<",
          left: "offset",
          right: "limit",
          type: boolean,
          integer: null,
          span,
        },
      ],
      { kind: "branch", condition: "condition", whenTrue: "use", whenFalse: "end" },
    ),
    semanticBlock("use", [use], { kind: "return", value: "answer" }),
    semanticBlock("end", [], { kind: "return", value: null }),
  ];
  if (!marker) throw new Error("Missing first-node observation");
  return { blocks, use, marker, offset };
}

it.each([false, true])(
  "should preserve the guard allowlist through the capped fallback, guard permitted=%s",
  (permitted) => {
    const { blocks, use, marker, offset } = cappedFixture();
    const definitions = valueDefinitions(blocks);
    const literal = literalResolver(definitions);
    const observations: (bigint | undefined)[] = [];
    const bounds = guardedOrdinalBounds(
      "entry",
      blocks,
      definitions,
      new Set([bindingIdentityKey(offset.root)]),
      literal,
      ordinalBoundResolver(definitions, literal),
      () => false,
      (operation, bound) => {
        if (operation === marker) observations.push(bound("scaled-0"));
      },
      true,
      new Map<string, SteppedCounter>(),
      new Set(permitted ? ["guard"] : []),
    );
    // Multiplication is enabled only in the first walk. Seeing it disappear
    // proves that this test actually reached the recurrence-free fallback.
    expect(observations).toContain(0n);
    expect(observations).toContain(undefined);
    expect(bounds.get(use)?.get("offset")).toBe(permitted ? 7999n : undefined);
  },
);
