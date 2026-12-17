import { describe, expect, it } from "vitest";
import type { MachineProgram } from "../machine/machine-types.js";
import { machineInstruction } from "../machine/lower-control.js";
import {
  placedLoopFixture as fixture,
  changeLoopBlock as changeBlock,
} from "../../test-support/entry-loop-control-fixture.js";

describe("loop environment noninterference", () => {
  it.each([
    ["BASIC exposed", 1, 0x37],
    ["DDR releases LORAM", 0, 0x36],
  ] as const)("should not certify banked counter RAM after %s", (_, port, value) => {
    const f = fixture(254, 257);
    const operand = f.program.functions
      .flatMap((fn) => fn.blocks)
      .find((b) => b.label === f.region.header)!.instructions[0]!.operand;
    if (operand?.kind !== "absolute") throw new Error("Expected the real counter home");
    const moved = {
      ...f.program,
      functions: f.program.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((b) => ({
          ...b,
          instructions: b.instructions.map((i) =>
            i.operand?.kind === "absolute" &&
            (i.operand.value === operand.value || i.operand.value === operand.value + 1)
              ? { ...i, operand: { ...i.operand, value: 0xa000 + i.operand.value - operand.value } }
              : i,
          ),
        })),
      })),
    };
    const write = (target: MachineProgram, byte: number) =>
      changeBlock(target, f.region.seed, (b) => ({
        ...b,
        instructions: [
          machineInstruction(f.cpu, "lda", "immediate", { kind: "immediate", value: byte }),
          machineInstruction(f.cpu, "sta", "zero-page", { kind: "absolute", value: port }),
          ...b.instructions,
        ],
      }));
    expect(f.evaluate(moved).result).not.toBeNull();
    expect(f.evaluate(write(moved, value)).result).toBeNull();
    expect(f.evaluate(write(moved, port === 0 ? 0x37 : 0x36)).result).not.toBeNull();
    expect(f.evaluate(write(f.program, value)).result).not.toBeNull();
  });

  it("should require actual startup banking before reading a banked counter", () => {
    const f = fixture(254, 257);
    const operand = f.program.functions
      .flatMap((fn) => fn.blocks)
      .find((b) => b.label === f.region.header)!.instructions[0]!.operand;
    if (operand?.kind !== "absolute") throw new Error("Expected the real counter home");
    const moved = {
      ...f.program,
      functions: f.program.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((b) => ({
          ...b,
          instructions: b.instructions.map((i) =>
            i.operand?.kind === "absolute" &&
            (i.operand.value === operand.value || i.operand.value === operand.value + 1)
              ? { ...i, operand: { ...i.operand, value: 0xa000 + i.operand.value - operand.value } }
              : i,
          ),
        })),
      })),
    };
    const changed = {
      ...moved,
      startup: {
        ...moved.startup,
        blocks: moved.startup.blocks.map((b) => ({
          ...b,
          instructions: b.instructions.map((i) =>
            i.opcode === "sta" && i.operand?.kind === "absolute" && i.operand.value === 0
              ? machineInstruction(f.cpu, "nop", "implied", null)
              : i,
          ),
        })),
      },
    };
    expect(f.evaluate(changed).result).toBeNull();
    expect(f.evaluate(moved).result).not.toBeNull();
  });

  it.each([0x0314, 0x0315, 0x0318, 0x0319, 0xfffa, 0xfffb, 0xfffe, 0xffff])(
    "should not certify a counter after an opaque vector write to %i",
    (address) => {
      const f = fixture(254, 257);
      const write = (at: number) =>
        changeBlock(f.program, f.region.seed, (b) => ({
          ...b,
          instructions: [
            machineInstruction(f.cpu, "lda", "immediate", { kind: "immediate", value: 0 }),
            machineInstruction(f.cpu, "sta", "absolute", { kind: "absolute", value: at }),
            ...b.instructions,
          ],
        }));
      expect(f.evaluate(write(address)).result).toBeNull();
      expect(f.evaluate(write(0xc100)).result).not.toBeNull();
    },
  );

  it("should treat an unknown external call before initialization as an interrupt-effect barrier", () => {
    const f = fixture(254, 257);
    const changed = changeBlock(f.program, f.region.seed, (b) => ({
      ...b,
      instructions: [
        machineInstruction(f.cpu, "jsr", "absolute", { kind: "label", label: "external" }),
        ...b.instructions,
      ],
    }));
    expect(f.evaluate(changed).result).toBeNull();
    expect(f.evaluate().result).not.toBeNull();
  });

  it("should not exempt an opaque startup vector writer from the interrupt proof", () => {
    const f = fixture(254, 257);
    const write = (address: number): MachineProgram => ({
      ...f.program,
      startup: {
        ...f.program.startup,
        blocks: f.program.startup.blocks.map((block, index) =>
          index
            ? block
            : {
                ...block,
                instructions: [
                  ...block.instructions,
                  machineInstruction(f.cpu, "lda", "immediate", { kind: "immediate", value: 0 }),
                  machineInstruction(f.cpu, "sta", "absolute", {
                    kind: "absolute",
                    value: address,
                  }),
                ],
              },
        ),
      },
    });
    expect(f.evaluate(write(0x0314)).result).toBeNull();
    expect(f.evaluate(write(0xc100)).result).not.toBeNull();
  });
});
