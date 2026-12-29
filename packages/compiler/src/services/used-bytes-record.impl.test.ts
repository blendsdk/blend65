import { describe, expect, it } from "vitest";
import { decision } from "../artifacts/costs-decision-validator.js";
import { costVector } from "../artifacts/costs-value-validation.js";
import type { CompleteC64Layout } from "../artifacts/acme-validate.js";
import {
  candidateRecord,
  loadedBytesWithoutPadding,
  type SizeCostVector,
  type SizeEvidenceDecision,
} from "./evidence.js";
import { SECOND_SEARCH_REFUSAL, withLostSearch } from "./whole-program-selection.js";

/** Parts of a program from `$0801` on, each with its kind, its length and whether it is loaded. */
function layout(...parts: readonly (readonly [string, number, boolean?])[]): CompleteC64Layout {
  let start = 0x0801;
  const intervals = parts.map(([kind, length, loaded = true], index) => {
    const end = start + length - 1;
    const bytes = loaded ? new Array<number>(length).fill(0) : null;
    const interval = { id: `part.${index}`, kind, start, end, bytes };
    start = end + 1;
    return interval;
  });
  return { intervals } as unknown as CompleteC64Layout;
}

describe("the loaded bytes that are not padding", () => {
  it("should count start-up, code, tables, data and assets, but no padding and no free RAM", () => {
    const parts = layout(
      ["stub", 12],
      ["code", 100],
      ["immutable", 20],
      ["global", 7],
      ["fill", 500],
      ["asset", 64],
      ["bss", 40, false],
      ["sfa", 9, false],
    );
    expect(loadedBytesWithoutPadding(parts)).toBe(12 + 100 + 20 + 7 + 64);
  });

  it("should not become less when a build turns code into a table", () => {
    const code = layout(["code", 100], ["fill", 60], ["asset", 64]);
    const table = layout(["code", 60], ["immutable", 40], ["fill", 60], ["asset", 64]);
    expect(loadedBytesWithoutPadding(table)).toBe(loadedBytesWithoutPadding(code));
  });
});

const cost = (usedBytes?: number): SizeCostVector => ({
  programBytes: 100,
  ...(usedBytes === undefined ? {} : { usedBytes }),
  resources: (["zeroPage", "residentRam", "hardwareStack", "scratch"] as const).map((id) => ({
    kind: "standard" as const,
    id,
    value: 0,
  })),
  pathCycles: [{ pathId: "main", cycles: { kind: "exact", value: 9 } }],
});

/** A decision between these builds; the first one is chosen. */
const choice = (
  mode: "size" | "speed",
  ...costs: readonly (number | undefined)[]
): SizeEvidenceDecision => ({
  id: `${mode}.whole-program`,
  scope: "main",
  mode,
  sourceSites: [],
  closurePoint: "postLayout",
  baselineCandidateId: "p:0",
  selectedCandidateId: "p:0",
  candidates: costs.map((used, index) => ({
    id: `p:${index}`,
    feasibility: { kind: "feasible", vector: cost(used) },
  })),
  incomparableComponents: [],
  tieBreak: { kind: "none" },
});

/** Whether the record of a decision is accepted. */
const accepted = (value: SizeEvidenceDecision) =>
  decision(
    JSON.parse(
      JSON.stringify({ ...value, candidates: value.candidates.map((row) => candidateRecord(row)) }),
    ),
  );

describe("the record of a choice in size", () => {
  it("should show the number beside a vector that keeps its three parts", () => {
    const record = JSON.parse(
      JSON.stringify(candidateRecord(choice("size", 50).candidates[0]!)),
    ) as { usedBytes: number; feasibility: { vector: unknown } };
    expect(record.usedBytes).toBe(50);
    expect(record.feasibility.vector).toEqual(cost());
    expect(costVector(record.feasibility.vector)).toBe(true);
  });

  it("should have the number for every build it compared or for none", () => {
    expect(accepted(choice("size", 50, 60))).toBe(true);
    expect(accepted(choice("size", undefined, undefined))).toBe(true);
    expect(accepted(choice("size", 50, undefined))).toBe(false);
    expect(accepted(choice("speed", 50, 60))).toBe(false);
    // More bytes in use than are loaded.
    expect(accepted(choice("size", 101))).toBe(false);
  });

  it("should call two builds a tie only with the same number, or without one", () => {
    const tied = (mode: "size" | "speed", ...costs: readonly (number | undefined)[]) => ({
      ...choice(mode, ...costs),
      tieBreak: { kind: "stableId", candidateIds: ["p:0", "p:1"] } as const,
    });
    expect(accepted(tied("size", 50, 50))).toBe(true);
    expect(accepted(tied("size", 50, 51))).toBe(false);
    expect(accepted(tied("size", undefined, undefined))).toBe(true);
    expect(accepted(tied("speed", undefined, undefined))).toBe(true);
  });

  it("should keep the best build of the search that lost, also when both chose one recipe", () => {
    const both = withLostSearch(choice("size", 50, 60), choice("size", 55), "without-addresses");
    expect(both.candidates.map(({ id }) => id)).toEqual(["p:0", "p:0:without-addresses", "p:1"]);
    expect(both.candidates[1]!.feasibility).toEqual({
      kind: "rejected",
      reasons: [{ kind: "unknownCost", detail: SECOND_SEARCH_REFUSAL, sourceSites: [] }],
      vector: cost(55),
    });
    expect(both.selectedCandidateId).toBe("p:0");
    expect(accepted(both)).toBe(true);
    // The record names its cost beside the verdict, never in it: a rejected candidate cannot
    // pass for one that could have been chosen.
    const record = candidateRecord(both.candidates[1]!) as Record<string, unknown>;
    expect(Object.keys(record).sort()).toEqual(["cost", "feasibility", "id", "usedBytes"]);
    expect(record.cost).toEqual(cost());
    expect(record.feasibility).not.toHaveProperty("vector");
  });
});
