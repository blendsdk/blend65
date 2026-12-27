import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import { machineInstruction } from "./lower-control.js";
import { lowerMachineProgram } from "./lower.js";
import { omitUnreachableRestore } from "./lower-startup.js";
import type { MachineFunction, MachineInstruction, MachineLoweringInput } from "./machine-types.js";

const PAL = "c64-pal-prg-kernal-6581";
/** A program whose only function is main. */
const program = (body: string, globals = "") =>
  `module Game; let data: byte[8]; ${globals} function main(): void { ${body} }`;
const ENDLESS = program("while (true) { data[0] += 1; }");

/** The optimizer's request to leave the restoration out, for one real program. */
function trial(source: string, target = PAL): MachineLoweringInput {
  const { loweringInput } = effectFixture(source, "size", false, "original", target, true);
  if (loweringInput?.sourceFacts === undefined) throw new Error("Expected a lowering input");
  return {
    ...loweringInput,
    sourceFacts: { ...loweringInput.sourceFacts, startupPolicy: "full", omitDeadRestore: true },
  };
}

/** Lower a program with that request. */
function lowered(source: string, target = PAL) {
  const result = lowerMachineProgram(trial(source, target));
  if (result.kind !== "complete") throw new Error(result.reason);
  return result.program;
}

/** Ask for an edited main of the endless program, and optionally for a changed whole program. */
function decide(
  edit: (main: MachineFunction) => MachineFunction,
  change: (whole: WholeProgram) => WholeProgram = (whole) => whole,
) {
  const input = trial(ENDLESS);
  const [main] = lowered(ENDLESS).functions;
  const [source] = input.program.semantic.functions;
  return omitUnreachableRestore(
    { ...input, program: change(input.program) },
    source!,
    [edit(main!)],
    [],
  );
}

/** Put one instruction at the start of main. */
const starting = (instruction: MachineInstruction) => (main: MachineFunction) => ({
  ...main,
  blocks: main.blocks.map((block, index) =>
    index === 0 ? { ...block, instructions: [instruction, ...block.instructions] } : block,
  ),
});

describe("leaving the restoration out of a program with only main", () => {
  it("should leave it out, and the saves with it, when main never returns", () => {
    const { c64Startup, functions, startup } = lowered(ENDLESS);
    expect(functions).toHaveLength(1);
    expect(c64Startup).toMatchObject({ restoreRequired: false, omitUnreadSaves: true });
    expect(startup.blocks.map(({ label }) => label)).toEqual(["startup.entry"]);
    expect(decide((main) => main)).toHaveLength(1);
  });

  it.each([
    ["returns on some path", program("while (true) { if (peek($C010) == 1) { return; } }")],
    ["leaves its loop", program("while (true) { if (peek($C010) == 1) { break; } }")],
    ["is an interrupt vector", program("pokew($0314, word(&main)); while (true) {}")],
    [
      "has its address in an initial value",
      program(
        "while (true) { if (data[0] == 9) { pokew($C200, word(own)); } }",
        "let own: fn(): void = &main;",
      ),
    ],
    [
      "has its address in a table",
      program(
        "while (true) { data[0] += 1; pokew($C200, word(table[data[0] & 1])); }",
        "let table: (fn(): void)[2] = [&main, &main];",
      ),
    ],
  ])("should keep it when main %s", (_reason, source) => {
    const { c64Startup, startup } = lowered(source);
    expect(c64Startup?.restoreRequired).toBeUndefined();
    expect(startup.blocks.map(({ label }) => label)).toContain("startup.restore");
  });

  it("should keep it on NTSC, where its output has not been checked", () => {
    const { c64Startup } = lowered(ENDLESS, "c64-ntsc-prg-kernal-6581");
    expect(c64Startup?.restoreRequired).toBeUndefined();
  });

  const { cpu } = trial(ENDLESS).profile;
  const address = (value: number) => ({ kind: "absolute", value }) as const;
  it.each([
    ["enters the firmware", machineInstruction(cpu, "jsr", "absolute", address(0xffe4))],
    ["jumps through a pointer", machineInstruction(cpu, "jmp", "indirect", address(0x0314))],
    ["returns through the stack", machineInstruction(cpu, "rts", "implied", null)],
    [
      "holds the address of the restoration",
      machineInstruction(cpu, "lda", "immediate", {
        kind: "label",
        label: "startup.restore",
        addressByte: "low",
      }),
    ],
  ])("should keep it when the machine code of main %s", (_reason, instruction) => {
    expect(decide(starting(instruction))).toBeNull();
  });

  it("should keep it when the program has an interrupt route", () => {
    const routed = decide(
      (main) => main,
      (whole) => {
        const { main } = whole.semantic;
        const route = { kind: "interrupt", function: main, variant: "irq", domain: "irq" };
        return { ...whole, roots: [...whole.roots, route as (typeof whole.roots)[number]] };
      },
    );
    expect(routed).toBeNull();
  });

  it("should not let a main that waits for a raster line be reordered without the sprite proof", () => {
    const { c64Startup, functions } = lowered(
      program("while (true) { while (peek($D012) != 251) {} poke($D020, 0); }"),
    );
    expect(functions).toHaveLength(1);
    expect(c64Startup?.restoreRequired).toBe(false);
    expect(functions[0]?.mayReorderRasterMain).toBeUndefined();
  });
});
