import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { C64_STARTUP_STATE_ID } from "../layout/startup-status.js";
import { lowerMachineProgram } from "./lower.js";
import type { MachineProgram } from "./machine-types.js";

const REST = `
function step(): void { data[0] = data[0] + 1; }
function main(): void { step(); while (true) { step(); } }`;
const PLAIN = `module Game; let data: byte[8];${REST}`;
/** The first value of seed is only known at run time, so startup calls a routine for it. */
const CALLED = `module Game; let data: byte[8]; let seed: byte = peek($C000);${REST}
export function first(): byte { return seed; }`;

/** Lower a program that never returns, with the restoration left out. */
function lowered(source: string, optimized: boolean): MachineProgram {
  const { loweringInput } = effectFixture(
    source,
    "size",
    false,
    "original",
    "c64-pal-prg-kernal-6581",
    true,
  );
  if (loweringInput?.sourceFacts === undefined) throw new Error("Expected a lowering input");
  const { optimizationFacts, ...input } = loweringInput;
  const result = lowerMachineProgram({
    ...input,
    ...(optimized && optimizationFacts !== undefined ? { optimizationFacts } : {}),
    sourceFacts: { ...loweringInput.sourceFacts, startupPolicy: "full", omitDeadRestore: true },
  });
  if (result.kind !== "complete") throw new Error(result.reason);
  return result.program;
}

/** What tells a complete entry from a short one: its first saves and its save area. */
function saves({ startup, data }: MachineProgram) {
  const [entry] = startup.blocks;
  return {
    blocks: startup.blocks.map(({ label }) => label),
    first: entry!.instructions.slice(0, 6).map(({ opcode }) => opcode),
    area: data.filter(({ id }) => id === C64_STARTUP_STATE_ID).map(({ bytes }) => bytes.length),
  };
}

describe("which builds leave unread startup saves out", () => {
  it("should leave them out of an optimized program that never returns", () => {
    const program = lowered(PLAIN, true);
    expect(program.c64Startup).toMatchObject({ restoreRequired: false, omitUnreadSaves: true });
    expect(saves(program)).toEqual({
      blocks: ["startup.entry"],
      first: ["cld", "ldx", "ldy", "tya", "and", "ora"],
      area: [],
    });
  });

  it.each([
    ["an unoptimized build", PLAIN, false],
    ["a program whose initializer runs as a call", CALLED, true],
  ])("should keep every save in %s", (_name, source, optimized) => {
    const program = lowered(source, optimized);
    // The restoration is absent here too, so only the choice about the saves differs.
    expect(program.c64Startup?.restoreRequired).toBe(false);
    expect(program.c64Startup?.omitUnreadSaves).toBeUndefined();
    expect(program.c64Startup?.initializers?.some(({ kind }) => kind === "call")).toBe(
      source === CALLED,
    );
    expect(saves(program)).toEqual({
      blocks: ["startup.entry"],
      first: ["sta", "stx", "sty", "php", "pla", "sta"],
      area: [49],
    });
  });
});
