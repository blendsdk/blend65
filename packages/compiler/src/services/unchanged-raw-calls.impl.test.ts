import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { rawCandidateFixture } from "../../test-support/raw-candidate-fixture.js";
import { RAW_PRODUCER_REFUSAL } from "../../test-support/unchanged-raw-fixture.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { unchangedRawBody } from "./size-observer-unchanged-raw.js";
import { validateSizeObservers } from "./size-observers.js";

describe("unchanged raw caller with a different callee build", () => {
  it.each([false, true])("should check the separate callee proof with faulted=%s", (faulted) => {
    const source = `module Game;
function main():void{
  let count:word=peekw($C000);
  while(count!=0){poke($D400,value());count=count-1;}
}
function value():byte{
  let data:byte[2]=[3,4];
  return data[1];
}`;
    const { input: genuine } = rawCandidateFixture(source);
    let changed = false;
    const input = !faulted
      ? genuine
      : {
          ...genuine,
          candidate: {
            ...genuine.candidate,
            shared: {
              ...genuine.candidate.shared,
              layout: {
                ...genuine.candidate.shared.layout,
                program: {
                  ...genuine.candidate.shared.layout.program,
                  functions: genuine.candidate.shared.layout.program.functions.map((fn) => {
                    if (
                      !fn.sourceFunction ||
                      !genuine.checked.bindingNames
                        .get(bindingIdentityKey(fn.sourceFunction))
                        ?.endsWith("value")
                    )
                      return fn;
                    return {
                      ...fn,
                      blocks: fn.blocks.map((block) => ({
                        ...block,
                        instructions: block.instructions.map((instruction) => {
                          if (
                            changed ||
                            instruction.operand?.kind !== "immediate" ||
                            instruction.operand.value !== 4
                          )
                            return instruction;
                          changed = true;
                          return {
                            ...instruction,
                            operand: {
                              ...instruction.operand,
                              value: (instruction.operand.value + 1) & 255,
                            },
                          };
                        }),
                      })),
                    };
                  }),
                },
              },
            },
          },
        };
    expect(changed).toBe(faulted);
    if (input.reference.kind !== "feasible") throw new Error("Missing actual reference");
    const owner = input.checked.program.semantic.functions.find((fn) =>
      input.checked.bindingNames.get(bindingIdentityKey(fn.id))?.endsWith("main"),
    );
    const callee = input.checked.program.semantic.functions.find((fn) =>
      input.checked.bindingNames.get(bindingIdentityKey(fn.id))?.endsWith("value"),
    );
    if (!owner || !callee) throw new Error("Missing actual source functions");
    const before = input.reference.shared.layout.program.functions.find(
      (fn) =>
        fn.sourceFunction &&
        bindingIdentityKey(fn.sourceFunction) === bindingIdentityKey(callee.id),
    );
    const after = input.candidate.shared.layout.program.functions.find(
      (fn) =>
        fn.sourceFunction &&
        bindingIdentityKey(fn.sourceFunction) === bindingIdentityKey(callee.id),
    );
    expect(before).toBeDefined();
    expect(after).toBeDefined();
    expect(isDeepStrictEqual(before?.blocks, after?.blocks)).toBe(false);
    expect(unchangedRawBody(input, owner.id)).toBe(true);
    expect(validateSizeObservers(input)).toMatchObject(
      faulted
        ? {
            kind: "error",
            reason: RAW_PRODUCER_REFUSAL,
          }
        : { kind: "complete" },
    );
  });
});
