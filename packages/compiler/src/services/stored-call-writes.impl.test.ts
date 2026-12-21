import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "../machine/machine-types.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";
import { storedCallWrites, storedRangesCover } from "./entry-stored-calls.js";
import { storedDirectAddress, storedWritesMemory } from "./entry-stored-writers.js";

/** An outer routine writes one global and calls an inner routine that writes another. */
const SOURCE = `module Game;
let first: byte = 0;
let second: byte = 0;
function inner(): void { second = peek($C100); }
function outer(): void { first = 1; inner(); }
function main(): void { outer(); }`;

/** Lower real source through the ordinary final-layout path. */
function placed(): MachineProgram {
  return effectFixture(SOURCE, "none", false).reference.shared.layout.program;
}

/** The emitted body of one source function. */
function body(program: MachineProgram, name: string): MachineFunction {
  const found = program.functions.find((fn) => fn.sourceName === `Game.${name}`);
  if (!found) throw new Error(`Missing body ${name}`);
  return found;
}

/** Every writing instruction of the program mapped to its one exact destination byte. */
function exactFootprints(
  program: MachineProgram,
): Map<MachineInstruction, readonly LoopWriteRange[] | undefined> {
  const footprints = new Map<MachineInstruction, readonly LoopWriteRange[] | undefined>();
  for (const fn of [program.startup, ...program.functions])
    for (const block of fn.blocks)
      for (const instruction of block.instructions) {
        if (!storedWritesMemory(instruction)) continue;
        const address = storedDirectAddress(program, instruction);
        footprints.set(
          instruction,
          address === undefined ? undefined : [{ start: address, length: 1 }],
        );
      }
  return footprints;
}

/** Replace one body's blocks, keeping every other body. */
function withBlocks(
  program: MachineProgram,
  name: string,
  edit: (blocks: readonly MachineBlock[]) => readonly MachineBlock[],
): MachineProgram {
  return {
    ...program,
    functions: program.functions.map((fn) =>
      fn.sourceName === `Game.${name}` ? { ...fn, blocks: edit(fn.blocks) } : fn,
    ),
  };
}

/** The final address of one global's only direct store in a body. */
function storedAddress(program: MachineProgram, name: string): number {
  const store = body(program, name)
    .blocks.flatMap((block) => block.instructions)
    .find((i) => i.opcode === "sta");
  const address = store === undefined ? undefined : storedDirectAddress(program, store);
  if (address === undefined) throw new Error(`Missing store in ${name}`);
  return address;
}

describe("call write summaries", () => {
  it("should union the callee's writes, its nested callee's writes and the stack page", () => {
    const program = placed();
    const written = storedCallWrites(
      program,
      body(program, "outer"),
      exactFootprints(program),
      () => true,
    );
    expect(written).toBeDefined();
    expect(storedRangesCover(written!, storedAddress(program, "outer"))).toBe(true);
    expect(storedRangesCover(written!, storedAddress(program, "inner"))).toBe(true);
    expect(storedRangesCover(written!, 0x1ff)).toBe(true);
    expect(storedRangesCover(written!, 0x4000)).toBe(false);
  });

  it("should give up when a reached writer has no known footprint", () => {
    const program = placed();
    const footprints = exactFootprints(program);
    const store = body(program, "inner")
      .blocks.flatMap((block) => block.instructions)
      .find((i) => i.opcode === "sta")!;
    footprints.set(store, undefined);
    expect(
      storedCallWrites(program, body(program, "outer"), footprints, () => true),
    ).toBeUndefined();
  });

  it("should give up when a reached instruction writes outside the inventory", () => {
    const program = placed();
    const footprints = exactFootprints(program);
    const store = body(program, "inner")
      .blocks.flatMap((block) => block.instructions)
      .find((i) => i.opcode === "sta")!;
    footprints.delete(store);
    expect(
      storedCallWrites(program, body(program, "outer"), footprints, () => true),
    ).toBeUndefined();
  });

  it("should give up on a raw jump and on an indirect dispatch block", () => {
    const program = placed();
    const footprints = exactFootprints(program);
    expect(storedCallWrites(program, body(program, "inner"), footprints, () => true)).toBeDefined();
    const jumping = withBlocks(program, "inner", ([entry, ...rest]) => [
      {
        ...entry!,
        instructions: [...entry!.instructions, { ...entry!.instructions[0]!, opcode: "jmp" }],
      },
      ...rest,
    ]);
    expect(
      storedCallWrites(jumping, body(jumping, "inner"), footprints, () => true),
    ).toBeUndefined();
    const dispatching = withBlocks(program, "inner", ([entry, ...rest]) => [
      { ...entry!, indirectTargets: [] },
      ...rest,
    ]);
    expect(
      storedCallWrites(dispatching, body(dispatching, "inner"), footprints, () => true),
    ).toBeUndefined();
  });

  it("should give up when the proof budget runs out", () => {
    const program = placed();
    expect(
      storedCallWrites(program, body(program, "outer"), exactFootprints(program), () => false),
    ).toBeUndefined();
  });
});
