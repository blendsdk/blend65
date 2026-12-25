import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { spriteSuffixCostFixture } from "../../test-support/sprite-suffix-cost-fixture.js";
import { machineCost, machineState } from "../machine/lower-control.js";
import type { MachineFunction } from "../machine/machine-types.js";
import { deriveFixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { orderedScreenFills, rawOrdinalRows } from "../semantic/ordered-raw-writes.js";
import type { CpuFacts } from "../target/nmos6510.js";
import { validateResidualEffects } from "../../test-support/observer-fill-proofs.js";
import type { FinalObserverInput } from "./size-observers.js";
import { closeSizeCandidate, sizeSelectionPlans } from "./size-selection.js";

/** Close the real recipe before substituting a machine-level counterexample. */
function selected(source: string, pages: boolean, pointers = false) {
  const { checked, reference } = effectFixture(`module Game; function main(): void { ${source} }`);
  const [original] = sizeSelectionPlans({ checked });
  if (original === undefined) throw new Error("Missing original recipe");
  const loops = deriveFixedLoopFacts(checked.program, undefined, true);
  const sourceFacts = {
    ...original.sourceFacts,
    ...(pages
      ? {
          orderedScreenFills: orderedScreenFills(checked.program, loops),
          ...(pointers ? { orderedScreenFillUsesPointers: true as const } : {}),
        }
      : { rawOrdinalRows: rawOrdinalRows(loops) }),
  };
  const result = closeSizeCandidate({
    checked,
    reference,
    plan: { ...original, sourceFacts },
  });
  if (result.kind !== "complete") throw new Error(`Expected a closed ${pages ? "fill" : "row"}`);
  const { shared, pipeline } = result.value;
  return observePlaced({ checked, reference, candidate: { shared, lowered: pipeline.lowered } });
}

/** Hold the layout fixed while injecting a counterexample at the residual observer. */
function observePlaced({ checked, reference, candidate }: FinalObserverInput) {
  const { shared } = candidate;
  expect(validateResidualEffects({ checked, reference, candidate }).kind).toBe("complete");
  return (replace: (fn: MachineFunction, cpu: CpuFacts) => MachineFunction) =>
    validateResidualEffects({
      checked,
      reference,
      candidate: {
        ...candidate,
        shared: {
          ...shared,
          layout: {
            ...shared.layout,
            program: {
              ...shared.layout.program,
              functions: shared.layout.program.functions.map((fn) =>
                replace(fn, checked.profile.cpu),
              ),
            },
          },
        },
      },
    });
}

/** Reuse the actual selected draw, including its body order and private pointer homes. */
function selectedDrawing() {
  const room = readFileSync(
    new URL("../../../../examples/ledge-room/src/room.blend", import.meta.url),
    "utf8",
  );
  const { checked, reference, frameCandidate } = spriteSuffixCostFixture(room);
  const { shared, pipeline } = frameCandidate(
    ":drawing-bias-fill:private-byte-arguments:guarded-support:sprite-between-bodies",
  );
  return observePlaced({ checked, reference, candidate: { shared, lowered: pipeline.lowered } });
}

let drawingObserver: ReturnType<typeof selectedDrawing> | undefined;

describe("final ordered screen write evidence", () => {
  it("rejects loading the high counter byte instead of the certified low index", () => {
    const verify = selected(
      `let column: word = 0;
       while (column < 40) { poke($0720 + column, 160); column = column + 1; }`,
      false,
    );
    let replaced = false;
    const result = verify((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((instruction) => {
          if (
            instruction.opcode !== "ldx" ||
            instruction.operand?.kind !== "absolute" ||
            !instruction.observerOrigins?.some(({ recipe }) => recipe === "raw-indexed")
          )
            return instruction;
          replaced = true;
          return {
            ...instruction,
            operand: { ...instruction.operand, value: instruction.operand.value + 1 },
          };
        }),
      })),
    }));
    expect(replaced).toBe(true);
    expect(result).toMatchObject({
      kind: "rejected",
      reason: "Raw row does not load the certified low byte of its word counter",
    });
  });

  it("rejects a return path redirected into the index setup", () => {
    const verify = selected(
      `let cell: word = 0;
       while (cell < 257) { poke($0400 + cell, 32); poke($D800 + cell, 1); cell = cell + 1; }`,
      true,
    );
    let replaced = false;
    const result = verify((fn, cpu) => {
      const owner = fn.observerBlocks?.find(([block]) => block.terminator.kind === "branch");
      const exit = fn.observerBlocks?.find(([block]) => block.terminator.kind === "return");
      const setupLabel = owner?.[1][0];
      const exitLabel = exit?.[1][0];
      if (setupLabel === undefined || exitLabel === undefined) return fn;
      return {
        ...fn,
        blocks: fn.blocks.map((block) => {
          if (block.label !== exitLabel) return block;
          replaced = true;
          return {
            ...block,
            terminator: {
              kind: "jump",
              opcode: "jmp",
              target: setupLabel,
              cost: machineCost(cpu, "jmp", "absolute"),
            },
          };
        }),
      };
    });
    expect(replaced).toBe(true);
    expect(result).toMatchObject({
      kind: "error",
      reason: "Original emitted control leaves its source continuation",
    });
  });

  it("rejects a preheader edge that bypasses the word reset", () => {
    const verify = selected(
      `let column: word = 0;
       while (column < 40) { poke($0720 + column, 160); column = column + 1; }`,
      false,
    );
    let replaced = false;
    const result = verify((fn, cpu) => {
      const associations = fn.observerBlocks ?? [];
      const header = associations.find(([block]) => block.terminator.kind === "branch");
      const preheader = associations.find(
        ([block]) =>
          block.terminator.kind === "jump" &&
          block.terminator.target === header?.[0].id &&
          block.operations.some(({ kind }) => kind === "store"),
      );
      const headerLabel = header?.[1][0];
      const originalLabel = preheader?.[1][0];
      const original = fn.blocks.find((block) => block.label === originalLabel);
      if (headerLabel === undefined || original?.origin === undefined || preheader === undefined)
        return fn;
      const resetLabel = `${original.label}.reset-control`;
      replaced = true;
      return {
        ...fn,
        observerBlocks: associations.map(([source, labels]) =>
          source === preheader[0] ? [source, [...labels, resetLabel]] : [source, labels],
        ),
        blocks: fn.blocks.flatMap((block) =>
          block !== original
            ? [block]
            : [
                {
                  ...block,
                  instructions: [],
                  terminator: {
                    kind: "branch",
                    opcode: "bne",
                    target: headerLabel,
                    fallthrough: resetLabel,
                    uses: machineState([], ["z"]),
                    cost: machineCost(cpu, "bne", "relative"),
                  },
                },
                { ...original, label: resetLabel, origin: original.origin! + 2 },
              ],
        ),
      };
    });
    expect(replaced).toBe(true);
    expect(result).toMatchObject({
      kind: "rejected",
      reason: "Raw loop reset must complete before any preheader branch",
    });
  });

  it("rejects changing the color pointer's low byte on the page-advance edge", () => {
    const verify = selected(
      `let cell: word = 0;
       while (cell < 1000) { poke($0400 + cell, 32); poke($D800 + cell, 1); cell = cell + 1; }`,
      true,
      true,
    );
    let replaced = false;
    const result = verify((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((instruction) => {
          if (
            instruction.opcode !== "inc" ||
            instruction.mode !== "zero-page" ||
            instruction.operand?.kind !== "absolute"
          )
            return instruction;
          replaced = true;
          return {
            ...instruction,
            operand: { ...instruction.operand, value: instruction.operand.value - 1 },
          };
        }),
      })),
    }));
    expect(replaced).toBe(true);
    expect(result).toMatchObject({
      kind: "rejected",
      reason: "Screen fill pointer setup, wrap or tail is not the selected fixed stream",
    });
  });

  it.each([
    "wrong first page",
    "aliased advance",
    "first-entry bypass",
    "missing wrap",
    "wrong tail",
    "wrong ledge address",
  ] as const)("rejects drawing with %s", (fault) => {
    const verify = (drawingObserver ??= selectedDrawing());
    let changed = false;
    const result = verify((fn) => {
      const advance = fn.blocks.find(({ label }) => label.endsWith(".fill.advance"));
      if (advance?.terminator.kind !== "fallthrough") return fn;
      const firstStore = advance.terminator.target;
      const screenPage = advance.instructions[1]?.operand;
      if (screenPage?.kind !== "absolute") return fn;
      return {
        ...fn,
        blocks: fn.blocks.map((block) => {
          const edge = block.terminator;
          if (edge.kind === "fallthrough" && edge.target === advance.label) {
            if (fault === "first-entry bypass") {
              changed = true;
              return { ...block, terminator: { ...edge, target: firstStore } };
            }
            if (fault === "wrong first page") {
              const seed = block.instructions[3];
              if (seed?.operand?.kind !== "immediate") return block;
              changed = true;
              const instructions = [...block.instructions];
              instructions[3] = { ...seed, operand: { ...seed.operand, value: 4 } };
              return { ...block, instructions };
            }
          }
          if (fault === "aliased advance" && block === advance) {
            const inc = block.instructions[2];
            if (inc?.operand?.kind !== "absolute") return block;
            changed = true;
            return {
              ...block,
              instructions: [...block.instructions.slice(0, 2), { ...inc, operand: screenPage }],
            };
          }
          if (fault === "missing wrap" && edge.kind === "branch" && edge.target === advance.label) {
            changed = true;
            return { ...block, terminator: { ...edge, target: edge.fallthrough } };
          }
          const [op, ...rest] = block.instructions;
          const operand = op?.operand;
          const wrongTail = fault === "wrong tail" && op?.opcode === "cpy";
          const wrongLedge =
            fault === "wrong ledge address" &&
            op?.opcode === "sta" &&
            operand?.kind === "absolute" &&
            operand.value === 0x068b;
          if (
            (wrongTail || wrongLedge) &&
            op &&
            operand &&
            (operand.kind === "immediate" || operand.kind === "absolute")
          ) {
            changed = true;
            return {
              ...block,
              instructions: [{ ...op, operand: { ...operand, value: operand.value + 1 } }, ...rest],
            };
          }
          return block;
        }),
      };
    });
    expect(changed).toBe(true);
    expect(result).toMatchObject({
      kind: "rejected",
      reason:
        fault === "wrong ledge address"
          ? "Held row changes its store, step or exit"
          : fault === "first-entry bypass"
            ? "Screen fill does not begin at the first page"
            : "Screen fill pointer setup, wrap or tail is not the selected fixed stream",
    });
  });
});
