import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineSourceFacts } from "../machine/machine-types.js";
import type { SourceSpan } from "../project/types.js";
import { deriveClosedObjectFacts } from "../semantic/closed-object-facts.js";
import { constantFillLoops } from "../semantic/constant-fill-loops.js";
import type { ConstantFillLoop } from "../semantic/constant-fill-loops.js";
import { deriveFixedLoopFacts, fixedLoopValueBounds } from "../semantic/fixed-loop-facts.js";
import type { SizeCostVector } from "./evidence.js";
import {
  closeFillCandidate,
  FILL_UNMEASURED_CYCLES_REFUSAL,
  fillCandidateMeasured,
  gateFillCandidate,
  MAX_FILL_ATTEMPTS,
} from "./size-fill-candidate.js";
import { FILL_DISCARDED_READ_REFUSAL } from "./size-observer-constant-fills.js";

/** Three fills of separate arrays, in source order. */
const SOURCE =
  "module Game;let a:byte[300];let b:byte[300];let c:byte[300];function main():void{" +
  "for(let i:word=0;i<300;i+=1){a[i]=1;}for(let j:word=0;j<300;j+=1){b[j]=2;}" +
  "for(let k:word=0;k<300;k+=1){c[k]=3;}}";

/** The real recognized fills of `SOURCE` and a construction to add them to. */
function setup() {
  const { checked } = effectFixture(SOURCE);
  const program = checked.program;
  const objects = deriveClosedObjectFacts(
    program,
    checked.profile.storage,
    fixedLoopValueBounds(program, deriveFixedLoopFacts(program)),
  );
  const fills = constantFillLoops(program, objects);
  const sourceFacts: MachineSourceFacts = { program, functions: new Map() };
  return { fills, base: { plan: { id: "base", sourceFacts } } };
}

/** One attempt's outcome in these tests. */
type Attempt =
  | { readonly kind: "complete"; readonly fills: readonly ConstantFillLoop[] }
  | { readonly kind: "rejected"; readonly reason: string; readonly source: SourceSpan | null };

/** Record every attempt's offered fills and decide its outcome with `judge`. */
function attempts(judge: (facts: MachineSourceFacts) => Attempt) {
  const seen: MachineSourceFacts[] = [];
  const close = (input: { readonly plan: { readonly sourceFacts: MachineSourceFacts } }) => {
    seen.push(input.plan.sourceFacts);
    return judge(input.plan.sourceFacts);
  };
  return { seen, close };
}

describe("refusing fills one loop at a time", () => {
  it("should keep the other fills when the middle one is refused", () => {
    const { fills, base } = setup();
    expect(fills).toHaveLength(3);
    const middle = fills[1]!;
    const { seen, close } = attempts((facts) =>
      facts.constantFills?.includes(middle)
        ? { kind: "rejected", reason: "A fill writes outside its range", source: middle.store.span }
        : { kind: "complete", fills: facts.constantFills ?? [] },
    );
    const result = closeFillCandidate(base, fills, close, () => false);
    expect(result).toEqual({ kind: "complete", fills: [fills[0], fills[2]] });
    expect(seen).toHaveLength(2);
  });

  it("should drop a fill whose discarded read reaches a device in one step", () => {
    const { fills, base } = setup();
    const middle = fills[1]!;
    const { seen, close } = attempts((facts) =>
      facts.constantFills?.includes(middle)
        ? { kind: "rejected", reason: FILL_DISCARDED_READ_REFUSAL, source: middle.store.span }
        : { kind: "complete", fills: facts.constantFills ?? [] },
    );
    expect(closeFillCandidate(base, fills, close, () => false)).toEqual({
      kind: "complete",
      fills: [fills[0], fills[2]],
    });
    expect(seen).toHaveLength(2);
  });

  it("should drop the last fill when a refusal names none of them", () => {
    const { fills, base } = setup();
    const { seen, close } = attempts((facts) =>
      (facts.constantFills?.length ?? 0) > 1
        ? { kind: "rejected", reason: "Unrelated", source: null }
        : { kind: "complete", fills: facts.constantFills ?? [] },
    );
    expect(closeFillCandidate(base, fills, close, () => false)).toEqual({
      kind: "complete",
      fills: [fills[0]],
    });
    expect(seen.map((facts) => facts.constantFills?.length)).toEqual([3, 2, 1]);
  });

  it("should stop after the attempt limit and return the last refusal", () => {
    const { fills, base } = setup();
    const many = [...fills, ...fills, ...fills, ...fills];
    const { seen, close } = attempts(() => ({ kind: "rejected", reason: "No", source: null }));
    expect(closeFillCandidate(base, many, close, () => false)).toMatchObject({
      kind: "rejected",
    });
    expect(seen).toHaveLength(MAX_FILL_ATTEMPTS);
  });

  it("should stop when the build is cancelled", () => {
    const { fills, base } = setup();
    const { seen, close } = attempts(() => ({ kind: "rejected", reason: "No", source: null }));
    expect(closeFillCandidate(base, fills, close, () => true)).toBe("cancelled");
    expect(seen).toHaveLength(0);
  });
});

/** A cost vector with one path of the given cycles. */
function cost(cycles: SizeCostVector["pathCycles"][number]["cycles"]): SizeCostVector {
  return {
    programBytes: 100,
    pathCycles: [{ pathId: "program.entry-to-return", cycles }],
    resources: [],
  };
}

describe("letting a fill compete in speed", () => {
  const known = cost({ kind: "exact", value: 16366 });
  const unknown = cost({ kind: "unknown" });

  it("should let a fill with known cycles compete", () => {
    expect(
      fillCandidateMeasured("speed", known, cost({ kind: "range", minimum: 3118, maximum: 3120 })),
    ).toBe(true);
  });

  it("should keep a fill with unknown cycles from replacing a build with known cycles", () => {
    expect(fillCandidateMeasured("speed", known, unknown)).toBe(false);
  });

  it("should let a fill compete when the build it extends has unknown cycles too", () => {
    expect(fillCandidateMeasured("speed", unknown, unknown)).toBe(true);
  });

  it("should leave the other modes to their own rules", () => {
    for (const mode of ["size", "balanced", "none"] as const)
      expect(fillCandidateMeasured(mode, known, unknown)).toBe(true);
  });

  it("should record a refusal in place of a fill speed keeps out", () => {
    const filled = { kind: "complete" as const, value: { plan: "fill", cost: unknown } };
    expect(gateFillCandidate("speed", known, filled)).toEqual({
      kind: "rejected",
      plan: "fill",
      rejectionKind: "unknownCost",
      reason: FILL_UNMEASURED_CYCLES_REFUSAL,
      source: null,
      objectId: null,
    });
    expect(gateFillCandidate("size", known, filled)).toBe(filled);
  });
});
