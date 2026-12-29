import { describe, expect, it } from "vitest";
import { decision as isValidDecision } from "../artifacts/costs-decision-validator.js";
import type { SizeCostVector, SizeEvidenceCandidate } from "./evidence.js";
import type { SelectionEntry } from "./whole-program-selection.js";
import { selectWholeProgram } from "./whole-program-selection.js";

/** Two paths, each with a time or without one, beside the bytes and the memory. */
const cost = (paths: readonly (number | undefined)[], bytes = 100, ram = 100): SizeCostVector => ({
  programBytes: bytes,
  resources: [
    { kind: "standard", id: "zeroPage", value: 2 },
    { kind: "standard", id: "residentRam", value: ram },
    { kind: "standard", id: "hardwareStack", value: 2 },
    { kind: "standard", id: "scratch", value: 0 },
  ],
  pathCycles: paths.map((value, at) => ({
    pathId: `path.${at}`,
    cycles: value === undefined ? { kind: "unknown" } : { kind: "exact", value },
  })),
});
const none = cost([undefined, undefined]);
const faster = {
  functionId: "fn.a",
  blockLabel: "a",
  instructionIndex: 1,
  beforeCycles: 4,
  afterCycles: 2,
};
type Row = readonly [
  id: string,
  vector: SizeCostVector,
  original?: string | undefined,
  plain?: true,
];

/** Decide with every build that names an original as a rewrite; the first row is the baseline. */
function choose(
  rows: readonly Row[],
  options: { mode?: "size" | "speed"; stop?: string; refused?: string } = {},
) {
  const reasons = [{ kind: "timing" as const, detail: "Another reason", sourceSites: [] }];
  const evidence: SizeEvidenceCandidate[] = rows.map(([id, vector]) => ({
    id,
    feasibility:
      id === options.refused ? { kind: "rejected", reasons } : { kind: "feasible", vector },
  }));
  const feasible = new Map<string, SelectionEntry>(
    rows.map(([id, vector, original, plain]) => [
      id,
      {
        cost: vector,
        ...(plain ? { plain } : {}),
        ...(original === undefined ? {} : { gain: { original, faster, prove: () => faster } }),
      },
    ]),
  );
  const result = selectWholeProgram({
    mode: options.mode ?? "speed",
    feasible,
    optionalEntrants: new Set(rows.flatMap(([id, , original]) => (original ? [id] : []))),
    evidence,
    directId: "p:none",
    directFeasible: false,
    referenceRejected: false,
    sizeBaselineId: rows[0]![0],
    sizeWinnerId: rows[0]![0],
    proveRoutes: () => undefined,
    startupGuard: () => (entry) => entry === feasible.get(options.stop ?? ""),
    startupRefusal: { kind: "semantics", detail: "not used", sourceSites: [] },
    scope: "main",
    sourceSites: [],
  });
  if (result.kind !== "decided") throw new Error("Expected a decision");
  const record = JSON.parse(JSON.stringify(result.decision));
  expect(isValidDecision(record)).toBe(true);
  return { ...result.decision, record };
}
const image = (original: string, name = "") => `${original}:known-values${name}`;

describe("a build that is proved faster than its original, in speed", () => {
  const pair = [
    ["p:b", none],
    [image("p:b"), none, "p:b"],
  ] as const satisfies readonly Row[];

  it("should take the place of its original and say what decided", () => {
    const { selectedCandidateId, provedGain, candidates, record } = choose(pair);
    expect(selectedCandidateId).toBe(image("p:b"));
    expect(provedGain).toEqual({
      originalCandidateId: "p:b",
      imageCandidateId: image("p:b"),
      faster,
    });
    expect(candidates.every(({ feasibility }) => feasibility.kind === "feasible")).toBe(true);
    const wrong: readonly ((gain: Record<string, any>, all: Record<string, any>) => void)[] = [
      (gain) => (gain.originalCandidateId = "p:other"),
      (gain) => (gain.originalCandidateId = gain.imageCandidateId),
      (gain) => (gain.imageCandidateId = "p:b"),
      (gain) => (gain.faster.afterCycles = gain.faster.beforeCycles),
      (gain) => delete gain.faster.blockLabel,
      (_, all) => (all.mode = "size"),
      (_, all) => (all.candidates[0].feasibility.vector.programBytes += 1),
      (_, all) => (all.selectedCandidateId = "p:b"),
    ];
    for (const [at, change] of wrong.entries()) {
      const copy = structuredClone(record);
      change(copy.provedGain, copy);
      expect(isValidDecision(copy), `change ${at}`).toBe(false);
    }
  });

  it("should count only at equal costs, with the same times unknown", () => {
    const against = (vector: SizeCostVector, original = none) =>
      choose([
        ["p:b", original],
        [image("p:b"), vector, "p:b"],
      ]);
    expect(against(cost([undefined, undefined], 101)).selectedCandidateId).toBe("p:b");
    expect(against(cost([undefined, undefined], 100, 101)).selectedCandidateId).toBe("p:b");
    expect(against(cost([7, undefined])).selectedCandidateId).toBe("p:b");
    expect(against(none, cost([7, undefined])).selectedCandidateId).toBe("p:b");
    expect(against(cost([8, undefined]), cost([7, undefined])).selectedCandidateId).toBe("p:b");
    const half = cost([7, undefined]);
    expect(against(half, half).selectedCandidateId).toBe(image("p:b"));
    // Fewer bytes at equally unknown times win by the rule itself, and the record says so.
    const smaller = against(cost([undefined, undefined], 99));
    expect(smaller.selectedCandidateId).toBe(image("p:b"));
    expect(smaller.provedGain).toBeUndefined();
  });

  it("should say nothing about a build it was not made from", () => {
    // The identity puts `p:a` first. The image of `p:b` was never compared with it.
    const { selectedCandidateId, provedGain } = choose([["p:a", none], ...pair]);
    expect(selectedCandidateId).toBe("p:a");
    expect(provedGain).toBeUndefined();
    // Behind its original, that third build is behind the image as well.
    expect(choose([...pair, ["p:c", none]]).selectedCandidateId).toBe(image("p:b"));
  });

  it("should keep the tie that came first when all times are known", () => {
    const known = cost([5, 5]);
    const { selectedCandidateId, tieBreak } = choose([
      ["p:b", known],
      ["p:c", known],
      [image("p:b"), known, "p:b"],
    ]);
    expect(selectedCandidateId).toBe(image("p:b"));
    expect(tieBreak).toEqual({ kind: "stableId", candidateIds: ["p:b", "p:c"] });
  });

  it("should order several of one original by identity, however they were found", () => {
    const two: readonly Row[] = [
      [image("p:b", ":y"), none, "p:b"],
      [image("p:b", ":x"), none, "p:b"],
    ];
    const first: Row = ["p:b", none];
    expect(choose([first, ...two]).selectedCandidateId).toBe(image("p:b", ":x"));
    expect(choose([first, ...[...two].reverse()]).selectedCandidateId).toBe(image("p:b", ":x"));
  });

  it("should not go on from a build that is itself such a rewrite", () => {
    const again: Row = [image(image("p:b")), none, image("p:b")];
    expect(choose([...pair, again]).selectedCandidateId).toBe(image("p:b"));
  });

  it("should not win against another build when it is made from plain lowering", () => {
    const plain: readonly Row[] = [
      ["p:simplified", none, undefined, true],
      [image("p:simplified"), none, "p:simplified", true],
    ];
    expect(choose([["p:z", none], ...plain]).selectedCandidateId).toBe("p:z");
  });

  it("should not pass a start-up that is not shown to be the same", () => {
    expect(choose(pair, { stop: image("p:b") }).selectedCandidateId).toBe("p:b");
  });

  it("should not bring back a build that was left out for another reason", () => {
    const { selectedCandidateId, provedGain, candidates } = choose(pair, { refused: image("p:b") });
    expect(selectedCandidateId).toBe("p:b");
    expect(provedGain).toBeUndefined();
    expect(candidates.find(({ id }) => id === image("p:b"))).toMatchObject({
      feasibility: { kind: "rejected", reasons: [{ detail: "Another reason" }] },
    });
    // Another one of the same original is not held back by it.
    const other: Row = [image("p:b", ":z"), none, "p:b"];
    expect(choose([...pair, other], { refused: image("p:b") }).selectedCandidateId).toBe(other[0]);
  });

  it("should decide in speed alone", () => {
    const { selectedCandidateId, provedGain } = choose(pair, { mode: "size" });
    expect(selectedCandidateId).toBe("p:b");
    expect(provedGain).toBeUndefined();
  });
});
