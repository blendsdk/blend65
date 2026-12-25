import { describe, expect, it } from "vitest";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineFunction, MachineInstruction } from "../machine/machine-types.js";
import type { SourceSpan } from "../project/types.js";
import type { StorageRequest } from "../storage/storage-types.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { deriveFixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { orderedScreenFills } from "../semantic/ordered-raw-writes.js";
import { validateResidualEffects } from "../../test-support/observer-fill-proofs.js";
import { counterHomeRequests, unmaterializedFillResets } from "./size-observer-screen-fill.js";
import { closeSizeCandidate, sizeSelectionPlans } from "./size-selection.js";

const span = (start: number): SourceSpan => ({ sourceId: "src/game.blend", start, end: start + 4 });
const owner = { sourceId: "src/game.blend", span: span(10) };
const counter = { sourceId: "src/game.blend", span: span(40) };
const body = { id: "fill.body" };
const reset = { id: "cell = 0" };
/** Typed so a variant whose counter escapes can list the reset as an outside access. */
const noOutsideAccesses: readonly (typeof reset)[] = [];
const fill = {
  loop: {
    counter,
    function: { id: owner },
    body,
    outsideAccesses: noOutsideAccesses,
    initialization: reset,
  },
};

const request: StorageRequest = {
  id: "local.cell",
  storageClass: "local",
  owner,
  binding: counter,
  value: null,
  type: null,
  bytes: 2,
  alignment: 1,
  region: "ram",
  reason: "Loop counter",
  lifetime: {
    function: owner,
    value: "cell",
    definition: { block: "entry", operation: 0 },
    liveAt: [],
    callsCrossed: [],
  },
  source: span(40),
};

const lda = machineInstruction(NMOS_6510, "lda", "immediate", { kind: "immediate", value: 0 });
const readHome = machineInstruction(NMOS_6510, "lda", "storage", {
  kind: "storage",
  requestId: request.id,
});
const startup: MachineFunction = {
  id: "startup",
  blocks: [{ label: "startup.entry", instructions: [], terminator: { kind: "return" } }],
};

const certified = { certificate: { inventory: { requests: [request] } } };

/** Symbolic bodies whose drawing function holds the given instructions and unmaterialized homes. */
function symbolic(instructions: readonly MachineInstruction[], unmaterializedHomes?: string[]) {
  const draw: MachineFunction = {
    id: "draw",
    sourceFunction: owner,
    ...(unmaterializedHomes === undefined ? {} : { unmaterializedHomes }),
    blocks: [{ label: "draw.entry", instructions, terminator: { kind: "return" } }],
  };
  return { functions: [draw], startup };
}

/** Resets the candidate may omit for one drawing body. */
const omitted = (
  program: ReturnType<typeof symbolic>,
  fills: readonly (typeof fill)[] = [fill],
  paged: ReadonlySet<object> = new Set([body]),
) => unmaterializedFillResets(certified, program, fills, paged);

describe("screen fill resets the candidate may omit", () => {
  it("exempts the reset of a paged fill whose home is unmaterialized and never named", () => {
    expect(omitted(symbolic([lda], [request.id]))).toEqual([reset]);
  });

  it("requires the reset while any instruction still names the counter home", () => {
    expect(omitted(symbolic([lda, readHome], [request.id]))).toEqual([]);
  });

  it("requires the reset when the function does not report the home unmaterialized", () => {
    expect(omitted(symbolic([lda]))).toEqual([]);
  });

  it("requires the reset when the fill was not paged or its counter escapes the loop", () => {
    expect(omitted(symbolic([lda], [request.id]), [fill], new Set())).toEqual([]);
    const escaping = { loop: { ...fill.loop, outsideAccesses: [reset] } };
    expect(omitted(symbolic([lda], [request.id]), [escaping])).toEqual([]);
  });
});

describe("screen fill reset omission on a real bound candidate", () => {
  /** Close the full pointer clear, then drop its counter reset from the chosen bodies. */
  function closedClear() {
    const { checked, reference } = effectFixture(
      `module Game; function main(): void {
         let cell: word = 0;
         while (cell < 1000) { poke($0400 + cell, 32); poke($D800 + cell, 1); cell = cell + 1; }
       }`,
    );
    const [original] = sizeSelectionPlans({ checked });
    if (original === undefined) throw new Error("Missing original recipe");
    const fills = orderedScreenFills(
      checked.program,
      deriveFixedLoopFacts(checked.program, undefined, true),
    );
    const result = closeSizeCandidate({
      checked,
      reference,
      plan: {
        ...original,
        sourceFacts: {
          ...original.sourceFacts,
          orderedScreenFills: fills,
          orderedScreenFillUsesPointers: true,
        },
      },
    });
    if (result.kind !== "complete" || fills[0] === undefined)
      throw new Error("Expected a closed pointer clear");
    const { shared, pipeline } = result.value;
    const [counter] = counterHomeRequests(shared, fills[0].loop);
    const home = shared.certificate.certificate.homes.find(
      ({ requestId }) => requestId === counter?.id,
    );
    if (counter === undefined || home === undefined) throw new Error("Missing counter home");
    const bound = ({ opcode, operand }: MachineInstruction) =>
      opcode === "sta" &&
      operand?.kind === "absolute" &&
      operand.value >= home.address &&
      operand.value < home.address + 2;
    const named = ({ operand }: MachineInstruction) =>
      operand?.kind === "storage" && operand.requestId === counter.id;
    const without = (fn: MachineFunction, drop: (instruction: MachineInstruction) => boolean) => ({
      ...fn,
      unmaterializedHomes: [...(fn.unmaterializedHomes ?? []), counter.id],
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.filter((instruction) => !drop(instruction)),
      })),
    });
    const dropped = shared.layout.program.functions.flatMap(({ blocks }) =>
      blocks.flatMap(({ instructions }) => instructions.filter(bound)),
    );
    expect(dropped).toHaveLength(2);
    /** Validate with the bound reset gone and the symbolic reset optionally kept. */
    return (keepSymbolicReset: boolean) =>
      validateResidualEffects({
        checked,
        reference,
        candidate: {
          lowered: {
            ...pipeline.lowered,
            program: {
              ...pipeline.lowered.program,
              functions: pipeline.lowered.program.functions.map((fn) =>
                without(fn, keepSymbolicReset ? () => false : named),
              ),
            },
          },
          shared: {
            ...shared,
            layout: {
              ...shared.layout,
              program: {
                ...shared.layout.program,
                functions: shared.layout.program.functions.map((fn) => without(fn, bound)),
              },
            },
          },
        },
      });
  }

  it("requires the reset while the symbolic body still names the counter home", () => {
    expect(closedClear()(true)).toMatchObject({
      kind: "rejected",
      reason: "Original counter initialization or unit update is not completely materialized",
    });
  });

  it("accepts the omission once no symbolic instruction names the home", () => {
    expect(closedClear()(false).kind).toBe("complete");
  });
});
