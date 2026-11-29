import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineFunction } from "../machine/machine-types.js";
import { deriveOptimizationFacts } from "../machine/optimization-facts.js";
import { deriveDebugRecords } from "./evidence-records.js";
import { retainedIndexLocalsAdmitted } from "./size-observer-retained-index-local.js";
import type { FinalObserverInput } from "./size-observers.js";
import {
  closeCanonicalReference,
  closeCanonicalStorage,
  closeSizeCandidate,
  sizeSelectionPlans,
} from "./size-selection.js";

const source = `module Game;
let data: byte[8] = [;0];
let seed: byte = 7;
let stop: byte = 0;
function touch(): void { stop += 1; }
function main(): void {
  for (let i: word = 0; i < 8; i += 1) { data[i] = byte(i); }
  let ordinal: byte = seed;
  if (ordinal >= 64) { return; }
  let column: byte = ordinal >> 3;
  touch();
  data[column] = 42;
}
`;

/** Use the independently closed optimizing reference and selected construction. */
function selectedInput(text = source): FinalObserverInput {
  const { checked } = effectFixture(text, "size", true);
  const optimizationFacts = deriveOptimizationFacts({ checked, mode: "size" });
  const storage = closeCanonicalStorage(checked, optimizationFacts);
  if (storage.kind !== "complete") throw new Error("Expected complete canonical allocation");
  const reference = closeCanonicalReference(storage.value);
  if (reference.kind !== "feasible") throw new Error("Expected a real optimizing reference");
  const plan = [...sizeSelectionPlans({ checked, reference })].find(({ id }) =>
    id.endsWith(":closed:original:compact-unrolled"),
  );
  if (plan === undefined) throw new Error("Expected the closed original recipe");
  const selected = closeSizeCandidate({ checked, reference, plan, optimizationFacts });
  if (selected.kind !== "complete") throw new Error(`Candidate did not close: ${selected.kind}`);
  return {
    checked,
    reference,
    candidate: { lowered: selected.value.pipeline.lowered, shared: selected.value.shared },
  };
}

/** Mutate one stage without changing the other representation or either certificate. */
function changeSelected(
  input: FinalObserverInput,
  stage: "symbolic" | "final",
  replace: (fn: MachineFunction) => MachineFunction,
): FinalObserverInput {
  const { candidate } = input;
  if (stage === "symbolic") {
    const { lowered } = candidate;
    const program = { ...lowered.program, functions: lowered.program.functions.map(replace) };
    return { ...input, candidate: { ...candidate, lowered: { ...lowered, program } } };
  }
  const { shared } = candidate;
  const { layout } = shared;
  const program = { ...layout.program, functions: layout.program.functions.map(replace) };
  return {
    ...input,
    candidate: { ...candidate, shared: { ...shared, layout: { ...layout, program } } },
  };
}

/** Remove only register-location metadata, leaving the omitted SFA demand unchanged. */
function withoutLocation(fn: MachineFunction): MachineFunction {
  const { retainedIndexLocal: _location, ...rest } = fn;
  return rest;
}

describe("register-backed local admission", () => {
  it("publishes entire instructions in the caller's Y location", () => {
    const { checked, candidate } = selectedInput();
    const { layout, certificate } = candidate.shared;
    const main = layout.program.functions.find(
      (fn) => fn.sourceFunction === checked.program.semantic.main,
    );
    const witness = main?.retainedIndexLocal;
    const block = main?.blocks.find(({ label }) => label === witness?.block);
    if (main === undefined || witness === undefined || block?.origin === undefined)
      throw new Error("Expected a bound main with a retained local");
    const callPc = block.instructions
      .slice(0, -3)
      .reduce((pc, { cost }) => pc + cost.bytes, block.origin);
    const debug = deriveDebugRecords({
      snapshot: checked.snapshot,
      program: checked.program,
      layout,
      inventory: certificate.inventory,
      certificate: certificate.certificate,
    });
    const symbolIndex = debug.symbols.findIndex(
      ({ qualifiedName }) => qualifiedName === `src/game.blend::Game.main::${witness.requestId}`,
    );
    expect(symbolIndex).toBeGreaterThanOrEqual(0);
    const locations = debug.locations.filter((location) => location.symbolIndex === symbolIndex);
    expect(locations).toHaveLength(1);
    const [location] = locations;
    expect(location?.availability).toEqual({
      kind: "available",
      pieces: [{ kind: "register", register: "Y", valueOffset: 0, byteLength: 1 }],
    });
    expect(typeof location?.contextIndex).toBe("number");
    const ranges = debug.ranges.filter(
      (_, index) =>
        Array.isArray(location?.liveRangeIndexes) && location.liveRangeIndexes.includes(index),
    );
    expect(ranges).toEqual([
      expect.objectContaining({
        contextIndex: location?.contextIndex,
        machine: { addressSpaceIndex: 0, start: callPc, end: callPc + 3 },
      }),
      expect.objectContaining({
        contextIndex: location?.contextIndex,
        machine: { addressSpaceIndex: 0, start: callPc + 3, end: callPc + 5 },
      }),
      expect.objectContaining({
        contextIndex: location?.contextIndex,
        machine: { addressSpaceIndex: 0, start: callPc + 5, end: callPc + 8 },
      }),
    ]);
  });

  it.each(["symbolic", "final"] as const)(
    "rejects an omitted local without the %s witness",
    (stage) => {
      const input = selectedInput();
      expect(retainedIndexLocalsAdmitted(input)).toBe(true);
      expect(retainedIndexLocalsAdmitted(changeSelected(input, stage, withoutLocation))).toBe(
        false,
      );
    },
  );

  it("rejects a matched symbolic and final producer emitting the wrong shift", () => {
    const input = selectedInput();
    const cpu = input.checked.profile.cpu;
    /** Change one execution before the witnessed transfer in each representation. */
    const replace = (fn: MachineFunction): MachineFunction => {
      const witness = fn.retainedIndexLocal;
      if (witness === undefined) return fn;
      return {
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions:
            block.label !== witness.block
              ? block.instructions
              : block.instructions.map((instruction, index) =>
                  index === 1
                    ? machineInstruction(cpu, "asl", "accumulator", null, [], instruction.source)
                    : instruction,
                ),
        })),
      };
    };
    expect(retainedIndexLocalsAdmitted(input)).toBe(true);
    const wrong = changeSelected(changeSelected(input, "symbolic", replace), "final", replace);
    expect(retainedIndexLocalsAdmitted(wrong)).toBe(false);
  });

  it("rejects a selected call that can clobber Y", () => {
    const input = selectedInput();
    const { checked } = input;
    const touch = checked.program.semantic.functions.find(({ name }) => name === "Game.touch");
    if (touch === undefined) throw new Error("Expected checked touch");
    const clobber = machineInstruction(checked.profile.cpu, "iny", "implied", null);
    const changed = changeSelected(input, "final", (fn) =>
      fn.sourceFunction !== touch.id
        ? fn
        : {
            ...fn,
            blocks: fn.blocks.map((block) => ({
              ...block,
              instructions: [...block.instructions, clobber],
            })),
          },
    );
    expect(retainedIndexLocalsAdmitted(changed)).toBe(false);
  });

  it("rejects a foreign request in the symbolic witness", () => {
    const input = selectedInput();
    const changed = changeSelected(input, "symbolic", (fn) =>
      fn.retainedIndexLocal === undefined
        ? fn
        : { ...fn, retainedIndexLocal: { ...fn.retainedIndexLocal, requestId: "foreign" } },
    );
    expect(retainedIndexLocalsAdmitted(changed)).toBe(false);
  });

  it("rejects a second debug entry inside the bound Y window", () => {
    const input = selectedInput();
    const changed = changeSelected(input, "final", (fn) => {
      const proof = fn.retainedIndexLocal;
      if (proof === undefined) return fn;
      const block = fn.blocks.find(({ label }) => label === proof.block);
      if (block?.origin === undefined) throw new Error("Expected an allocated window");
      const callPc = block.instructions
        .slice(0, -3)
        .reduce((pc, { cost }) => pc + cost.bytes, block.origin);
      return {
        ...fn,
        blocks: [
          ...fn.blocks,
          {
            label: "foreign-debug-entry",
            instructions: [],
            origin: callPc + 1,
            terminator: { kind: "unreachable" },
          },
        ],
      };
    });
    expect(retainedIndexLocalsAdmitted(changed)).toBe(false);
  });

  it("keeps the home when column has a second source read", () => {
    const declaration = "let column: byte = ordinal >> 3;";
    const text = source.replace("  data[column] = 42;", "  data[column] = 42;\n  stop += column;");
    const { candidate } = selectedInput(text);
    const request = candidate.shared.certificate.inventory.requests.find(
      ({ source: span }) => span !== null && text.slice(span.start, span.end) === declaration,
    );
    expect(request).toBeDefined();
    expect(
      candidate.shared.certificate.certificate.homes.some(
        ({ requestId }) => requestId === request?.id,
      ),
    ).toBe(true);
    expect(
      candidate.lowered.program.functions.some(
        ({ retainedIndexLocal }) => retainedIndexLocal !== undefined,
      ),
    ).toBe(false);
  });
});
