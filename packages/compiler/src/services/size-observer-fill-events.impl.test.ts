import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineProgram } from "../machine/machine-types.js";
import type { SemanticOperation } from "../semantic/operations.js";
import { protectedWriteFailure } from "../../test-support/observer-fill-proofs.js";
import type { FinalObserverInput } from "./size-observers.js";
import { validateSizeObservers } from "./size-observers.js";

/** A fill of declared data, then a read of a run-time address. */
/**
 * The fill sits in its own function: the full observers do not yet prove a
 * loop and a read at a run-time address in the same body, with or without fills.
 */
const SOURCE =
  "module Game;let data:byte[300];let probe:byte;" +
  "function clear():void{for(let i:word=0;i<300;i+=1){data[i]=7;}}" +
  "function main():void{clear();probe=peek(peekw($C110));}";

/** The candidate offers the fill; bounds checks are off, as in a release build. */
function fixture(): FinalObserverInput {
  return effectFixture(SOURCE, "size", false, "original", undefined, false, {
    constantFills: true,
  });
}

/** Every byte read of the checked source whose address is not a literal. */
function unknownReads(input: FinalObserverInput): ReadonlySet<SemanticOperation> {
  return new Set(
    input.checked.program.semantic.functions.flatMap((fn) =>
      fn.blocks.flatMap((block) =>
        block.operations.filter(
          (operation) => operation.kind === "memory-read" && operation.width === 1,
        ),
      ),
    ),
  );
}

/** Replace the reference's final program. */
function withReferenceProgram(input: FinalObserverInput, program: MachineProgram) {
  if (input.reference.kind !== "feasible") throw new Error("Expected a feasible reference");
  const shared = input.reference.shared;
  return {
    ...input,
    reference: { ...input.reference, shared: { ...shared, layout: { ...shared.layout, program } } },
  };
}

describe("a proved fill beside a run-time-address read", () => {
  it("should compare the fill and the loop it replaces as one event", () => {
    const input = fixture();
    expect(
      input.candidate.shared.layout.program.functions.some(
        (fn) => (fn.constantFills?.length ?? 0) > 0,
      ),
    ).toBe(true);
    expect(protectedWriteFailure(input, unknownReads(input))).toBeNull();
    expect(validateSizeObservers(input).kind).toBe("complete");
  });

  it("should refuse the fill when the reference loop also reads at a run-time address", () => {
    const input = fixture();
    if (input.reference.kind !== "feasible") throw new Error("Expected a feasible reference");
    const program = input.reference.shared.layout.program;
    const read = program.functions
      .flatMap(({ blocks }) => blocks.flatMap(({ instructions }) => instructions))
      .find((instruction) =>
        (instruction.observerOrigins ?? []).some((origin) => origin.kind === "raw"),
      );
    expect(read).toBeDefined();
    let inserted = false;
    const changed = withReferenceProgram(input, {
      ...program,
      functions: program.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => {
          const store = block.instructions.findIndex((instruction) =>
            (instruction.observerOrigins ?? []).some((origin) => origin.kind === "typed"),
          );
          if (inserted || store < 0 || !/for-(body|update|condition)/u.test(block.label))
            return block;
          inserted = true;
          return {
            ...block,
            instructions: [
              ...block.instructions.slice(0, store + 1),
              read!,
              ...block.instructions.slice(store + 1),
            ],
          };
        }),
      })),
    });
    expect(inserted).toBe(true);
    expect(protectedWriteFailure(changed, unknownReads(input))).toMatchObject({
      kind: "rejected",
      reason: "The reference loop of a fill does more than its one object store",
    });
  });
});
