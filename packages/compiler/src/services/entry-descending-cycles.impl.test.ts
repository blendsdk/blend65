import { describe, expect, it } from "vitest";
import {
  placedLoopFixture as fixture,
  changeLoopBlock as changeBlock,
} from "../../test-support/entry-loop-control-fixture.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineBlock } from "../machine/machine-types.js";
import { evaluateLoopControl } from "./entry-loop-cycles.js";

describe("placed countdown control costs", () => {
  it.each([
    [31, 0, -1, "byte"],
    [0, 0, -1, "byte"],
    [1, 2, -1, "byte"],
    [10, 3, -4, "byte"],
    [257, 254, -1, "word"],
    [8000, 0, -320, "word"],
    [65535, 0, -1, "word"],
  ] as const)("should authenticate %i > %i step %i %s", (start, bound, step, type) => {
    const f = fixture(start, bound, step, "none", type);
    expect(f.evaluate().result).not.toBeNull();
    expect(deriveEntryPathCycles(f.program).kind).toBe("exact");
  });

  it.each(["none", "size"] as const)(
    "should price the actual byte tests and decrements in %s",
    (mode) => {
      const f = fixture(3, 0, -1, mode, "byte");
      // LDA #0/CMP abs/BCC costs 9 when true and 8 when false.
      // Each actual subtraction/copy/JMP update costs 23, not a presumed DEC.
      expect(f.evaluate().result).toEqual({ normal: 3 * 9 + 8 + 3 * 23, first: 9, last: 73 });
      expect(deriveEntryPathCycles(f.program).kind).toBe("exact");
    },
  );

  it("should reject a changed decrement while preserving the original positive control", () => {
    const f = fixture(3, 0, -1, "none", "byte");
    expect(f.evaluate().result).not.toBeNull();
    let edits = 0;
    const changed = changeBlock(f.program, [...f.region.update][0]!, (block) => ({
      ...block,
      instructions: block.instructions.map((i) =>
        i.opcode === "sbc" && i.operand?.kind === "immediate"
          ? (edits++, { ...i, operand: { ...i.operand, value: 2 } })
          : i,
      ),
    }));
    expect(edits).toBe(1);
    expect(f.evaluate(changed).result).toBeNull();
  });

  it("should reject a lost word borrow and a changed test boundary", () => {
    const f = fixture(512, 255, -257);
    expect(f.evaluate().result).not.toBeNull();
    const changed = changeBlock(f.program, [...f.region.update][0]!, (block) => ({
      ...block,
      instructions: block.instructions.map((i) =>
        i.opcode === "sec" ? machineInstruction(f.cpu, "clc", "implied", null) : i,
      ),
    }));
    expect(f.evaluate(changed).result).toBeNull();
    const wrongTest = changeBlock(f.program, f.region.header, (block) => ({
      ...block,
      instructions: block.instructions.map((i, index) =>
        index === 0 && i.opcode === "lda" && i.operand?.kind === "immediate"
          ? { ...i, operand: { ...i.operand, value: 254 } }
          : i,
      ),
    }));
    expect(f.evaluate(wrongTest).result).toBeNull();
  });

  it("should count both the taken and untaken word-borrow fragments", () => {
    const f = fixture(257, 254, -1);
    // Four 12-cycle word comparisons plus their branch outcomes; updates cost 41 each.
    expect(f.evaluate().result).toEqual({ normal: 3 * 15 + 14 + 3 * 41, first: 15, last: 127 });
    const header = f.program.functions
      .flatMap((fn) => fn.blocks)
      .find((block) => block.label === f.region.header)!;
    const operand = header.instructions[1]!.operand;
    if (operand?.kind !== "absolute") throw new Error("Expected the real low counter home");
    const low = operand.value;
    const update = [...f.region.update][0]!;
    const borrow = `${update}.borrow`;
    const join = `${update}.join`;
    const instruction = (opcode: string, address: number) =>
      machineInstruction(f.cpu, opcode, "absolute", { kind: "absolute", value: address });
    const program = {
      ...f.program,
      functions: f.program.functions.map((fn) => {
        let pc = fn.blocks[0]!.origin!;
        return {
          ...fn,
          blocks: fn.blocks
            .flatMap((block): MachineBlock[] =>
              block.label !== update
                ? [block]
                : [
                    {
                      ...block,
                      instructions: [instruction("lda", low)],
                      terminator: {
                        kind: "branch",
                        opcode: "bne",
                        target: join,
                        fallthrough: borrow,
                        uses: { registers: [], flags: ["z"] },
                        cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
                      },
                    },
                    {
                      label: borrow,
                      instructions: [instruction("dec", low + 1)],
                      terminator: { kind: "fallthrough", target: join },
                    },
                    {
                      label: join,
                      instructions: [instruction("dec", low)],
                      terminator: block.terminator,
                    },
                  ],
            )
            .map((block) => {
              const origin = pc;
              pc +=
                block.instructions.reduce((n, i) => n + i.cost.bytes, 0) +
                ("cost" in block.terminator ? block.terminator.cost.bytes : 0);
              return { ...block, origin };
            }),
        };
      }),
    };
    const region = {
      ...f.region,
      update: new Set([update, borrow, join]),
      members: new Set([...f.region.members, borrow, join]),
    };
    const blocks = new Map(
      [program.startup, ...program.functions].flatMap((fn) =>
        fn.blocks.map((block) => [block.label, block] as const),
      ),
    );
    const result = evaluateLoopControl(region, f.fact, blocks, program, true, {
      remaining: 2_000_000,
      used: 0,
    });
    // The low-byte zero needs the high DEC: updates cost 16, 21, 16.
    expect(result).toEqual({ normal: 3 * 15 + 14 + 16 + 21 + 16, first: 15, last: 82 });
  });

  it("should refuse an unpaid proof or an absent binary-mode guarantee", () => {
    const f = fixture(257, 254, -1);
    expect(f.evaluate(f.program, 1).result).toBeNull();
    expect(f.evaluate(f.program, 2_000_000, false).result).toBeNull();
  });
});
