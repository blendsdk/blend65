import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { tryBorrowedFill } from "./borrowed-fill-selection.js";
import { machineFunctionSegments } from "./debug-machine-ranges.js";
import { validSharedStorageProvenance } from "./shared-storage.js";

/** Keep the same candidates and calls while changing one source observer at a time. */
function source(buffer = "$4801", globals = "", after = "", extra = ""): string {
  return `module Game;
place(at: ${buffer}) let buffer: byte[300];
${globals}
function clear(data: byte[300]): void {
    for (let i: word = 0; i < 300; i += 1) {
        data[i] = $a5;
        ${extra}
    }
}
function main(): void {
    clear(buffer);
    ${after}
}`;
}

describe("borrowed fill admission", () => {
  it.each([false, true])(
    "binds the selected program and retains the borrow with bounds checks %s",
    (checks) => {
      const { reference } = effectFixture(source(), "none", checks);
      const candidate = tryBorrowedFill(reference);
      if (candidate.kind !== "feasible") throw new Error("Missing selectable direct fill");
      expect(candidate).not.toBe(reference);
      const { checked, shared } = candidate;
      expect(
        validSharedStorageProvenance(
          checked.lowered.program,
          checked.lowered.binder,
          shared,
          checked.profile,
        ),
      ).toBe(true);

      const semantic = checked.program.semantic.functions.find(({ name }) => name === "Game.clear");
      const body = shared.layout.program.functions.find(
        ({ sourceFunction }) => sourceFunction === semantic?.id,
      );
      if (semantic === undefined || body === undefined) throw new Error("Missing selected clear");
      const [parameter] = semantic.parameters;
      const request = shared.certificate.inventory.requests.find(
        ({ owner, binding }) => owner === semantic.id && binding === parameter?.id,
      );
      if (request === undefined) throw new Error("Missing borrow lifetime");
      const segments = machineFunctionSegments(body, semantic);
      const stores = body.blocks.flatMap((block) => {
        let pc = block.origin!;
        return block.instructions.flatMap((instruction) => {
          const address = pc;
          pc += instruction.cost.bytes;
          return instruction.opcode === "sta" && instruction.mode === "indirect-indexed-y"
            ? [address]
            : [];
        });
      });
      expect(stores).toHaveLength(2);
      for (const address of [body.origin, ...stores]) {
        const segment = segments.find(({ start }) => start === address);
        expect(segment?.operation).not.toBeNull();
        expect(request.lifetime.liveAt).toContainEqual({
          block: segment?.block,
          operation: segment?.operation,
        });
      }
      expect(body.executionContext?.domain).toBe("main");
      expect(body.unmaterializedHomes).toHaveLength(1);
      expect(body.blocks.some(({ label }) => label.endsWith(".bounds.stop"))).toBe(false);
    },
  );

  it.each([
    ["$4801", 256 - (600 % 256)],
    ["$C001", 0],
  ])(
    "moves the tail first only when the extra dummy read from %s stays in RAM",
    (address, initialY) => {
      const { reference } = effectFixture(source(address).replaceAll("300", "600"), "none", false);
      const candidate = tryBorrowedFill(reference);
      if (candidate.kind !== "feasible") throw new Error("Missing selectable direct fill");
      expect(candidate).not.toBe(reference);
      const body = candidate.shared.layout.program.functions.find(
        ({ sourceName }) => sourceName === "Game.clear",
      );
      const setup = body?.blocks[0]?.instructions.find(({ opcode }) => opcode === "ldy");
      expect(setup?.operand).toEqual({ kind: "immediate", value: initialY });
    },
  );

  it("keeps the original layout when an uninstalled handler's address is published", () => {
    const text = source(
      "$4801",
      "interrupt function handler(): void { asm_nop(); }",
      "pokew($C000, word(&handler));",
    );
    const { reference } = effectFixture(text, "none", false);
    expect(tryBorrowedFill(reference) === reference).toBe(true);
  });

  it.each([
    [
      "a numeric address is published",
      source("$4801", "let marker: byte = 0;", "pokew($C000, &marker);"),
    ],
    ["a raw read observes the linked image", source("$4801", "", "poke($C000, peek($080D));")],
    ["the destination crosses into a banked window", source("$9F01")],
    ["a timing-sensitive register is read", source("$4801", "", "poke($C000, peek($D012));")],
    [
      "an extra direct call is in the loop",
      source("$4801", "function signal(): void { asm_nop(); }", "", "signal();"),
    ],
  ])("keeps the original loop when %s", (_reason, text) => {
    const { reference } = effectFixture(text, "none", false);
    expect(tryBorrowedFill(reference)).toBe(reference);
  });
});
