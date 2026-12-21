import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineFunction, MachineProgram } from "../machine/machine-types.js";
import { storedEnteredOnlyByCalls, storedEntryBranchFree } from "./entry-stored-entry.js";

/** A callee lent one record, with an exclusive NMI handler installed around the call. */
const SOURCE = `module Game;
import { setNMIExclusive, restoreNMI } from c64.system;
struct Cursor { column: byte; row: byte; }
let cursor: Cursor = { column: 0, row: 0 };
let flag: byte = 0;
place(at: $4000) let out: byte;
interrupt function handler(): void { flag = peek($C104); }
function draw(at: const Cursor): void { out = at.row; }
function main(): void {
  setNMIExclusive(&handler);
  draw(cursor);
  restoreNMI();
}`;

/** Lower real source through the ordinary final-layout path. */
function placed(): MachineProgram {
  return effectFixture(SOURCE, "none", false).reference.shared.layout.program;
}

/** End the body's last block with a jump to one target. */
function jumpingTo(fn: MachineFunction, target: string): MachineFunction {
  return {
    ...fn,
    blocks: fn.blocks.map((block, index) =>
      index === fn.blocks.length - 1
        ? {
            ...block,
            terminator: {
              kind: "jump",
              opcode: "jmp",
              target,
              cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
            },
          }
        : block,
    ),
  };
}

describe("entry routes of a body", () => {
  it("should accept an ordinary callee and refuse the startup body", () => {
    const program = placed();
    const draw = program.functions.find((fn) => fn.sourceName === "Game.draw")!;
    expect(storedEnteredOnlyByCalls(program, draw)).toBe(true);
    expect(storedEnteredOnlyByCalls(program, program.startup)).toBe(false);
  });

  it("should refuse a body an interrupt can run even when nothing branches to its entry", () => {
    const program = placed();
    const handler = program.functions.find((fn) => fn.id.startsWith("interrupt."))!;
    expect(storedEntryBranchFree(handler)).toBe(true);
    expect(storedEnteredOnlyByCalls(program, handler)).toBe(false);
  });

  it("should refuse a branch to the entry block's label or to the body's own symbol", () => {
    const program = placed();
    const draw = program.functions.find((fn) => fn.sourceName === "Game.draw")!;
    expect(draw.blocks[0]!.label).not.toBe(draw.id);
    for (const target of [draw.blocks[0]!.label, draw.id]) {
      const looping = jumpingTo(draw, target);
      const altered = {
        ...program,
        functions: program.functions.map((fn) => (fn === draw ? looping : fn)),
      };
      expect(storedEntryBranchFree(looping)).toBe(false);
      expect(storedEnteredOnlyByCalls(altered, looping)).toBe(false);
    }
  });
});
