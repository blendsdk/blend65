import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";

const RECORD = `module Game;
struct Board { before: byte; cells: byte[600]; after: byte; }
struct Record { x: byte; y: byte; z: byte; }
struct Kept { before: byte; record: Record; after: byte; }
place(at: $4000) let board: Board;
place(at: $4300) let kept: Kept;
function fill(target: Board, value: byte): void {
  for (let i: word = 0; i < 600; i += 1) { target.cells[i] = value; }
}
function make(seed: byte): Record { return { x: seed, y: seed + 1, z: seed + 2 }; }
function main(): void {
  asm_sei();
  board.before = $A5; board.after = $5A;
  kept.before = $A5; kept.after = $5A;
  fill(board, 7);
  let record: Record = make(20);
  kept.record = record;
}`;

describe.each(["none", "size"] as const)("result and struct backing cycle proof in %s", (mode) => {
  it("should close both the returned record and borrowed struct field writes", () => {
    const input = effectFixture(RECORD, mode, false, mode === "size" ? "original" : undefined);
    const program =
      mode === "none"
        ? input.reference.shared.layout.program
        : input.candidate.shared.layout.program;
    expect(closedExecutionContext(program)).toMatchObject({
      codeStable: true,
      stackSafe: true,
      interruptsClosed: true,
    });
    expect(deriveEntryPathCycles(program).kind).toMatch(/^(exact|range)$/u);
  });
});
