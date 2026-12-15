import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { ordinalBoundsForFunction } from "../machine/lower-bounds.js";
import type { MachineLoweringInput } from "../machine/machine-types.js";
import { placeUses } from "./aggregate-place-proof.js";

/**
 * Collect the proved maximum of every index in `scan`, in source order.
 * @param body Statements placed inside `scan(bitmap: byte[8000])`.
 * @param recurrences Whether loop recurrences are inferred.
 * @param parameters Extra parameters of `scan`, used by the parameter case.
 */
function indexMaxima(body: string, recurrences = true, parameters = ""): (bigint | undefined)[] {
  const input = effectFixture(
    `module Game;
function scan(bitmap: byte[8000]${parameters}): void { ${body} }
let board: byte[8000];
function main(): void { scan(board${parameters === "" ? "" : ", 640"}); }`,
    "size",
    false,
    "original",
  );
  const fn = input.checked.program.semantic.functions.find(({ name }) => name === "Game.scan");
  if (fn === undefined) throw new Error("Expected the scan function");
  const blocks = [
    fn.blocks.find(({ id }) => id === fn.entry)!,
    ...fn.blocks.filter(({ id }) => id !== fn.entry),
  ];
  const lowering: Pick<MachineLoweringInput, "program" | "profile"> = {
    program: input.checked.program,
    profile: input.checked.profile,
  };
  const bounds = ordinalBoundsForFunction(
    blocks,
    lowering as MachineLoweringInput,
    [],
    [],
    recurrences,
  );
  return fn.blocks.flatMap((block) =>
    block.operations.flatMap((operation) =>
      placeUses(operation).flatMap(({ place }) =>
        place.path.flatMap((part) =>
          part.kind === "index" ? [bounds.get(operation)?.get(part.value)] : [],
        ),
      ),
    ),
  );
}

describe("loop recurrences in index bounds", () => {
  it("should bound a stepped counter by the last value of its class below the guard", () => {
    expect(
      indexMaxima("for (let band: word = 640; band < 8000; band += 320) { bitmap[band] = 1; }"),
    ).toEqual([7680n]);
  });

  it("should add two bounded values and keep a fact across a loop that does not change it", () => {
    expect(
      indexMaxima(
        "let s: byte = 3; for (let band: word = 640; band < 8000; band += 320) { let e: word = band + s; bitmap[e] = 1; }",
      ),
    ).toEqual([7683n]);
  });

  it("should keep an enclosing loop's bound inside a nested loop", () => {
    expect(
      indexMaxima(
        "for (let band: word = 640; band < 8000; band += 320) { for (let line: byte = 0; line < 8; line += 1) { let edge: word = band + line; bitmap[edge] = 1; bitmap[edge + 312] = 2; } }",
      ),
    ).toEqual([7687n, 7999n]);
  });

  it("should report a reachable out-of-range maximum instead of hiding it", () => {
    expect(indexMaxima("let x: word = 0; while (x < 9000) { x += 7; bitmap[x] = 1; }")).toEqual([
      9002n,
    ]);
  });

  it("should drop a bound that only grows around a loop", () => {
    expect(
      indexMaxima(
        "let x: word = 0; let n: byte = 0; while (n < 9) { x += 7; n += 1; bitmap[x] = 1; }",
      ),
    ).toEqual([undefined]);
  });

  it("should not treat a counter with no literal start as stepped", () => {
    expect(
      indexMaxima("for (; band < 8000; band += 320) { bitmap[band] = 1; }", true, ", band: word"),
    ).toEqual([7999n]);
  });

  // A counter that wraps leaves its residue class, so only the guard bounds it.
  it("should keep the plain guard bound for a counter that wraps inside the loop", () => {
    expect(
      indexMaxima("let x: word = 65530; while (true) { x += 7; if (x < 100) { bitmap[x] = 1; } }"),
    ).toEqual([99n]);
  });

  // The start 65535 has residue 1 modulo 7, but after the wrap x is 6.
  it("should add nothing to a guard after a wrapping straight-line step", () => {
    const body = "let x: word = 65535; x += 7; if (x < 8) { bitmap[x] = 1; }";
    expect(indexMaxima(body)).toEqual(indexMaxima(body, false));
  });

  it("should keep the loop-blind bounds when recurrences are not requested", () => {
    expect(
      indexMaxima(
        "for (let band: word = 640; band < 8000; band += 320) { for (let line: byte = 0; line < 8; line += 1) { let edge: word = band + line; bitmap[edge] = 1; } }",
        false,
      ),
    ).toEqual([undefined]);
  });
});
