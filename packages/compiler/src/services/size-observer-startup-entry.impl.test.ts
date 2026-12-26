import { describe, expect, it } from "vitest";
import { startupStateInstruction } from "../layout/startup-status.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineBlock, MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { selectTargetProfile } from "../target/profile.js";
import { expectedStartupEntry } from "./size-observer-c64-effects.js";

const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
if (selected.kind !== "complete") throw new Error("Expected the cooperative profile");
const { cpu } = selected.profile;

const implied = (opcode: string) => machineInstruction(cpu, opcode, "implied", null);
const immediate = (opcode: string, value: number) =>
  machineInstruction(cpu, opcode, "immediate", { kind: "immediate", value });
const read = (value: number) =>
  machineInstruction(cpu, "lda", value < 0x100 ? "zero-page" : "absolute", {
    kind: "absolute",
    value,
  });
const save = (byte: number) => startupStateInstruction(cpu, "sta", byte);
const saveStack = startupStateInstruction(cpu, "stx", 4);
const [php, pla, tsx, cld] = ["php", "pla", "tsx", "cld"].map(implied) as [
  MachineInstruction,
  MachineInstruction,
  MachineInstruction,
  MachineInstruction,
];
const clearA = immediate("lda", 0);
const clearX = immediate("ldx", 0);

const entryOf = (instructions: readonly MachineInstruction[]): MachineBlock => ({
  label: "startup.entry",
  instructions,
  terminator: { kind: "fallthrough", target: "main" },
});

/** Only the parts of a program that the expectation looks at. */
function programOf(
  instructions: readonly MachineInstruction[],
  c64Startup: { readonly restoreRequired: boolean; readonly omitUnreadSaves?: true },
): MachineProgram {
  const startup = { id: "startup", origin: 0x080d, blocks: [entryOf(instructions)] };
  return { startup, functions: [], data: [], c64Startup } as unknown as MachineProgram;
}

/** What the original entry has to become; undefined refuses every shorter entry. */
function expectation(
  original: readonly MachineInstruction[],
  chosen: readonly MachineInstruction[] = [],
  restoreRequired = false,
) {
  return expectedStartupEntry(
    entryOf(original),
    programOf(original, { restoreRequired: true }),
    programOf(chosen, { restoreRequired, omitUnreadSaves: true }),
  )?.instructions;
}

describe("the entry expected from a build without unread saves", () => {
  it("should leave out the saves with the loads, status copy and stack pointer behind them", () => {
    const original = [save(0), php, pla, save(3), tsx, saveStack, cld, read(0xd020), save(15)];
    expect(expectation([...original, clearA, clearX])).toEqual([cld, clearA, clearX]);
  });

  it.each([0x02, 0xd01d, 0xd020, 0xd02e])("should allow a dropped read of %d", (address) => {
    expect(expectation([read(address), save(0), clearA])).toEqual([clearA]);
  });

  it.each([
    ["the processor port", 0x01],
    ["the sprite collisions", 0xd01e],
    ["the background collisions", 0xd01f],
    ["an address behind the VIC registers", 0xd02f],
    ["a SID register", 0xd41b],
    ["the interrupt flags of CIA 1", 0xdc0d],
    ["the interrupt flags of CIA 2", 0xdd0d],
  ])("should refuse a dropped read of %s", (_name, address) => {
    expect(expectation([read(address), save(0), clearA])).toBeUndefined();
  });

  it("should keep a read that feeds no save, or whose value is used", () => {
    const alone = [read(0xdc0d), clearA];
    expect(expectation(alone)).toEqual(alone);
    const used = [read(0xdc0d), save(0), immediate("and", 1), clearA];
    expect(expectation(used)).toEqual([used[0], used[2], clearA]);
  });

  it("should never let go of one half of a status copy", () => {
    const lone = [pla, save(3), clearA];
    expect(expectation(lone)).toEqual([pla, clearA]);
    const apart = [php, cld, pla, save(3), clearA];
    expect(expectation(apart)).toEqual([php, cld, pla, clearA]);
    // A pull that saves nothing, and a copy whose value is still used, are no plain captures.
    expect(expectation([php, pla, cld, clearA])).toBeUndefined();
    expect(expectation([php, pla, save(3), immediate("and", 1)])).toBeUndefined();
  });

  it("should refuse every omission while a restoration or a read of the save area exists", () => {
    const original = [read(0xd020), save(0), clearA];
    expect(expectation(original, [clearA])).toEqual([clearA]);
    expect(expectation(original, [clearA], true)).toBeUndefined();
    const reading = [startupStateInstruction(cpu, "lda", 0)];
    expect(expectation(original, reading)).toBeUndefined();
  });
});
