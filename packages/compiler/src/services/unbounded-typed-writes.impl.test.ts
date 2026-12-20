import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { cycleWriteAssumptions } from "./entry-cycle-assumptions.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";
import { cycleWriteAddress } from "./entry-write-address.js";

/** Lower real unchecked source through storage closure and final placement. */
function placed(
  selection = "peekw($C100)",
  checked = false,
  compound = false,
  guard?: number,
): MachineProgram {
  return effectFixture(
    `module Game;
struct Grid { before: byte; cells: byte[200]; after: byte; }
place(at: $4000) let grid: Grid;
function main(): void {
  asm_sei();
  let index: word = ${selection};
   ${guard === undefined ? "" : `if (index < ${guard}) {`}
   grid.cells[index] ${compound ? "|=" : "="} 9;
   ${guard === undefined ? "" : "}"}
}`,
    "none",
    checked,
  ).reference.shared.layout.program;
}

/** Select the actual indexed destination, not its index variable or pointer setup. */
function indexedStore(program: MachineProgram): MachineInstruction {
  const stores = program.functions.flatMap((fn) =>
    fn.blocks.flatMap((block) =>
      block.instructions.filter((instruction) =>
        instruction.storeLabel?.place?.path.some((part) => part.kind === "index"),
      ),
    ),
  );
  expect(stores).toHaveLength(1);
  return stores[0]!;
}

/** Keep all other placed instructions and source certificates unchanged. */
function changeStore(
  program: MachineProgram,
  change: (instruction: MachineInstruction) => MachineInstruction,
  store = indexedStore(program),
): MachineProgram {
  return {
    ...program,
    functions: program.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((instruction) =>
          instruction === store ? change(instruction) : instruction,
        ),
      })),
    })),
  };
}

describe("unchecked typed-index cycle assumptions", () => {
  it("should authenticate a real full-word input without assuming that it is in bounds", () => {
    const program = placed();
    const store = indexedStore(program);
    expect(store.storeLabel?.range).toBeUndefined();
    expect(store.storeLabel?.unboundedIndex).toBeDefined();
    expect(cycleWriteAddress(program, store)).toEqual({ kind: "unbounded" });
    expect(closedExecutionContext(program)).toMatchObject({
      codeStable: true,
      stackSafe: true,
      interruptsClosed: true,
      mapping: 6,
    });
    expect(deriveEntryPathCycles(program).kind).not.toBe("unknown");
    const assumptions = cycleWriteAssumptions(program);
    expect(assumptions).toHaveLength(1);
    expect(assumptions[0]).toMatchObject({
      kind: "assumption",
      owner: { kind: "function", id: "src/game.blend::Game.main" },
      sourceSites: [
        {
          path: "src/game.blend",
          startByte: store.source!.start,
          endByte: store.source!.end,
        },
      ],
      dependencyIds: [],
    });
  });

  it("should retain the reused pointer recipe of an unchecked read/modify/write", () => {
    const program = placed("peekw($C100)", false, true);
    const store = indexedStore(program);
    expect(store.storeLabel?.unboundedIndex).toBeDefined();
    expect(store.storeLabel?.formation?.length).toBeGreaterThan(1);
    expect(cycleWriteAddress(program, store)).toEqual({ kind: "unbounded" });
    expect(deriveEntryPathCycles(program).kind).not.toBe("unknown");
    expect(cycleWriteAssumptions(program)).toHaveLength(1);
  });

  it.each([
    ["byte input", "word(peek($C100))"],
    ["known out-of-object bound", "peekw($C100) & $01FF"],
    ["bounded wrapping product", "(peekw($C100) & 39) * 2000"],
    ["masked arithmetic", "(peekw($C100) & 3) * 40 + word(peek($C102) & 7)"],
  ])("should not replace a proved %s with an assumption", (_name, selection) => {
    const program = placed(selection);
    expect(indexedStore(program).storeLabel?.unboundedIndex).toBeUndefined();
    expect(cycleWriteAssumptions(program)).toEqual([]);
  });

  it("should price branch-free masked arithmetic through the existing numeric proof", () => {
    const program = placed("(peekw($C100) & 3) * 40 + word(peek($C102) & 7)");
    expect(indexedStore(program).storeLabel?.range).toMatchObject({ start: 1, end: 128 });
    expect(deriveEntryPathCycles(program).kind).not.toBe("unknown");
  });

  it("should not label a checked full-width access as an assumption", () => {
    const program = placed("peekw($C100)", true);
    expect(indexedStore(program).storeLabel?.unboundedIndex).toBeUndefined();
    expect(cycleWriteAssumptions(program)).toEqual([]);
  });

  it.each([200, 8000])("should keep a dominating index guard of %i out of assumptions", (limit) => {
    const program = placed("peekw($C100)", false, false, limit);
    expect(indexedStore(program).storeLabel?.unboundedIndex).toBeUndefined();
    expect(cycleWriteAssumptions(program)).toEqual([]);
    expect(cycleWriteAddress(program, indexedStore(program)).kind).not.toBe("unbounded");
  });

  it.each([
    ["I/O", "$D012"],
    ["visible ROM", "$E100"],
    ["processor port", "$0000"],
    ["hardware stack", "$0100"],
  ])("should retain every obligation for an index read from %s", (_kind, address) => {
    const program = placed(`peekw(${address})`);
    expect(cycleWriteAddress(program, indexedStore(program)).kind).not.toBe("unbounded");
    expect(cycleWriteAssumptions(program)).toEqual([]);
    expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
  });

  it("should not use an input word overlapped by a recovered writer", () => {
    const program = effectFixture(
      `module Game;
place(at: $4000) let cells: byte[200];
function main(): void {
  asm_sei();
  poke($C100, 1);
  let index: word = peekw($C100);
  cells[index] = 9;
}`,
      "none",
      false,
    ).reference.shared.layout.program;
    expect(cycleWriteAddress(program, indexedStore(program)).kind).not.toBe("unbounded");
    expect(cycleWriteAssumptions(program)).toEqual([]);
  });

  it.each(["shortened", "replaced"] as const)(
    "should reject a %s recipe even when it still matches the final store",
    (kind) => {
      const program = changeStore(placed(), (instruction) => {
        const label = instruction.storeLabel!;
        return {
          ...instruction,
          storeLabel: {
            ...label,
            formation: kind === "shortened" ? [label.formation!.at(-1)!] : [...label.formation!],
          },
        };
      });
      expect(cycleWriteAddress(program, indexedStore(program)).kind).toBe("unknown");
      expect(cycleWriteAssumptions(program)).toEqual([]);
    },
  );

  it("should reject a copied certificate even with the original public fields and homes", () => {
    const original = placed();
    const program = { ...original, cycleStorage: { ...original.cycleStorage! } };
    expect(cycleWriteAddress(program, indexedStore(program)).kind).toBe("unknown");
    expect(cycleWriteAssumptions(program)).toEqual([]);
  });

  it("should not let a missing word-byte label fall back to another byte's source proof", () => {
    const original = effectFixture(
      `module Game;
place(at: $4000) let cells: word[200];
function main(): void { asm_sei(); let index: word = peekw($C100); cells[index] = 9; }`,
      "none",
      false,
    ).reference.shared.layout.program;
    const target = original.functions
      .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
      .find(
        (instruction) =>
          instruction.storeLabel?.byte === 1 &&
          instruction.storeLabel.place?.path.some((part) => part.kind === "index"),
      )!;
    expect(target).toBeDefined();
    const { storeLabel: _label, ...plain } = target;
    const program = changeStore(original, () => plain, target);
    expect(cycleWriteAddress(program, plain).kind).toBe("unknown");
    expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
  });

  it("should retain the stack obligation when a bounded store wraps into page one", () => {
    const program = effectFixture(
      `module Game;
place(at: $BFFF) let cells: byte[1];
function main(): void {
  asm_sei();
  for (let column: word = 38; column < 39; column += 1) {
    let base: word = column * 2000;
    for (let band: word = 20; band < 21; band += 1) {
      for (let line: word = 0; line < 1; line += 1) {
        cells[base + band * 320 + line] = 9;
      }
    }
  }
}`,
      "none",
      false,
    ).reference.shared.layout.program;
    expect((0xbfff + ((38 * 2000) & 65535) + 20 * 320) & 65535).toBe(0x01df);
    expect(indexedStore(program).storeLabel?.unboundedIndex).toBeUndefined();
    expect(cycleWriteAddress(program, indexedStore(program)).kind).not.toBe("unbounded");
    expect(cycleWriteAssumptions(program)).toEqual([]);
    expect(closedExecutionContext(program)?.stackSafe).not.toBe(true);
    expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
  });

  it.each(["packet", "place", "recipe", "source"] as const)(
    "should reject a store with a copied or missing %s association",
    (part) => {
      const original = placed();
      const program = changeStore(original, (instruction) => {
        const label = instruction.storeLabel!;
        if (part === "packet")
          return {
            ...instruction,
            storeLabel: { ...label, unboundedIndex: { ...label.unboundedIndex! } },
          };
        if (part === "place")
          return { ...instruction, storeLabel: { ...label, place: { ...label.place! } } };
        if (part === "source") {
          const source = { ...instruction.source! };
          // Keep the copied recipe consistent with the instruction, so the
          // independent association with the source store must reject it.
          return {
            ...instruction,
            source,
            storeLabel: {
              ...label,
              formation: label.formation!.map((step, index, steps) =>
                index === steps.length - 1 ? { ...step, source } : step,
              ),
            },
          };
        }
        const { formation: _formation, ...withoutRecipe } = label;
        return { ...instruction, storeLabel: withoutRecipe };
      });
      expect(cycleWriteAddress(program, indexedStore(program)).kind).toBe("unknown");
      expect(cycleWriteAssumptions(program)).toEqual([]);
      expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
    },
  );
});
