import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { sidMutation } from "../../test-support/sid-observer-mutation.js";
import { machineInstruction } from "../machine/lower-control.js";
import type {
  MachineInstruction,
  MachineObserverOrigin,
  MachineProgram,
} from "../machine/machine-types.js";
import { selectTargetProfile } from "../target/profile.js";
import { validateResidualEffects } from "../../test-support/observer-fill-proofs.js";
import { validateSizeObservers } from "./size-observers.js";

const profile = selectTargetProfile("c64-pal-prg-kernal-6581");
if (profile.kind !== "complete") throw new Error("Missing selected profile");
const CPU = profile.profile.cpu;
const SOURCE =
  "module Game;let sample:byte;function main():void{" +
  "poke($D400,1);sample=peek($D41B);poke($D418,2);sample=peek($D41C);}";

/** Change instructions before genuine shared closure; source and reference remain exact. */
function changeInstructions(
  change: (instructions: readonly MachineInstruction[]) => readonly MachineInstruction[],
) {
  return (program: MachineProgram): MachineProgram => ({
    ...program,
    functions: program.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({ ...block, instructions: change(block.instructions) })),
    })),
  });
}

/** The attributed effective write at the first SID register. */
function firstStore(instruction: MachineInstruction) {
  return (
    instruction.opcode === "sta" &&
    instruction.operand?.kind === "absolute" &&
    instruction.operand.value === 0xd400 &&
    instruction.observerOrigins?.some((origin) => origin.kind === "raw") === true
  );
}

describe.each(["reference", "candidate"] as const)("full SID observer faults in %s", (side) => {
  it.each(["missing", "duplicate", "rmw", "order"] as const)(
    "should refuse a %s source access fault",
    (fault) => {
      const input = sidMutation(
        SOURCE,
        side,
        changeInstructions((instructions) => {
          const index = instructions.findIndex(firstStore);
          if (index < 0) return instructions;
          const store = instructions[index]!;
          if (fault === "missing") return instructions.filter((_, position) => position !== index);
          if (fault === "duplicate")
            return [...instructions.slice(0, index), store, ...instructions.slice(index)];
          if (fault === "order")
            return [...instructions.filter((_, position) => position !== index), store];
          return instructions.map((instruction) =>
            instruction !== store
              ? instruction
              : {
                  ...machineInstruction(CPU, "inc", "absolute", store.operand, [], store.source),
                  observerOrigins: store.observerOrigins!,
                },
          );
        }),
      );
      expect(validateSizeObservers(input).kind).not.toBe("complete");
      expect(validateResidualEffects(input).kind).not.toBe("complete");
    },
  );

  it.each([0xd41b, 0xd41c])("should refuse an extra unrequested device read at %i", (address) => {
    const input = sidMutation(
      SOURCE,
      side,
      changeInstructions((instructions) =>
        instructions.some(firstStore)
          ? [
              ...instructions,
              machineInstruction(CPU, "lda", "absolute", { kind: "absolute", value: address }),
            ]
          : instructions,
      ),
    );
    expect(validateSizeObservers(input).kind).not.toBe("complete");
  });

  it("should refuse a disappeared oscillator or envelope source read", () => {
    const input = sidMutation(
      SOURCE,
      side,
      changeInstructions((instructions) =>
        instructions.filter(
          (instruction) =>
            !(
              instruction.opcode === "lda" &&
              instruction.operand?.kind === "absolute" &&
              (instruction.operand.value === 0xd41b || instruction.operand.value === 0xd41c) &&
              instruction.observerOrigins?.some((origin) => origin.kind === "raw")
            ),
        ),
      ),
    );
    expect(validateSizeObservers(input).kind).not.toBe("complete");
    expect(validateResidualEffects(input).kind).not.toBe("complete");
  });

  it("should refuse a discarded read present in only one actual layout", () => {
    const source = "module Game;function main():void{poke($D400+word(peek($C000)&0),0);}";
    const control = effectFixture(source, "size", false, "original");
    expect(validateSizeObservers(control).kind).toBe("complete");
    let replaced = false;
    const input = sidMutation(
      source,
      side,
      changeInstructions((instructions) =>
        instructions.flatMap((instruction): MachineInstruction[] => {
          const write = instruction.observerOrigins?.find(
            (origin) => origin.kind === "raw" && origin.operation.kind === "memory-write",
          );
          if (!write) return [instruction];
          if (write.recipe !== "raw-indexed" && write.recipe !== "raw-indirect")
            throw new Error(`Expected an indexed store, found ${write.recipe}`);
          if (write.byte === null) return [];
          if (instruction.opcode !== "sta") throw new Error("Expected the actual indexed store");
          replaced = true;
          const origins: readonly MachineObserverOrigin[] = instruction.observerOrigins!.map(
            (origin) =>
              origin !== write
                ? origin
                : {
                    ...origin,
                    recipe: "raw-fixed",
                    position: 1,
                    length: 2,
                  },
          );
          return [
            {
              ...machineInstruction(CPU, "lda", "immediate", { kind: "immediate", value: 0 }),
              observerOrigins: [
                {
                  ...write,
                  recipe: "raw-fixed",
                  position: 0,
                  length: 2,
                  byte: null,
                },
              ],
            },
            {
              ...machineInstruction(
                CPU,
                "sta",
                "absolute",
                {
                  kind: "absolute",
                  value: 0xd400,
                },
                [],
                instruction.source,
              ),
              observerOrigins: origins,
            },
          ];
        }),
      ),
    );
    expect(replaced).toBe(true);
    // The full check must reject the producer fault, and the residual check
    // independently must reject the lost device read, not merely its metadata.
    expect(validateSizeObservers(input).kind).not.toBe("complete");
    expect(validateResidualEffects(input)).toMatchObject({
      kind: "rejected",
      reason: "SID discarded-read address, position or count differs between actual layouts",
    });
  });
});
