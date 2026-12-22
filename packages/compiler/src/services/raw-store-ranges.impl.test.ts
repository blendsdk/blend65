import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { cycleWriteAddress } from "./entry-write-address.js";
import { cycleWriteAssumptions } from "./entry-cycle-assumptions.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { deriveProgramPathCycles } from "./entry-path-cycles.js";
import { placedWriteDisjoint } from "./entry-loop-memory.js";

/** Lower ordinary raw stores through the real allocator, binder and layout. */
function placed(body: string, mode: "none" | "size" = "none"): MachineProgram {
  const fixture = effectFixture(
    `module Game;
function main(): void { asm_sei(); ${body} while (true) {} }`,
    mode,
    false,
    mode === "size" ? "original" : undefined,
  );
  return mode === "size"
    ? fixture.candidate.shared.layout.program
    : fixture.reference.shared.layout.program;
}

/** Raw byte writers, not their pointer setup or ordinary private scalar stores. */
function stores(program: MachineProgram): readonly MachineInstruction[] {
  return program.functions.flatMap((fn) =>
    fn.blocks.flatMap((block) =>
      block.instructions.filter((step) =>
        step.memory.some((effect) => effect.kind === "write" && effect.volatile),
      ),
    ),
  );
}

describe.each(["none", "size"] as const)("source-bounded raw writes in %s", (mode) => {
  it.each([
    ["while", "let i: word = 0; while (i < 1000) { poke($D800 + i, 1); i += 1; }"],
    ["for", "for (let i: word = 0; i < 1000; i += 1) { poke($D800 + i, 1); }"],
  ])("should authenticate the guarded word address in a %s loop", (_kind, body) => {
    const program = placed(body, mode);
    const raw = stores(program);
    expect(raw).toHaveLength(1);
    expect(cycleWriteAddress(program, raw[0]!)).toEqual({
      kind: "bounded",
      ranges: [{ start: 0xd800, end: 0xdbe7 }],
    });
    expect(cycleWriteAssumptions(program)).toEqual([]);
    expect(closedExecutionContext(program)?.codeStable).toBe(true);
    expect(
      deriveProgramPathCycles(program).find(({ pathId }) =>
        pathId.startsWith("steady-state.iteration:"),
      )?.cycles,
    ).toEqual({ kind: "exact", value: 3 });
  });

  it("should preserve two independently emitted stores after a byte guard", () => {
    const program = placed(
      `let cell: byte = 0;
while (cell < 8) {
  poke($0C00 + word(cell), 1);
  poke($D800 + word(cell), 2);
  cell += 1;
}`,
      mode,
    );
    const raw = stores(program);
    expect(raw).toHaveLength(2);
    expect(raw.map((step) => cycleWriteAddress(program, step).kind)).toEqual([
      "bounded",
      "bounded",
    ]);
    expect(closedExecutionContext(program)?.codeStable).toBe(true);
    expect(cycleWriteAssumptions(program)).toEqual([]);
  });

  it("should retain wrapped port and vector bytes as protected obligations", () => {
    const program = placed("let i: word = peekw($C100) & 7; poke($FFFC + i, 1);", mode);
    const writer = stores(program)[0]!;
    expect(writer.storeLabel?.range).toMatchObject({ start: 0xfffc, end: 0x10003 });
    expect(cycleWriteAddress(program, writer).kind).not.toBe("unbounded");
    expect(placedWriteDisjoint(writer, 0, 2, program)).toBe(false);
    expect(placedWriteDisjoint(writer, 0xfffc, 4, program)).toBe(false);
    expect(cycleWriteAssumptions(program)).toEqual([]);
  });

  it("should discard a guard fact after the counter changes before the store", () => {
    const program = placed(
      `let i: word = 0;
while (i < 8) { i = $F000; poke($3000 + i, 1); break; }`,
      mode,
    );
    expect(placedWriteDisjoint(stores(program)[0]!, 0x2000, 1, program)).toBe(false);
    expect(cycleWriteAssumptions(program)).toEqual([]);
  });

  it("should not use a guard that does not dominate the store", () => {
    const program = placed(
      `let i: word = peekw($C100);
if (i < 8) { poke($D020, 1); }
poke($2000 + i, 2);`,
      mode,
    );
    const destination = stores(program).at(-1)!;
    const proof = cycleWriteAddress(program, destination);
    if (proof.kind === "bounded")
      expect(proof.ranges.some(({ start, end }) => start <= 0x2008 && end >= 0x2008)).toBe(true);
    else expect(proof.kind).not.toBe("bounded");
  });

  it("should refuse a source-bounded write covering private pointer homes, never assume it away", () => {
    const program = placed("let i: word = peekw($C100); if (i < 8) { poke($0002 + i, 1); }", mode);
    const writer = stores(program)[0]!;
    expect(writer.storeLabel?.range).toMatchObject({ start: 2, end: 9 });
    expect(cycleWriteAddress(program, writer).kind).not.toBe("unbounded");
    expect(placedWriteDisjoint(writer, 2, 8, program)).toBe(false);
    expect(cycleWriteAssumptions(program)).toEqual([]);
    expect(closedExecutionContext(program)?.codeStable).toBe(false);
  });

  it("should retain the stack obligation for a bounded raw write", () => {
    const program = placed("let i: word = peekw($C100); if (i < 8) { poke($0100 + i, 1); }", mode);
    const writer = stores(program)[0]!;
    expect(placedWriteDisjoint(writer, 0x100, 0x100, program)).toBe(false);
    expect(cycleWriteAssumptions(program)).toEqual([]);
    expect(closedExecutionContext(program)?.stackSafe).toBe(false);
  });

  it("should include both bytes of a guarded raw word write", () => {
    const program = placed("let i: word = peekw($C100) & 7; pokew($3000 + i, $1234);", mode);
    const raw = stores(program);
    expect(raw).toHaveLength(2);
    for (const writer of raw)
      expect(cycleWriteAddress(program, writer)).toEqual({
        kind: "bounded",
        ranges: [{ start: 0x3000, end: 0x3008 }],
      });
    expect(cycleWriteAssumptions(program)).toEqual([]);
  });

  it("should not lose a protected byte when the second word byte wraps", () => {
    const program = placed("let i: word = peekw($C100) & 3; pokew($FFFC + i, $1234);", mode);
    const raw = stores(program);
    expect(raw).toHaveLength(2);
    for (const writer of raw) {
      expect(writer.storeLabel?.range).toMatchObject({ start: 0xfffc, end: 0x10000 });
      expect(cycleWriteAddress(program, writer).kind).not.toBe("unbounded");
      expect(placedWriteDisjoint(writer, 0, 1, program)).toBe(false);
    }
    expect(cycleWriteAssumptions(program)).toEqual([]);
  });
});

describe("final raw-range authentication", () => {
  it.each(["copied range", "changed pointer", "bypassed guard"] as const)(
    "should refuse a %s instead of trusting the original source bound",
    (change) => {
      const original = placed("let i: word = 0; while (i < 1000) { poke($D800 + i, 1); i += 1; }");
      const store = stores(original)[0]!;
      expect(cycleWriteAddress(original, store).kind).toBe("bounded");
      const changed: MachineProgram = {
        ...original,
        functions: original.functions.map((fn) => ({
          ...fn,
          blocks: fn.blocks.map((block) => ({
            ...block,
            ...(change === "bypassed guard" &&
            block.terminator.kind === "branch" &&
            (block.terminator.target.endsWith(":while-body") ||
              block.terminator.fallthrough.endsWith(":while-body"))
              ? {
                  terminator: {
                    kind: "jump" as const,
                    opcode: "jmp",
                    target: block.terminator.target.endsWith(":while-body")
                      ? block.terminator.target
                      : block.terminator.fallthrough,
                    cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
                  },
                }
              : {}),
            instructions: block.instructions.map((step) =>
              step !== store
                ? step
                : change === "copied range"
                  ? {
                      ...step,
                      storeLabel: { ...step.storeLabel!, range: { ...step.storeLabel!.range! } },
                    }
                  : change === "changed pointer"
                    ? { ...step, operand: { kind: "absolute" as const, value: 6 } }
                    : step,
            ),
          })),
        })),
      };
      const current = stores(changed)[0]!;
      expect(cycleWriteAddress(changed, current).kind).not.toBe("bounded");
    },
  );
});
