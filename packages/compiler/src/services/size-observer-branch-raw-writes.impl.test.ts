import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineFunction } from "../machine/machine-types.js";
import { validateResidualEffects } from "./size-observer-effects.js";
import type { FinalObserverInput } from "./size-observers.js";
import { validateSizeObservers } from "./size-observers.js";

/** Close the real reference and an independently lowered candidate for one helper. */
function fixture(helper: string, bounds = false): FinalObserverInput {
  return effectFixture(
    `module Game;place(at: $C100) let held: byte;${helper}function main():void{held = peek($C301);report(peek($C300));poke($C2FF, held);}`,
    "size",
    bounds,
    "original",
  );
}

/** Observe one helper through every final observer. */
function observe(helper: string) {
  return validateSizeObservers(fixture(helper));
}

/** The refusal reason, or the completed kind when the candidate is accepted. */
function verdict(result: { readonly kind: string; readonly reason?: string }): string {
  return result.kind === "complete" ? "complete" : (result.reason ?? result.kind);
}

const ARMS =
  "function report(flag: byte): void { poke($C200, flag); if (flag == 0) { poke($C201, 17); } else { poke($C202, 34); } }";

type Block = MachineFunction["blocks"][number];

/** Rewrite the blocks of the candidate's final `report` routine; the reference stays genuine. */
function changeReport(
  input: FinalObserverInput,
  change: (blocks: readonly Block[]) => readonly Block[],
): FinalObserverInput {
  const shared = input.candidate.shared;
  const program = shared.layout.program;
  const functions = program.functions.map((fn) =>
    fn.sourceName === "Game.report" ? { ...fn, blocks: change(fn.blocks) } : fn,
  );
  return {
    ...input,
    candidate: {
      ...input.candidate,
      shared: { ...shared, layout: { ...shared.layout, program: { ...program, functions } } },
    },
  };
}

/** Whether an instruction is the `then` arm's store to $C201. */
function isThenStore(instruction: Block["instructions"][number]): boolean {
  return (
    instruction.opcode === "sta" &&
    instruction.operand?.kind === "absolute" &&
    instruction.operand.value === 0xc201
  );
}

/** The final block whose label ends with this source suffix. */
function blockEnding(blocks: readonly Block[], suffix: string): Block {
  const found = blocks.find(({ label }) => label.endsWith(suffix));
  if (found === undefined) throw new Error(`Expected a final block ending in ${suffix}`);
  return found;
}

describe("raw writes under loop-free branches", () => {
  it("should accept constant-address writes in both arms of a loop-free branch", () => {
    const result = observe(
      "function report(flag: byte): void { poke($C200, flag); if (flag == 0) { poke($C201, 17); } else { poke($C202, 34); } }",
    );
    expect(verdict(result)).toBe("complete");
  });

  it("should accept writes in nested loop-free branches that rejoin before returning", () => {
    const result = observe(
      "function report(flag: byte): void { if (flag == 0) { poke($C201, 17); if (flag == 0) { poke($C203, 1); } } else { poke($C202, 34); } poke($C204, flag); }",
    );
    expect(verdict(result)).toBe("complete");
  });

  it("should accept an arm that calls another routine between its raw writes", () => {
    const result = observe(
      "function mark(): void { poke($C203, 1); }function report(flag: byte): void { if (flag == 0) { poke($C201, 17); mark(); poke($C204, 2); } else { poke($C202, 34); } }",
    );
    expect(verdict(result)).toBe("complete");
  });

  it("should accept the same branch writes in a bounds-checked build", () => {
    expect(verdict(validateSizeObservers(fixture(ARMS, true)))).toBe("complete");
  });

  it.each([
    [
      "moves the then-arm store into the else arm",
      (blocks: readonly Block[]) => {
        const store = blockEnding(blocks, "if-true").instructions.find(isThenStore)!;
        return blocks.map((block) =>
          block.label.endsWith("if-true")
            ? { ...block, instructions: block.instructions.filter((i) => i !== store) }
            : block.label.endsWith("if-false")
              ? { ...block, instructions: [...block.instructions, store] }
              : block,
        );
      },
    ],
    [
      "drops the then-arm store",
      (blocks: readonly Block[]) =>
        blocks.map((block) => ({
          ...block,
          instructions: block.instructions.filter((i) => !isThenStore(i)),
        })),
    ],
    [
      "repeats the then-arm store after the arms rejoin",
      (blocks: readonly Block[]) => {
        const store = blockEnding(blocks, "if-true").instructions.find(isThenStore)!;
        return blocks.map((block) =>
          block.label.endsWith("if-end")
            ? { ...block, instructions: [store, ...block.instructions] }
            : block,
        );
      },
    ],
  ])("should refuse a candidate that %s", (_, change) => {
    const input = fixture(ARMS);
    expect(verdict(validateResidualEffects(input))).toBe("complete");
    expect(verdict(validateResidualEffects(changeReport(input, change)))).not.toBe("complete");
  });

  it("should keep refusing a raw write inside a loop that has no proved bound", () => {
    const result = observe(
      "function report(flag: byte): void { while (peek($C300) != flag) { poke($C201, 17); } }",
    );
    expect(verdict(result)).toBe(
      "Raw indirect calls, control flow, platform or asynchronous observations remain unproved",
    );
  });

  it("should refuse a branch write whose address is only known at run time", () => {
    const result = observe(
      "function report(flag: byte): void { if (flag == 0) { poke($C200 + word(peek($C303)), 17); } else { poke($C202, 34); } }",
    );
    expect(verdict(result)).toBe("Raw address has no proved ordinary-RAM envelope");
  });

  it("should refuse a branch write into a placed object", () => {
    const result = observe(
      "function report(flag: byte): void { if (flag == 0) { poke($C100, 17); } else { poke($C202, 34); } }",
    );
    expect(verdict(result)).toBe("Raw observation overlaps an actual original or selected object");
  });
});
