import { describe, expect, it } from "vitest";
import { sidMutation } from "../../test-support/sid-observer-mutation.js";
import { machineInstruction } from "../machine/lower-control.js";
import type {
  MachineInstruction,
  MachineObserverOrigin,
  MachineProgram,
} from "../machine/machine-types.js";
import { instructionAccessEnvelope } from "../machine/nmos6510-access.js";
import { selectTargetProfile } from "../target/profile.js";
import { validateResidualEffects } from "../../test-support/observer-fill-proofs.js";
import { checkLayout } from "./size-observer-raw-layout.js";
import { validateSizeObservers } from "./size-observers.js";

const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
if (selected.kind !== "complete") throw new Error("Missing selected CPU");
const CPU = selected.profile.cpu;

describe.each([
  { base: 0xd3ff, dummy: 0xd300, target: 0xd400 },
  { base: 0xd4ff, dummy: 0xd400, target: 0xd500 },
])("real indexed page crossing from $base", ({ base, dummy, target }) => {
  it("should expose both physical addresses and refuse the optional whole-program route", () => {
    const source = `module Game;function main():void{poke($${target.toString(16)},0);}`;
    let replaced = false;
    const input = sidMutation(
      source,
      "candidate",
      (program): MachineProgram => ({
        ...program,
        functions: program.functions.map((fn) => ({
          ...fn,
          blocks: fn.blocks.map((block) => ({
            ...block,
            instructions: block.instructions.flatMap((instruction): MachineInstruction[] => {
              const origin = instruction.observerOrigins?.find(
                ({ kind, operation }) => kind === "raw" && operation.kind === "memory-write",
              );
              if (!origin) return [instruction];
              if (origin.byte === null) return [];
              replaced = true;
              const indexed: MachineObserverOrigin = {
                ...origin,
                recipe: "raw-indexed",
                position: 1,
                length: 2,
                addressInput: { kind: "constant", value: 1, bytes: 1 },
              };
              return [
                machineInstruction(CPU, "lda", "immediate", { kind: "immediate", value: 0 }),
                {
                  ...machineInstruction(CPU, "ldx", "immediate", { kind: "immediate", value: 1 }),
                  observerOrigins: [{ ...indexed, position: 0, byte: null }],
                },
                {
                  ...machineInstruction(CPU, "sta", "absolute-x", {
                    kind: "absolute",
                    value: base,
                  }),
                  observerOrigins: [indexed],
                },
              ];
            }),
          })),
        })),
      }),
      true,
    );
    expect(replaced).toBe(true);
    const fn = input.candidate.shared.layout.program.functions.find(({ blocks }) =>
      blocks.some(({ instructions }) =>
        instructions.some(
          (instruction) => instruction.opcode === "sta" && instruction.mode === "absolute-x",
        ),
      ),
    );
    const block = fn?.blocks.find(({ instructions }) =>
      instructions.some(
        (instruction) => instruction.opcode === "sta" && instruction.mode === "absolute-x",
      ),
    );
    if (!block || block.origin === undefined) throw new Error("Missing final indexed store");
    let pc = block.origin;
    for (const [index, instruction] of block.instructions.entries()) {
      if (instruction.opcode === "sta" && instruction.mode === "absolute-x") {
        expect(instruction.operand).toEqual({ kind: "absolute", value: base });
        expect(block.instructions[index - 1]).toMatchObject({
          opcode: "ldx",
          mode: "immediate",
          operand: { kind: "immediate", value: 1 },
        });
        const accesses = instructionAccessEnvelope({
          cpu: CPU,
          instruction,
          pc,
          index: { start: 1, end: 1 },
        });
        expect(accesses?.filter(({ role }) => role !== "fetch")).toEqual([
          { kind: "read", role: "dummy", ranges: [{ start: dummy, end: dummy }] },
          { kind: "write", role: "data", ranges: [{ start: target, end: target }] },
        ]);
      }
      pc += instruction.cost.bytes;
    }
    expect(validateSizeObservers(input).kind).not.toBe("complete");
    expect(validateResidualEffects(input).kind).not.toBe("complete");

    if (target === 0xd400) {
      // Isolate the bus obligation with the exact source address and constant X=1.
      // Producer authentication may reject the constructed instruction route earlier.
      const owner = input.checked.program.semantic.functions.find(({ blocks }) =>
        blocks.some(({ operations }) => operations.some(({ kind }) => kind === "memory-write")),
      );
      const sourceBlock = owner?.blocks.find(({ operations }) =>
        operations.some(({ kind }) => kind === "memory-write"),
      );
      const operation = sourceBlock?.operations.find(
        (operation) => operation.kind === "memory-write",
      );
      if (!owner || !sourceBlock || !operation) throw new Error("Missing actual source write");
      expect(
        checkLayout(
          input,
          input.candidate.shared,
          input.candidate.lowered.program,
          [
            {
              owner: owner.id,
              block: sourceBlock,
              operation,
              indexMinimum: 1,
              ranges: [{ start: target, end: target }],
            },
          ],
          new Set(),
          undefined,
          undefined,
          new Map(),
        ),
      ).toMatchObject({
        kind: "rejected",
        reason: "Raw sequence has an unproved pointer, dummy or fetch observation",
      });
    }
  });
});
