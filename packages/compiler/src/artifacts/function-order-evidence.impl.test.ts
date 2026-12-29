import { describe, expect, it } from "vitest";
import { costsEvidenceValue } from "./costs-evidence-validator.js";
import { encodeCostsEvidence, validateCostsEvidence } from "./evidence.js";
import { decision as validDecision } from "./costs-decision-validator.js";

/** One local branch improvement with no invented absolute timing measurement. */
function explanation() {
  return {
    beforeOrder: ["startup", "main", "front", "hot"],
    afterOrder: ["startup", "main", "hot", "front"],
    branchesChecked: 3,
    fasterBranches: [
      {
        functionId: "hot",
        blockLabel: "hot.body",
        instructionIndex: 2,
        opcode: "bne",
        outcome: "taken",
        beforeAddress: 0x2108,
        afterAddress: 0x20e8,
        beforeTarget: 0x20f2,
        afterTarget: 0x20d2,
        beforeCycles: 4,
        afterCycles: 3,
      },
    ],
  };
}

/** Minimal reconciled unknown-cost document exercises only the optional explanation. */
function document(functionOrder: unknown = explanation()) {
  const vector = {
    programBytes: 0,
    pathCycles: [{ pathId: "entry", cycles: { kind: "unknown" } }],
    resources: ["zeroPage", "residentRam", "hardwareStack", "scratch"].map((id) => ({
      kind: "standard",
      id,
      value: 0,
    })),
  };
  const optional: { functionOrder?: unknown } = { functionOrder };
  const decision = {
    id: "size.program",
    scope: "src/game.blend::main",
    mode: "size",
    sourceSites: [],
    closurePoint: "postLayout",
    baselineCandidateId: "none",
    selectedCandidateId: "closed:function-order",
    candidates: ["closed", "closed:function-order", "none"].map((id) => ({
      id,
      feasibility: { kind: "feasible", vector: structuredClone(vector) },
    })),
    incomparableComponents: ["T:entry"],
    tieBreak: { kind: "none" },
    ...optional,
  };
  return {
    kind: "blend65.costs",
    schemaVersion: 1,
    mode: "size",
    totals: vector,
    entries: [
      {
        kind: "cycles",
        id: "cycles:entry",
        owner: { kind: "compiler", id: "pipeline" },
        pathId: "entry",
        cycles: { kind: "unknown" },
        traffic: [],
        sourceSites: [],
        dependencyIds: [],
      },
    ],
    decisions: [decision],
  };
}

describe("function-order cost explanation", () => {
  it("round-trips the local reason while absolute timing stays unknown", () => {
    const value = document();
    const encoded = encodeCostsEvidence(value);
    expect(encoded.kind).toBe("complete");
    if (encoded.kind !== "complete") throw new Error(encoded.diagnostic);
    expect(validateCostsEvidence(encoded.bytes)).toEqual({ kind: "complete", value });
  });

  it("keeps older evidence valid without the optional field", () => {
    const value = document();
    delete value.decisions[0]!.functionOrder;
    value.decisions[0]!.selectedCandidateId = "closed";
    value.decisions[0]!.candidates = value.decisions[0]!.candidates.filter(
      ({ id }) => id !== "closed:function-order",
    );
    expect(costsEvidenceValue(value)).toBe(true);
  });

  it.each([
    ["no strict improvement", { ...explanation(), fasterBranches: [] }],
    ["same order", { ...explanation(), afterOrder: explanation().beforeOrder }],
    ["lost body", { ...explanation(), afterOrder: ["startup", "main", "hot", "missing"] }],
    ["duplicate body", { ...explanation(), afterOrder: ["startup", "main", "hot", "hot"] }],
    ["no checked branches", { ...explanation(), branchesChecked: 0 }],
    ["guessed count", { ...explanation(), assumedTrips: 200 }],
  ])("rejects %s", (_name, value) => expect(costsEvidenceValue(document(value))).toBe(false));

  it.each([
    ["cold regression", { afterCycles: 4 }],
    ["wrong old page claim", { beforeTarget: 0x2112 }],
    ["wrong new page claim", { afterTarget: 0x2102 }],
    ["out-of-reach target", { afterTarget: 0x2200 }],
    ["invalid opcode", { opcode: "jmp" }],
    ["out-of-image address", { beforeAddress: 0x10000 }],
    ["unlisted function", { functionId: "absent" }],
    ["wrapped instruction end", { beforeAddress: 0xffff, beforeTarget: 0xfff0 }],
  ])("rejects a branch with %s", (_name, fields) => {
    expect(
      costsEvidenceValue(
        document({
          ...explanation(),
          fasterBranches: [{ ...explanation().fasterBranches[0]!, ...fields }],
        }),
      ),
    ).toBe(false);
  });

  it.each([
    ["post-layout closure", { closurePoint: "postPackaging" }],
    [
      "no tie break",
      { tieBreak: { kind: "stableId", candidateIds: ["closed", "closed:function-order"] } },
    ],
    ["a placement-specific selected ID", { selectedCandidateId: "closed" }],
    [
      "an existing incumbent",
      { candidates: document().decisions[0]!.candidates.filter(({ id }) => id !== "closed") },
    ],
    [
      "a feasible incumbent",
      {
        candidates: document().decisions[0]!.candidates.map((candidate) =>
          candidate.id === "closed"
            ? {
                id: candidate.id,
                feasibility: {
                  kind: "rejected",
                  reasons: [{ kind: "layout", detail: "No closed placement", sourceSites: [] }],
                },
              }
            : candidate,
        ),
      },
    ],
  ])("requires %s for the containing decision", (_name, changed) => {
    const value = { ...document().decisions[0]!, ...changed };
    expect(validDecision(value)).toBe(false);
    const { functionOrder: _explanation, ...withoutPlacement } = value;
    expect(validDecision(withoutPlacement)).toBe(true);
  });

  it("asks for the order and the gain that a build with values in registers has itself", () => {
    const made = "closed:register-values:known-values";
    const placed = `${made}:function-order`;
    /** The record of a build with values in registers that is one byte shorter. */
    const chosen = (selectedCandidateId: string, bytes = 9) => {
      const value = document().decisions[0]!;
      const [original] = value.candidates;
      const row = (id: string, programBytes: number) => {
        const { kind, vector } = original!.feasibility;
        return { id, feasibility: { kind, vector: { ...vector, programBytes } } };
      };
      const ids = [...new Set([made, placed, selectedCandidateId])];
      const candidates = [row("closed", 10), ...ids.map((id) => row(id, bytes)), row("none", 20)];
      return { ...value, selectedCandidateId, candidates };
    };
    const { functionOrder: _, ...unordered } = chosen(made);
    expect(validDecision(unordered)).toBe(true);
    expect(validDecision(chosen(placed))).toBe(true);
    expect(validDecision(chosen(`${placed}:shared-ends`))).toBe(true);
    // The order is missing, or it is one that the replaced build had.
    const { functionOrder: _lost, ...lost } = chosen(placed);
    expect(validDecision(lost)).toBe(false);
    expect(validDecision(chosen(made))).toBe(false);
    const { candidates, ...rest } = chosen(placed);
    expect(validDecision({ ...rest, candidates: candidates.filter(({ id }) => id !== made) })).toBe(
      false,
    );
    // No rule prefers a build that is as long as the one it replaces, or longer.
    expect(validDecision(chosen(placed, 10))).toBe(false);
    expect(validDecision(chosen(placed, 11))).toBe(false);
  });

  it("refuses a malformed record of a build with values in registers", () => {
    const made = "closed:register-values";
    const [original] = document().decisions[0]!.candidates;
    /** A build that takes this many cycles on its only path. */
    const row = (id: string, cycles: number) => {
      const { kind, vector } = original!.feasibility;
      const pathCycles = [{ pathId: "entry", cycles: { kind: "exact", value: cycles } }];
      return { id, feasibility: { kind, vector: { ...vector, pathCycles } } };
    };
    const { functionOrder: _, ...value } = document().decisions[0]!;
    const candidates = [row("closed", 10), row(made, 9), row("none", 20)];
    const good = { ...value, mode: "speed", selectedCandidateId: made, candidates };
    expect(validDecision(good)).toBe(true);
    // As text each of these would look like the right value.
    expect(validDecision({ ...good, mode: ["speed"] })).toBe(false);
    const broken = (id: string, fields: object) => ({
      ...good,
      candidates: candidates.map((one) => (one.id === id ? { ...one, ...fields } : one)),
    });
    for (const id of ["closed", made])
      for (const fields of [
        { feasibility: null },
        { feasibility: { kind: "feasible" } },
        { feasibility: { kind: "feasible", vector: "9" } },
        { feasibility: { kind: "feasible", vector: { programBytes: 0 } } },
        { usedBytes: "0" },
      ])
        expect(validDecision(broken(id, fields))).toBe(false);
  });

  it("keeps the baseline distinct from the selected relocation", () => {
    const value = document().decisions[0]!;
    value.baselineCandidateId = value.selectedCandidateId;
    expect(validDecision(value)).toBe(false);
    delete value.functionOrder;
    expect(validDecision(value)).toBe(true);
  });

  it.each(["programBytes", "resources"])("keeps the incumbent's %s exactly", (field) => {
    const value = document().decisions[0]!;
    const selected = value.candidates.find(({ id }) => id === value.selectedCandidateId)!;
    if (field === "programBytes") selected.feasibility.vector.programBytes = 1;
    else selected.feasibility.vector.resources[0]!.value = 1;
    expect(validDecision(value)).toBe(false);
    delete value.functionOrder;
    expect(validDecision(value)).toBe(true);
  });

  it("requires one relocation displacement for every branch in the same function", () => {
    const proof = explanation();
    proof.fasterBranches.push({
      ...proof.fasterBranches[0]!,
      instructionIndex: 3,
      beforeAddress: 0x2208,
      afterAddress: 0x21e9,
      beforeTarget: 0x21f2,
      afterTarget: 0x21d2,
    });
    expect(validDecision(document(proof).decisions[0])).toBe(false);
  });

  it("accepts a faster startup branch whose fixed opcode address does not move", () => {
    const proof = explanation();
    proof.fasterBranches.push({
      ...proof.fasterBranches[0]!,
      functionId: "startup",
      blockLabel: "startup.entry",
      beforeAddress: 0x20fe,
      afterAddress: 0x20fe,
      beforeTarget: 0x20f0,
      afterTarget: 0x2110,
    });
    expect(costsEvidenceValue(document(proof))).toBe(true);
  });
});
