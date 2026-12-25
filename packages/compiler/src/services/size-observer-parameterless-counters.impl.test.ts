import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { validateSizeObservers } from "./size-observers.js";
import { ordinalBoundsForFunction } from "../machine/lower-bounds.js";
import { placeUses } from "../semantic/aggregate-place-proof.js";
import { validateResidualEffects } from "../../test-support/observer-fill-proofs.js";
import type { FinalObserverInput } from "./size-observers.js";

/** Maxima the accumulator proof publishes for every `answers[...]` index in `main`. */
function accumulatorGuards(input: FinalObserverInput): (bigint | undefined)[] {
  const effects = validateResidualEffects(input);
  if (effects.kind !== "complete") throw new Error(effects.reason);
  const main = input.checked.program.semantic.functions.find(
    ({ id }) => id === input.checked.program.semantic.main,
  )!;
  return main.blocks.flatMap((block) =>
    block.operations.flatMap((operation) =>
      operation.kind === "store"
        ? placeUses(operation).flatMap(({ place }) =>
            place.path.flatMap((part) =>
              part.kind === "index" && definedOutside(part.value, input)
                ? [effects.originalAccessGuards?.get(operation)?.get(part.value)]
                : [],
            ),
          )
        : [],
    ),
  );
}

/** Index values that are not literals, so only `answers[output]` stores count. */
function definedOutside(value: string, input: FinalObserverInput): boolean {
  const main = input.checked.program.semantic.functions.find(
    ({ id }) => id === input.checked.program.semantic.main,
  )!;
  const definition = main.blocks
    .flatMap((block) => block.operations)
    .find((operation) => "result" in operation && operation.result === value);
  return definition?.kind !== "constant";
}

/**
 * Require that no store through the `output` index is proved inside `answers`
 * (80 bytes): the program is admitted only as an unproved unchecked index.
 */
function expectUnprovedOutput(input: FinalObserverInput): void {
  const main = input.checked.program.semantic.functions.find(
    ({ id }) => id === input.checked.program.semantic.main,
  )!;
  const bounds = ordinalBoundsForFunction(
    main.blocks,
    { program: input.checked.program, profile: input.checked.profile },
    [],
    [],
    true,
  );
  const maxima = main.blocks.flatMap((block) =>
    block.operations.flatMap((operation) =>
      operation.kind === "store"
        ? placeUses(operation).flatMap(({ place }) =>
            place.path.flatMap((part) =>
              part.kind === "index" ? [bounds.get(operation)?.get(part.value)] : [],
            ),
          )
        : [],
    ),
  );
  expect(maxima.some((maximum) => maximum === undefined || maximum >= 80n)).toBe(true);
  // The accumulator proof itself must not publish a guard inside the array.
  expect(
    accumulatorGuards(input).filter((maximum) => maximum !== undefined && maximum < 80n),
  ).toEqual([]);
  expect(validateSizeObservers(input).kind).toBe("complete");
}

const SOURCE = `module Game;
place(at:$3400) let answers:byte[80]=[;0];
function main():void{
  let sum:byte=0;let count:byte=0;
  for(let ordinal:word=0;ordinal<8;ordinal+=1){
    answers[ordinal+2]=byte(ordinal);sum+=byte(ordinal);count+=1;
  }
  answers[0]=sum;answers[1]=count;
  let output:byte=10;
  for(let column:word=0;column<8;column+=1){
    for(let other:word=column+1;other<8;other+=1){
      answers[output]=byte(column);output+=1;
      answers[output]=byte(other);output+=1;
    }
  }
  answers[66]=output;
}`;

describe("parameterless canonical counter closure", () => {
  it("should close bounded output guards while independently proving narrowed counters", () => {
    const input = effectFixture(SOURCE, "size", true, "low-byte");
    const result = validateSizeObservers(input);
    expect(result, result.kind === "complete" ? undefined : result.reason).toMatchObject({
      kind: "complete",
    });
  });

  it("should derive the nested triangular accumulator bound without runtime guards", () => {
    const input = effectFixture(SOURCE, "size", false, "low-byte");
    // Positive control: the accumulator proof publishes a guard inside the array.
    expect(accumulatorGuards(input).some((maximum) => maximum !== undefined && maximum < 80n)).toBe(
      true,
    );
    const result = validateSizeObservers(input);
    expect(result, result.kind === "complete" ? undefined : result.reason).toMatchObject({
      kind: "complete",
    });
  });

  it.each(["double step", "write outside the loops"] as const)(
    "should reject the accumulator proof when the source has a %s",
    (mutation) => {
      const source =
        mutation === "double step"
          ? SOURCE.replaceAll("output+=1", "output+=2")
          : SOURCE.replace("answers[66]=output;", "output+=1;answers[66]=output;");
      // The accumulator proof must not certify the index; the program is
      // admitted only as an unproved unchecked index whose accesses keep
      // their place.
      expectUnprovedOutput(effectFixture(source, "size", false, "low-byte"));
    },
  );

  it("should reject an unrecognized enclosing loop around the inner counter", () => {
    const source = `module Game;
place(at:$3400) let answers:byte[80]=[;0];
function main():void{
  let output:byte=10;
  for(let column:word=0;column<8;column+=1){
    for(let repeat:byte=0;repeat<2;repeat+=1){
      for(let other:word=column+1;other<8;other+=1){
        answers[output]=byte(column);output+=1;
        answers[output]=byte(other);output+=1;
      }
    }
  }
  answers[66]=output;
}`;
    expectUnprovedOutput(effectFixture(source, "size", false, "low-byte"));
  });
});
