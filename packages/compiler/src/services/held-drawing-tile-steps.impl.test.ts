import { readFile } from "node:fs/promises";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { spriteSuffixCostFixture } from "../../test-support/sprite-suffix-cost-fixture.js";
import * as functionOrder from "../layout/c64-function-order.js";
import type { MachineProgram } from "../machine/machine-types.js";
import * as frameDelivery from "./size-frame-delivery.js";
import * as heldTile from "./size-held-drawing-tile.js";
import type { ClosedSizeCandidate, SizeCandidateResult } from "./size-selection.js";

/**
 * Ledge Room gets smaller in steps that each extend the code of the step before. A step whose
 * branches cross a page costs clocks. It may come back once in another function order; otherwise
 * it is refused. The next step may still extend its code, but a refused build must never be
 * offered for publication, nor be the size that another build has to beat.
 */

const example = new URL("../../../../examples/ledge-room/src/room.blend", import.meta.url);

type StepInput = Parameters<typeof heldTile.closeHeldDrawingTileCandidates>;

/** One step: what it was given and what it offered. */
interface Step {
  readonly given: StepInput;
  readonly result: heldTile.DrawingTileTrials;
}

let frames: Parameters<typeof frameDelivery.tryFrameDeliveryCandidates>;
let room: ReturnType<typeof run>;

/** The code of a step that was refused only for its branches, if this step is one. */
function refusedBuild({ trials, basis }: heldTile.DrawingTileTrials) {
  return trials.some(({ kind }) => kind === "complete") ? undefined : basis;
}

/** Go through all steps of the real program, optionally changing what a refused one hands on. */
function run(change?: (refused: ClosedSizeCandidate) => ClosedSizeCandidate | undefined) {
  const steps: Step[] = [];
  const close = heldTile.closeHeldDrawingTileCandidates;
  const spy = vi
    .spyOn(heldTile, "closeHeldDrawingTileCandidates")
    .mockImplementation((...given) => {
      const result = close(...given);
      steps.push({ given, result });
      const refused = refusedBuild(result);
      return refused === undefined || change === undefined
        ? result
        : { ...result, basis: change(refused) };
    });
  try {
    return { steps, offered: frameDelivery.tryFrameDeliveryCandidates(...frames) };
  } finally {
    spy.mockRestore();
  }
}

/** The builds that take part in the final choice. */
function accepted(offered: readonly SizeCandidateResult[]): ClosedSizeCandidate[] {
  return offered.flatMap((trial) => (trial.kind === "complete" ? [trial.value] : []));
}

/** Blocks whose taken branch lands on another page than the instruction behind it. */
function crossings({ functions }: MachineProgram): string[] {
  const blocks = functions.flatMap((fn) => fn.blocks);
  const origins = new Map(blocks.map(({ label, origin }) => [label, origin!]));
  return blocks.flatMap(({ label, origin, instructions, terminator }) => {
    if (terminator.kind !== "branch") return [];
    const next = instructions.reduce((pc, { cost }) => pc + cost.bytes, origin!) + 2;
    return next >> 8 === origins.get(terminator.target)! >> 8 ? [] : [label];
  });
}

beforeAll(async () => {
  const spy = vi.spyOn(frameDelivery, "tryFrameDeliveryCandidates");
  spriteSuffixCostFixture(await readFile(example, "utf8")).frameCandidate(":frame-register-state");
  frames = spy.mock.calls[0]!;
  spy.mockRestore();
  const search = vi.spyOn(functionOrder, "tryC64FunctionOrder");
  room = run();
  // Without these two crossings in the real program, the tests below would pass and show nothing.
  const reordered = search.mock.calls.filter((_, call) => search.mock.results[call]?.value);
  const refused = room.steps.flatMap(({ result }) => refusedBuild(result) ?? []);
  const seen = {
    "a step that gets another function order": reordered.map(([{ program }]) => program),
    "a refused step": refused.map(({ shared }) => shared.layout.program),
  };
  search.mockRestore();
  for (const [where, programs] of Object.entries(seen))
    if (!programs.some((program) => crossings(program).length > 0))
      throw new Error(`Ledge Room has no branch across a page in ${where}; use another program`);
}, 180_000);

afterEach(() => vi.restoreAllMocks());

describe("a step with a branch across a page", () => {
  /** The first step that moves the floor test into the caller's registers. */
  const floorStep = () => {
    const step = room.steps.find(({ given: [{ plan }] }) => plan.sourceFacts.privateFloorCarry);
    if (step === undefined) throw new Error("Ledge Room has no floor-carry step");
    return step.given;
  };
  const refusal = {
    kind: "rejected",
    rejectionKind: "layout",
    reason: "Private floor carry placement leaves a taken branch page penalty",
  };

  it("is placed again in an order without one", () => {
    const search = vi.spyOn(functionOrder, "tryC64FunctionOrder");
    const { trials, basis } = heldTile.closeHeldDrawingTileCandidates(...floorStep());
    expect(trials).toMatchObject([{ kind: "complete" }]);
    // Without a crossing in the first order this test would prove nothing.
    expect(search).toHaveBeenCalledTimes(1);
    expect(crossings(search.mock.calls[0]![0].program)).not.toEqual([]);
    expect(accepted(trials)).toEqual([basis]);
    expect(crossings(basis!.shared.layout.program)).toEqual([]);
  });

  it("is refused when there is no such order", () => {
    vi.spyOn(functionOrder, "tryC64FunctionOrder").mockReturnValue(undefined);
    const { trials } = heldTile.closeHeldDrawingTileCandidates(...floorStep());
    expect(trials).toMatchObject([refusal]);
    expect(trials[0]).not.toHaveProperty("value");
  });

  it("is refused when the new order crosses a page after all", () => {
    const search = vi.spyOn(functionOrder, "tryC64FunctionOrder").mockImplementation((layout) => {
      // The same order again, wrongly presented as one without any branch.
      const functions = layout.program.functions.map((fn) => ({ ...fn, blocks: [] }));
      const proof = {} as functionOrder.C64FunctionOrderProof;
      return { layout: { ...layout, program: { ...layout.program, functions } }, proof };
    });
    const { trials } = heldTile.closeHeldDrawingTileCandidates(...floorStep());
    expect(trials).toMatchObject([refusal]);
    expect(search).toHaveBeenCalledTimes(1);
  });
});

describe("a refused step that a later one extends", () => {
  it("is never offered and never the size to beat", () => {
    const { steps, offered } = room;
    const refused = steps.flatMap(({ result }) => refusedBuild(result) ?? []);
    // Without a refused step in the middle this program would prove nothing.
    expect(refused.length).toBeGreaterThan(0);
    expect(refusedBuild(steps.at(-1)!.result)).toBeUndefined();
    for (const build of refused) {
      expect(crossings(build.shared.layout.program)).not.toEqual([]);
      expect(accepted(offered)).not.toContain(build);
      const records = offered.filter(
        (trial) => (trial.kind === "complete" ? trial.value.plan : trial.plan).id === build.plan.id,
      );
      expect(records).toMatchObject([{ kind: "rejected" }]);
    }
    for (const { given, result } of steps) {
      expect(accepted(offered)).toContain(given[2]);
      for (const build of accepted(result.trials)) {
        expect(crossings(build.shared.layout.program)).toEqual([]);
        expect(build.cost.programBytes).toBeLessThan(given[2].cost.programBytes);
      }
    }
  });

  it("changes nothing with its own size", () => {
    const summary = (offered: readonly SizeCandidateResult[]) =>
      offered.map((trial) =>
        trial.kind === "complete"
          ? [trial.value.plan.id, trial.value.cost.programBytes]
          : [trial.plan.id, trial.kind],
      );
    const cheap = run((refused) => ({
      ...refused,
      cost: { ...refused.cost, programBytes: 1 },
    }));
    expect(summary(cheap.offered)).toEqual(summary(room.offered));
  }, 120_000);

  it("leaves the last accepted build when nothing follows", () => {
    const { steps, offered } = run(() => undefined);
    const last = steps.at(-1)!;
    expect(refusedBuild(last.result)).toBeDefined();
    expect(accepted(offered).at(-1)).toBe(last.given[2]);
  }, 120_000);
});
