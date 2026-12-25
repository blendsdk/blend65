import { describe, expect, it } from "vitest";
import { sidMutation } from "../../test-support/sid-observer-mutation.js";
import {
  RAW_BODY_SOURCE as SOURCE,
  RAW_CONTROL_REFUSAL,
  RAW_PRODUCER_REFUSAL,
  rawBodyFixture as fixture,
} from "../../test-support/unchanged-raw-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { unchangedRawBody } from "./size-observer-unchanged-raw.js";
import { validateResidualEffects } from "../../test-support/observer-fill-proofs.js";
import { validateSizeObservers } from "./size-observers.js";

describe("complete unchanged raw-owning bodies", () => {
  it("should accept independently lowered identical complete bodies", () => {
    const { input, owner } = fixture();
    expect(unchangedRawBody(input, owner)).toBe(true);
    expect(validateSizeObservers(input).kind).toBe("complete");
  });

  it("should reject an instruction change anywhere in the body", () => {
    const { owner, input: control } = fixture();
    const input = sidMutation(SOURCE, "candidate", (program) => ({
      ...program,
      functions: program.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block, index) =>
          index !== 0
            ? block
            : {
                ...block,
                instructions: [
                  machineInstruction(control.checked.profile.cpu, "clc", "implied", null),
                  ...block.instructions,
                ],
              },
        ),
      })),
    }));
    expect(unchangedRawBody(input, owner)).toBe(false);
    expect(validateSizeObservers(input)).toMatchObject({
      kind: "error",
      reason: RAW_PRODUCER_REFUSAL,
    });
    expect(validateResidualEffects(input)).toMatchObject({
      kind: "rejected",
      reason: RAW_CONTROL_REFUSAL,
    });
  });

  it("should refuse an inverted loop edge through the complete observer", () => {
    let changed = false;
    const { owner } = fixture();
    const input = sidMutation(SOURCE, "candidate", (program) => ({
      ...program,
      functions: program.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => {
          if (changed || block.terminator.kind !== "branch") return block;
          changed = true;
          return {
            ...block,
            terminator: {
              ...block.terminator,
              opcode: block.terminator.opcode === "bne" ? "beq" : "bne",
            },
          };
        }),
      })),
    }));
    expect(changed).toBe(true);
    expect(unchangedRawBody(input, owner)).toBe(false);
    expect(validateSizeObservers(input)).toMatchObject({
      kind: "error",
      reason: RAW_PRODUCER_REFUSAL,
    });
    expect(validateResidualEffects(input)).toMatchObject({
      kind: "rejected",
      reason: RAW_CONTROL_REFUSAL,
    });
  });

  it("should reject a physical operand change at producer authentication after binding", () => {
    const { input, owner } = fixture();
    let changed = false;
    const shared = input.candidate.shared;
    const mutated = {
      ...input,
      candidate: {
        ...input.candidate,
        shared: {
          ...shared,
          layout: {
            ...shared.layout,
            program: {
              ...shared.layout.program,
              functions: shared.layout.program.functions.map((fn) => ({
                ...fn,
                blocks: fn.blocks.map((block) => ({
                  ...block,
                  instructions: block.instructions.map((instruction) => {
                    if (changed || instruction.operand?.kind !== "absolute") return instruction;
                    changed = true;
                    return {
                      ...instruction,
                      operand: {
                        ...instruction.operand,
                        value: instruction.operand.value + 1,
                      },
                    };
                  }),
                })),
              })),
            },
          },
        },
      },
    };
    expect(changed).toBe(true);
    expect(unchangedRawBody(mutated, owner)).toBe(false);
    expect(validateSizeObservers(mutated)).toMatchObject({
      kind: "error",
      reason: RAW_PRODUCER_REFUSAL,
    });
  });
});
