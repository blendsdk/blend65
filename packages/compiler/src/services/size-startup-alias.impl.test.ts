import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { borrowedBasicBytes } from "../layout/startup.js";
import { selectOptimizationCandidate } from "../machine/optimization-cost.js";
import { deriveOptimizationFacts } from "../machine/optimization-facts.js";
import type { SizeEvidenceCandidate } from "./evidence.js";
import {
  closeCanonicalReference,
  closeCanonicalStorage,
  closeSizeCandidate,
  sizeSelectionPlans,
} from "./size-selection.js";
import type { ClosedSizeCandidate } from "./size-selection.js";
import { inactiveStartupAliases, sameClosedBuild } from "./size-startup-alias.js";

const indexed = `module Game;
let seed: byte = 3;
let rows: byte[8];
let out: byte[16];
function row(table: const byte[8], column: word): byte { return table[column & 7]; }
function main(): void {
  for (let i: word = 0; i < 16; i += 1) { out[i] = row(rows, word(seed) + i); }
}
`;

const borrowed = `module Game;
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

/** Close both compact policies against one real optimizing reference. */
function compactPair(source: string, bundle: "direct" | "closed") {
  const { checked } = effectFixture(source);
  const optimizationFacts = deriveOptimizationFacts({ checked, mode: "size" });
  const storage = closeCanonicalStorage(checked, optimizationFacts);
  if (storage.kind !== "complete") throw new Error("Missing canonical storage");
  const reference = closeCanonicalReference(storage.value);
  if (reference.kind !== "feasible") throw new Error("Missing reference");
  const plans = [...sizeSelectionPlans({ checked })];
  function close(policy: "compact-looped" | "compact-unrolled") {
    const plan = plans.find(({ id }) => id.endsWith(`:${bundle}:original:${policy}`));
    if (!plan) throw new Error(`Missing ${policy} recipe`);
    const result = closeSizeCandidate({ checked, reference, plan, optimizationFacts });
    if (result.kind !== "complete") throw new Error(`${policy} did not close: ${result.kind}`);
    return result.value;
  }
  return { looped: close("compact-looped"), straight: close("compact-unrolled") };
}

/** Make the looped spelling the fallback to check that its identity survives removal. */
function rank(pair: ClosedSizeCandidate[], baseline: string) {
  const feasible = new Map(pair.map((candidate) => [candidate.plan.id, { candidate }]));
  const rows: SizeEvidenceCandidate[] = pair.map(({ plan, cost }) => ({
    id: plan.id,
    feasibility: { kind: "feasible", vector: cost },
  }));
  const id = inactiveStartupAliases(feasible, rows).get(baseline) ?? baseline;
  expect(rows.map((row) => row.id)).toEqual([...feasible.keys()]);
  const selected = selectOptimizationCandidate(
    "size",
    { id, cost: feasible.get(id)!.candidate.cost },
    [...feasible].flatMap(([key, { candidate }]) =>
      key === id ? [] : [{ id: key, cost: candidate.cost }],
    ),
  );
  return { ids: [...feasible.keys()], selected };
}

describe("final compact startup admission", () => {
  it("uses the straight construction in both discovery orders, even for a looped baseline", () => {
    const { straight, looped } = compactPair(indexed, "closed");
    for (const pair of [
      [looped, straight],
      [straight, looped],
    ]) {
      expect(rank(pair, looped.plan.id)).toMatchObject({
        ids: [straight.plan.id],
        selected: { kind: "selected", candidateId: straight.plan.id, tieBreak: "none" },
      });
    }
  });

  it("keeps a real capture of BASIC address $03 distinct", () => {
    const { straight, looped } = compactPair(borrowed, "direct");
    expect(borrowedBasicBytes(looped.shared.layout.program.c64Startup!)).toEqual([3]);
    expect(looped.shared.layout.program.startup).not.toEqual(
      straight.shared.layout.program.startup,
    );
    expect(rank([straight, looped], looped.plan.id).ids).toHaveLength(2);
  });

  it("keeps the original observer association and closed resource obligations decisive", () => {
    const { straight, looped } = compactPair(indexed, "closed");
    const stale = { ...looped, observers: straight.observers };
    const differentStack = {
      ...looped,
      cost: {
        ...looped.cost,
        resources: looped.cost.resources.map((resource) =>
          resource.id === "hardwareStack" ? { ...resource, value: resource.value + 1 } : resource,
        ),
      },
    };
    for (const candidate of [stale, differentStack]) {
      expect(rank([candidate, straight], looped.plan.id).ids).toHaveLength(2);
    }
  });

  it("does not turn matching unknown costs into a tie when placed startup differs", () => {
    const { straight, looped } = compactPair(indexed, "closed");
    const { layout } = looped.shared;
    const { startup } = layout.program;
    const program = {
      ...layout.program,
      startup: { ...startup, blocks: [...startup.blocks].reverse() },
    };
    expect(program.startup).not.toEqual(startup);
    const shared = { ...looped.shared, layout: { ...layout, program } };
    const observers = {
      ...looped.observers,
      candidate: { ...looped.observers.candidate, shared },
    };
    const changed = { ...looped, shared, observers };
    expect(changed.cost).toEqual(straight.cost);
    expect(rank([changed, straight], looped.plan.id)).toEqual({
      ids: [looped.plan.id, straight.plan.id],
      selected: { kind: "none", incomparableComponents: ["T:program.entry-to-return"] },
    });
  });
});

describe("one build under two names", () => {
  it("treats a renamed copy of a closed build as the same build", () => {
    const { straight } = compactPair(indexed, "closed");
    const renamed = { ...straight, plan: { ...straight.plan, id: `${straight.plan.id}:known-y` } };
    expect(sameClosedBuild(renamed, straight)).toBe(true);
  });

  it("keeps a build with an equal cost but a different program distinct", () => {
    const { straight } = compactPair(indexed, "closed");
    const { layout } = straight.shared;
    const program = {
      ...layout.program,
      startup: { ...layout.program.startup, blocks: [...layout.program.startup.blocks].reverse() },
    };
    const changed = { ...straight, shared: { ...straight.shared, layout: { ...layout, program } } };
    expect(changed.cost).toEqual(straight.cost);
    expect(sameClosedBuild(changed, straight)).toBe(false);
  });

  it("keeps a build with the same program but a different cost distinct", () => {
    const { straight } = compactPair(indexed, "closed");
    const costlier = {
      ...straight,
      cost: { ...straight.cost, programBytes: straight.cost.programBytes + 1 },
    };
    expect(sameClosedBuild(costlier, straight)).toBe(false);
  });
});
