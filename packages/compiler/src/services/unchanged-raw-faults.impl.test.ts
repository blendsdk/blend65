import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { sidMutation } from "../../test-support/sid-observer-mutation.js";
import {
  RAW_CONTROL_REFUSAL,
  RAW_PRODUCER_REFUSAL,
} from "../../test-support/unchanged-raw-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineInstruction } from "../machine/machine-types.js";
import { unchangedRawBody } from "./size-observer-unchanged-raw.js";
import { validateResidualEffects } from "../../test-support/observer-fill-proofs.js";
import type { FinalObserverInput } from "./size-observers.js";
import { validateSizeObservers } from "./size-observers.js";

const SOURCE = `module Game;
function main():void{
  let i:word=0;
  let bound:word=peekw($C000);
  while(i<bound){poke($D400,1);poke($D404,2);i=i+1;}
}`;

/** Require the actual checked source owner rather than choosing a machine label. */
function ownerOf(input: FinalObserverInput) {
  const owner = input.candidate.lowered.program.functions.find(
    (fn) => fn.sourceFunction?.sourceId === "src/game.blend",
  )?.sourceFunction;
  if (!owner) throw new Error("Missing checked source owner");
  return owner;
}

describe("complete unchanged-body instruction premise", () => {
  it.each([
    ["zero-trip", "let i:byte=0;while(i!=0){poke($D400,i);i=i-1;}"],
    ["wrapping", "let i:byte=255;while(i!=1){poke($D400,i);i=i+1;}"],
    ["infinite", "while(true){poke($D400,1);}"],
    [
      "nested",
      `let n:word=peekw($C000);
      while(n!=0){let m:word=peekw($C002);while(m!=0){poke($D400,1);m=m-1;}n=n-1;}`,
    ],
  ])("should preserve the complete unchanged %s body", (_name, body) => {
    const input = effectFixture(
      `module Game;function main():void{${body}}`,
      "size",
      false,
      "original",
    );
    expect(unchangedRawBody(input, ownerOf(input))).toBe(true);
    expect(validateSizeObservers(input).kind).toBe("complete");
  });

  it("should admit two independent raw loops in one whole unchanged body", () => {
    const source = `module Game;function main():void{
      let n:word=peekw($C000);
      while(n!=0){poke($D400,1);n=n-1;}
      n=peekw($C002);
      while(n!=0){poke($D404,2);n=n-1;}
    }`;
    const input = effectFixture(source, "size", false, "original");
    expect(unchangedRawBody(input, ownerOf(input))).toBe(true);
    expect(validateSizeObservers(input).kind).toBe("complete");
  });

  it("should not turn unchanged unknown-address writes into a visibility proof", () => {
    const source = `module Game;function main():void{
      let n:word=peekw($C000);
      while(n!=0){poke(peekw($C002),1);n=n-1;}
    }`;
    const input = effectFixture(source, "size", false, "original");
    expect(unchangedRawBody(input, ownerOf(input))).toBe(true);
    expect(validateSizeObservers(input)).toMatchObject({
      kind: "rejected",
      reason: "Raw address has no proved ordinary-RAM envelope",
    });
  });

  it("should leave a bank switch in an unchanged loop refused by the address checks", () => {
    const source = `module Game;function main():void{
      let n:word=peekw($C000);
      while(n!=0){poke($01,$35);n=n-1;}
    }`;
    const input = effectFixture(source, "size", false, "original");
    expect(unchangedRawBody(input, ownerOf(input))).toBe(true);
    expect(validateSizeObservers(input)).toMatchObject({
      kind: "rejected",
      reason: "Raw access needs a device, bank, stack or hardware-publication proof",
    });
  });

  it.each([
    "reset",
    "bound",
    "carry",
    "address",
    "width",
    "order",
    "count",
    "cpu-control",
  ] as const)("should reject a changed %s without masking any part of the body", (fault) => {
    let changed = false;
    const control = effectFixture(SOURCE, "size", false, "original");
    const cpu = control.checked.profile.cpu;
    const input = sidMutation(SOURCE, "candidate", (program) => ({
      ...program,
      functions: program.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => {
          if (changed) return block;
          const index = block.instructions.findIndex((instruction) => {
            const text = instruction.source
              ? SOURCE.slice(instruction.source.start, instruction.source.end)
              : "";
            if (fault === "reset")
              return (
                instruction.opcode === "lda" &&
                instruction.operand?.kind === "immediate" &&
                instruction.operand.value === 0
              );
            if (fault === "bound")
              return (
                instruction.opcode === "cmp" &&
                text.includes("i<bound") &&
                instruction.operand?.kind === "storage"
              );
            if (fault === "carry") return instruction.opcode === "clc";
            return (
              instruction.opcode === "sta" &&
              instruction.operand?.kind === "absolute" &&
              instruction.operand.value === 0xd400
            );
          });
          if (index < 0) return block;
          changed = true;
          const original = block.instructions[index]!;
          let replacement: readonly MachineInstruction[] = [original];
          if (fault === "reset" || fault === "address") {
            if (original.operand?.kind !== "immediate" && original.operand?.kind !== "absolute")
              throw new Error("Missing exact scalar operand");
            replacement = [
              {
                ...original,
                operand: {
                  ...original.operand,
                  value: original.operand.value + 1,
                },
              },
            ];
          } else if (fault === "bound") {
            if (original.operand?.kind !== "storage") throw new Error("Missing bound home");
            replacement = [
              {
                ...original,
                operand: {
                  ...original.operand,
                  offset: (original.operand.offset ?? 0) ^ 1,
                },
              },
            ];
          } else if (fault === "carry") {
            replacement = [machineInstruction(cpu, "sec", "implied", null, [], original.source)];
          } else if (fault === "width" || fault === "order") {
            replacement = [
              {
                ...original,
                memory: original.memory.map((effect) => ({
                  ...effect,
                  ...(fault === "width" ? { width: 2 as const } : { order: effect.order + 1 }),
                })),
              },
            ];
          } else if (fault === "count") {
            replacement = [original, original];
          } else {
            replacement = [original, machineInstruction(cpu, "sei", "implied", null)];
          }
          return {
            ...block,
            instructions: [
              ...block.instructions.slice(0, index),
              ...replacement,
              ...block.instructions.slice(index + 1),
            ],
          };
        }),
      })),
    }));
    expect(changed, `The ${fault} fault must reach an actual instruction`).toBe(true);
    expect(unchangedRawBody(input, ownerOf(input))).toBe(false);
    expect(validateSizeObservers(input)).toMatchObject({
      kind: "error",
      reason: RAW_PRODUCER_REFUSAL,
    });
    expect(validateResidualEffects(input)).toMatchObject({
      kind: "rejected",
      reason: RAW_CONTROL_REFUSAL,
    });
  });
});
