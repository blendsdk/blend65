import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { cycleWriteAddress } from "./entry-write-address.js";
import { cycleWriteAssumptions } from "./entry-cycle-assumptions.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { placedWriteDisjoint } from "./entry-loop-memory.js";

/** Lower the real helper and caller; no synthesized source packet grants eligibility. */
function fixture(calls: string, forward = false) {
  const program = effectFixture(
    `module Game;
place(at: $BFFF) let cells: byte[1];
function put(index: word): void { cells[index] = 9; }
${forward ? "function forward(index: word): void { put(index); }" : ""}
function main(): void {
  asm_sei();
  let index: word = peekw($C100);
  ${calls}
}`,
    "none",
    false,
  ).reference.shared.layout.program;
  const stores = program.functions.flatMap((fn) =>
    fn.blocks.flatMap((block) =>
      block.instructions.filter((instruction) =>
        instruction.storeLabel?.place?.path.some((part) => part.kind === "index"),
      ),
    ),
  );
  expect(stores).toHaveLength(1);
  return { program, store: stores[0]! };
}

describe("caller guards deny opaque helper-index assumptions", () => {
  it.each([
    "if (index < $4200) { put(index); }",
    "if (index < $4200) { put(index); } put(index);",
    "put(index); if (index < $4200) { put(index); }",
    "if (index >= $4200) {} else { put(index); }",
    "if (index < $4200) { let copy: word = index; put(copy); }",
  ])("should retain every stack obligation for %s", (calls) => {
    const { program, store } = fixture(calls);
    // A real value admitted by the caller wraps this placed write into page one.
    expect(0x41e0).toBeLessThan(0x4200);
    expect((0xbfff + 0x41e0) & 0xffff).toBe(0x01df);
    expect(cycleWriteAddress(program, store).kind).not.toBe("unbounded");
    const context = closedExecutionContext(program);
    expect(placedWriteDisjoint(store, 0x100, 0x100, program, context?.guarded.writes)).toBe(false);
    expect(context?.stackSafe).not.toBe(true);
    expect(cycleWriteAssumptions(program)).toEqual([]);
  });

  it("should pass the denial through a scalar forwarding helper", () => {
    const { program, store } = fixture("if (index < $4200) { forward(index); }", true);
    expect(cycleWriteAddress(program, store).kind).not.toBe("unbounded");
    expect(cycleWriteAssumptions(program)).toEqual([]);
  });

  it.each([
    "let writer: fn(word): void = &put; if (index < $4200) { writer(index); }",
    "put(index); let writer: fn(word): void = &put; if (index < $4200) { writer(index); }",
  ])("should deny every resolved target of a guarded indirect call in %s", (calls) => {
    const { program, store } = fixture(calls);
    expect(cycleWriteAddress(program, store).kind).not.toBe("unbounded");
    expect(cycleWriteAssumptions(program)).toEqual([]);
  });

  it.each([
    "put(index);",
    "put(index); if (index < $4200) { asm_nop(); }",
    "if (peek($C102) != 0) { put(index); }",
  ])("should keep positive RAM-input eligibility for %s", (calls) => {
    const { program, store } = fixture(calls);
    expect(cycleWriteAddress(program, store).kind).toBe("unbounded");
    expect(cycleWriteAssumptions(program)).toHaveLength(1);
  });
});
