import { describe, expect, it } from "vitest";
import { borrowedLoopFixture } from "../../test-support/borrowed-loop-cycles-fixture.js";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";

describe("borrowed array stores in counted cycle paths", () => {
  it.each(["placed", "local", "both", "distinct"] as const)(
    "should price a complete in-range array loan from %s callers",
    (callers) => {
      const input = borrowedLoopFixture({ callers });
      expect(deriveEntryPathCycles(input.reference.shared.layout.program).kind).toBe("exact");
    },
  );

  it("should not assume the unchecked index is inside a one-element borrow", () => {
    const input = borrowedLoopFixture({ length: 1 });
    expect(deriveEntryPathCycles(input.reference.shared.layout.program)).toEqual({
      kind: "unknown",
    });
  });

  it.each([false, true])(
    "should price an unrelated byte-derived index using its own bound with bounds %s",
    (boundsCheck) => {
      const input = borrowedLoopFixture({ index: "word(peek($C300))", boundsCheck });
      const program = input.reference.shared.layout.program;
      const stores = program.functions.flatMap((fn) =>
        fn.blocks.flatMap((block) =>
          block.instructions.filter((i) =>
            i.storeLabel?.place?.path.some((part) => part.kind === "index"),
          ),
        ),
      );
      expect(stores).toHaveLength(1);
      expect(stores[0]!.storeLabel?.range).toMatchObject({ start: 0, end: 255 });
      expect(stores[0]!.storeLabel?.unboundedIndex).toBeUndefined();
      expect(deriveEntryPathCycles(program).kind).toBe("exact");
    },
  );

  it.each([false, true])(
    "should not substitute the counter for a bounded out-of-range index with bounds %s",
    (boundsCheck) => {
      const input = borrowedLoopFixture({ index: "word(peek($C300)) + 2000", boundsCheck });
      expect(deriveEntryPathCycles(input.reference.shared.layout.program)).toEqual({
        kind: "unknown",
      });
    },
  );

  it("should retain the independently measured foreground clocks for two guarded fills", () => {
    const input = effectFixture(
      `module Game;
struct Guarded { before: byte; cells: byte[2000]; after: byte; }
place(at: $4000) let placed: Guarded;
function fill(cells: byte[2000], value: byte): void {
  for (let i: word = 0; i < 2000; i += 1) { cells[i] = value; }
}
function main(): void {
  asm_sei();
  let local: Guarded;
  placed.before = $A5;
  placed.after = $5A;
  local.before = $A5;
  local.after = $5A;
  fill(placed.cells, 7);
  fill(local.cells, 9);
}`,
      "none",
      false,
    );
    expect(deriveEntryPathCycles(input.reference.shared.layout.program)).toEqual({
      kind: "exact",
      value: 241_143,
    });
  });

  it("should preserve legal aliases between two in-range borrowed objects", () => {
    const input = borrowedLoopFixture({ second: true });
    expect(deriveEntryPathCycles(input.reference.shared.layout.program).kind).toBe("exact");
  });

  it("should reuse the final certificate's real local/callee separation", () => {
    const input = borrowedLoopFixture();
    const program = input.reference.shared.layout.program;
    expect(program.cycleStorage).toBe(input.reference.shared.certificate.certificate);
    const local = program.certifiedStorage?.find(
      (request) => request.storageClass === "local" && request.type?.kind === "struct",
    );
    const counter = program.certifiedStorage?.find(
      (request) =>
        request.storageClass === "local" &&
        request.type?.kind === "scalar" &&
        request.type.name === "word",
    );
    expect(local?.lifetime.callsCrossed).toHaveLength(2);
    expect(
      program.cycleStorage?.interference.some(
        (edge) =>
          edge.reason === "call-overlap" &&
          ((edge.left === local?.id && edge.right === counter?.id) ||
            (edge.right === local?.id && edge.left === counter?.id)),
      ),
    ).toBe(true);
  });

  it("should price the independently closed original-loop candidate", () => {
    const input = borrowedLoopFixture({ closed: true });
    expect(deriveEntryPathCycles(input.candidate.shared.layout.program).kind).toBe("exact");
  });

  it("should retain unknown for an interrupt-visible borrowed object", () => {
    const input = effectFixture(
      `module Game;
import {setIRQ,restoreIRQ} from c64.system;
place(at:$4000) let cells:byte[2000];
interrupt function handler():void{cells[0]=peek($C300);}
function fill(a:byte[2000]):void{
  for(let i:word=0;i<2000;i+=1){a[i]=7;}
}
function main():void{
  setIRQ(&handler);asm_cli();fill(cells);asm_sei();restoreIRQ();
}`,
      "none",
      false,
    );
    expect(deriveEntryPathCycles(input.reference.shared.layout.program)).toEqual({
      kind: "unknown",
    });
  });
});
