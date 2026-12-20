import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindMachineProgram } from "../machine/bind.js";
import { deriveOptimizationFacts } from "../machine/optimization-facts.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { retainedIndexLocalsAdmitted } from "./size-observer-retained-index-local.js";
import {
  closeCanonicalReference,
  closeCanonicalStorage,
  closeSizeCandidate,
  sizeSelectionPlans,
} from "./size-selection.js";

it.each([8, 256])(
  "should retain a home-free index when optional metadata names its removed local for extent %i",
  (extent) => {
    const text = `module Game;
let data: byte[${extent}] = [;0];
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
}`;
    const { checked } = effectFixture(text, "size", true);
    const optimizationFacts = deriveOptimizationFacts({ checked, mode: "size" });
    const storage = closeCanonicalStorage(checked, optimizationFacts);
    if (storage.kind !== "complete") throw new Error("Missing canonical storage control");
    const reference = closeCanonicalReference(storage.value);
    if (reference.kind !== "feasible") throw new Error("Missing feasible reference control");
    const plan = [...sizeSelectionPlans({ checked })].find(({ id }) =>
      id.endsWith(":closed:original:compact-unrolled"),
    );
    if (!plan) throw new Error("Missing register-retention candidate control");
    const selected = closeSizeCandidate({ checked, reference, plan, optimizationFacts });
    expect(
      selected.kind,
      selected.kind === "failure"
        ? selected.failure.diagnostics.map(({ message }) => message).join("\n")
        : selected.kind,
    ).toBe("complete");
    if (selected.kind !== "complete")
      throw new Error(`Selected index closure failed: ${selected.kind}`);
    const candidate = {
      lowered: selected.value.pipeline.lowered,
      shared: selected.value.shared,
    };
    expect(retainedIndexLocalsAdmitted({ checked, reference, candidate })).toBe(true);
    const program = candidate.shared.layout.program;
    const main = program.functions.find((fn) => fn.retainedIndexLocal !== undefined);
    const witness = main?.retainedIndexLocal;
    const block = main?.blocks.find((block) => block.label === witness?.block);
    const store = block?.instructions.at(-1);
    if (!store || !witness) throw new Error("Missing actual register-only store control");
    expect(
      candidate.shared.certificate.inventory.requests.some(
        (request) => request.id === witness.requestId,
      ),
    ).toBe(false);
    expect(store.opcode).toBe("sta");
    expect(store.mode).toBe("absolute-y");
    // Every possible Y fits 256 bytes without the removed local or the source
    // guard. The shorter object still needs that unavailable guard proof.
    expect(closedExecutionContext(program)?.guarded.writes.has(store)).toBe(extent === 256);
    if (extent === 256) expect(store.storeLabel?.range).toMatchObject({ start: 0, end: 255 });

    // Missing optional metadata is not the same as an executable missing a home.
    const symbolic = candidate.lowered.program;
    const invalid = {
      ...symbolic,
      functions: symbolic.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions: block.instructions.map((i) =>
            i.source === store.source && i.opcode === "sta" && i.mode === "absolute-y"
              ? {
                  ...i,
                  mode: "storage",
                  operand: { kind: "storage" as const, requestId: witness.requestId },
                }
              : i,
          ),
        })),
      })),
    };
    expect(bindMachineProgram(invalid, candidate.shared.certificate.certificate)).toMatchObject({
      kind: "error",
      reason: "invalid-storage",
    });
  },
);
