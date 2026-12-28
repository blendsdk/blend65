import { describe, expect, it } from "vitest";
import { functionNamed, semanticSource } from "../../test-support/semantic-source-fixture.js";
import type { SemanticPlace } from "../semantic/operations.js";
import { canUseFixedCounterIndex } from "./lower-aggregate-direct.js";
import { aggregateAddressPlan } from "./lower-aggregate-place.js";
import type { LoweredValue } from "./lower-control.js";
import type { FunctionLoweringState } from "./lower-state.js";

describe("the address of an element whose index a loop prepared", () => {
  const { program } = semanticSource(`module Game;
struct Point { x: byte; y: word; }
let points: Point[60];
function main(): void { for (let i: byte = 0; i < 60; i += 1) { points[i].y = 7; } }`);
  const main = functionNamed(program, "main");
  const { place } = main.blocks
    .flatMap(({ operations }) => operations)
    .flatMap((one) => (one.kind === "store" && one.place.path.length === 2 ? [one] : []))[0]!;
  const original = place.path.flatMap((step) => (step.kind === "index" ? [step.value] : []))[0]!;

  /** The same place after a loop prepared its index, with or without an unchanged start. */
  const prepared = (base: string | null): SemanticPlace => ({
    ...place,
    path: place.path.map((step) =>
      step.kind === "index"
        ? { ...step, walk: { before: "entry", within: ["body"], base, byte: "scaled" } }
        : step,
    ),
  });
  const byte = { kind: "storage", requestId: "scaled-home", bytes: 1 } as const;
  /** The plan reads nothing but the values from its context; the original index has a home too. */
  const plan = (base: string | null, scaled?: LoweredValue) =>
    aggregateAddressPlan(
      prepared(base),
      {
        values: new Map<string, LoweredValue>([
          [original, { kind: "storage", requestId: "no-longer-kept", bytes: 1 }],
          ...(scaled === undefined ? [] : [["scaled", scaled] as const]),
        ]),
      } as unknown as FunctionLoweringState,
      program.main.span,
    );

  it("should add the prepared byte as it is, and never the original index", () => {
    expect(plan(null, byte)).toEqual({
      staticOffset: 1,
      indices: [{ value: "scaled", stride: 1, extent: 180 }],
      fixedInBounds: false,
    });
  });

  it.each<[string, LoweredValue | undefined]>([
    ["has no home", undefined],
    ["is in a register", { kind: "register", registers: "a", bytes: 1 }],
    ["is a word", { ...byte, bytes: 2 }],
  ])("should be refused when the prepared byte %s", (_name, scaled) => {
    expect(() => plan(null, scaled)).toThrow("lost the index prepared for it");
  });

  it("should not take the counter's register, already before the loop is lowered", () => {
    const state = { input: {}, values: new Map() } as unknown as FunctionLoweringState;
    const byteType = { kind: "scalar", name: "byte" } as const;
    const { span } = program.main;
    expect(canUseFixedCounterIndex(prepared(null), byteType, original, 59n, state, span)).toBe(
      false,
    );
  });

  it("should be refused when a pointer was formed for it", () => {
    expect(() => plan("start", byte)).toThrow("lost the index prepared for it");
  });
});
