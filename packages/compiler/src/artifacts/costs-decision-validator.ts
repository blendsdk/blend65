import type { EvidenceFieldFailure } from "./evidence-diagnostics.js";
import { sourceSites, costVector } from "./costs-value-validation.js";
import {
  areEvidenceStringsOrdered,
  canonicalEvidenceJson,
  hasExactEvidenceKeys,
  isEvidenceOrdered,
  isEvidenceRecord,
  isEvidenceText,
  isEvidenceCount,
} from "./evidence-validation.js";

const REJECTION_KINDS = new Set([
  "semantics",
  "timing",
  "memory",
  "zeroPage",
  "stack",
  "sfa",
  "scratch",
  "layout",
  "banking",
  "loading",
  "packaging",
  "cpu",
  "safety",
  "unknownCost",
]);
const CLOSURE_POINTS = new Set([
  "local",
  "function",
  "wholeProgram",
  "postLayout",
  "postPackaging",
]);
/** Validate one hard candidate rejection. */
function hardRejection(value: unknown, invalid?: EvidenceFieldFailure): boolean {
  return (
    isEvidenceRecord(value) &&
    hasExactEvidenceKeys(value, ["kind", "detail", "sourceSites"]) &&
    REJECTION_KINDS.has(String(value.kind)) &&
    isEvidenceText(value.detail, invalid, ["detail"]) &&
    sourceSites(value.sourceSites, (path, detail) => invalid?.(["sourceSites", ...path], detail))
  );
}

/** Validate one exact optimization candidate. */
function candidate(value: unknown, invalid?: EvidenceFieldFailure): boolean {
  if (
    !isEvidenceRecord(value) ||
    !hasExactEvidenceKeys(value, ["id", "feasibility"]) ||
    !isEvidenceText(value.id, invalid, ["id"]) ||
    !isEvidenceRecord(value.feasibility)
  ) {
    return false;
  }
  if (value.feasibility.kind === "feasible") {
    return (
      hasExactEvidenceKeys(value.feasibility, ["kind", "vector"]) &&
      costVector(value.feasibility.vector, (path, detail) =>
        invalid?.(["feasibility", "vector", ...path], detail),
      )
    );
  }
  return (
    value.feasibility.kind === "rejected" &&
    hasExactEvidenceKeys(value.feasibility, ["kind", "reasons"]) &&
    Array.isArray(value.feasibility.reasons) &&
    value.feasibility.reasons.length > 0 &&
    value.feasibility.reasons.every((item, index) =>
      hardRejection(item, (path, detail) =>
        invalid?.(["feasibility", "reasons", index, ...path], detail),
      ),
    )
  );
}

/**
 * Validate only the selected construction's relative explanation. It is not a
 * new numeric cost entry and cannot make an unknown absolute path comparable.
 */
function routeProof(
  value: unknown,
  baseline: Record<string, unknown>,
  selected: Record<string, unknown>,
  invalid?: EvidenceFieldFailure,
): boolean {
  if (
    !isEvidenceRecord(value) ||
    !hasExactEvidenceKeys(value, ["inputModel", "paths"]) ||
    value.inputModel !== "per-input-value" ||
    !Array.isArray(value.paths) ||
    value.paths.length === 0
  )
    return false;
  const baselinePaths = baseline.pathCycles as Record<string, unknown>[];
  const selectedPaths = selected.pathCycles as Record<string, unknown>[];
  const ids = new Set(baselinePaths.map((path) => String(path.pathId)));
  if (
    value.paths.length !== ids.size ||
    selectedPaths.length !== ids.size ||
    selectedPaths.some((path) => !ids.has(String(path.pathId))) ||
    [...baselinePaths, ...selectedPaths].some((path) => {
      const cycles = path.cycles as Record<string, unknown>;
      return cycles.kind !== "exact" && cycles.kind !== "range";
    })
  )
    return false;
  for (const [index, path] of value.paths.entries()) {
    const fail: EvidenceFieldFailure = (fields, detail) =>
      invalid?.(["paths", index, ...fields], detail);
    if (
      !isEvidenceRecord(path) ||
      !hasExactEvidenceKeys(path, ["pathId", "maxDelta", "leaves"]) ||
      typeof path.pathId !== "string" ||
      !ids.delete(path.pathId) ||
      typeof path.maxDelta !== "number" ||
      !Number.isSafeInteger(path.maxDelta) ||
      path.maxDelta > 0
    ) {
      fail(["maxDelta"], "expected a unique named path with a nonpositive safe-integer difference");
      return false;
    }
    if (!Array.isArray(path.leaves) || path.leaves.length === 0) return false;
    let total = 0;
    for (const [leafIndex, leaf] of path.leaves.entries()) {
      if (
        !isEvidenceRecord(leaf) ||
        !hasExactEvidenceKeys(leaf, ["kind", "sourceSites", "delta"]) ||
        !new Set(["exact", "matched", "opaque"]).has(String(leaf.kind)) ||
        typeof leaf.delta !== "number" ||
        !Number.isSafeInteger(leaf.delta) ||
        !Array.isArray(leaf.sourceSites) ||
        leaf.sourceSites.length === 0 ||
        !sourceSites(leaf.sourceSites, (fields, detail) =>
          fail(["leaves", leafIndex, "sourceSites", ...fields], detail),
        )
      )
        return false;
      total += leaf.delta;
      if (!Number.isSafeInteger(total)) return false;
    }
    if (total !== path.maxDelta) return false;
  }
  return ids.size === 0;
}

/** Validate a placement explanation without converting it into an absolute timing bound. */
function functionOrder(value: unknown): boolean {
  if (
    !isEvidenceRecord(value) ||
    !hasExactEvidenceKeys(value, [
      "beforeOrder",
      "afterOrder",
      "branchesChecked",
      "fasterBranches",
    ]) ||
    !Array.isArray(value.beforeOrder) ||
    !Array.isArray(value.afterOrder)
  )
    return false;
  const beforeOrder = value.beforeOrder,
    afterOrder = value.afterOrder;
  if (
    !beforeOrder.every((id) => isEvidenceText(id)) ||
    !afterOrder.every((id) => isEvidenceText(id)) ||
    new Set(beforeOrder).size !== beforeOrder.length ||
    new Set(afterOrder).size !== afterOrder.length ||
    beforeOrder.length !== afterOrder.length ||
    afterOrder.some((id) => !beforeOrder.includes(id)) ||
    canonicalEvidenceJson(value.beforeOrder) === canonicalEvidenceJson(value.afterOrder) ||
    !isEvidenceCount(value.branchesChecked) ||
    !Array.isArray(value.fasterBranches) ||
    value.fasterBranches.length === 0 ||
    value.fasterBranches.length > Number(value.branchesChecked)
  )
    return false;
  const sites = new Set<string>();
  const displacements = new Map<string, number>();
  return value.fasterBranches.every((edge) => {
    if (
      !isEvidenceRecord(edge) ||
      !hasExactEvidenceKeys(edge, [
        "functionId",
        "blockLabel",
        "instructionIndex",
        "opcode",
        "outcome",
        "beforeAddress",
        "afterAddress",
        "beforeTarget",
        "afterTarget",
        "beforeCycles",
        "afterCycles",
      ]) ||
      !isEvidenceText(edge.functionId) ||
      !beforeOrder.includes(edge.functionId) ||
      !isEvidenceText(edge.blockLabel) ||
      !isEvidenceCount(edge.instructionIndex) ||
      edge.outcome !== "taken" ||
      !["bcc", "bcs", "beq", "bne", "bpl", "bmi", "bvc", "bvs"].includes(String(edge.opcode)) ||
      ![edge.beforeAddress, edge.afterAddress, edge.beforeTarget, edge.afterTarget].every(
        (at) => typeof at === "number" && Number.isSafeInteger(at) && at >= 0 && at <= 0xffff,
      ) ||
      edge.beforeCycles !== 4 ||
      edge.afterCycles !== 3
    )
      return false;
    const key = `${String(edge.functionId)}\0${String(edge.blockLabel)}\0${String(edge.instructionIndex)}`;
    if (sites.has(key)) return false;
    sites.add(key);
    const displacement = Number(edge.afterAddress) - Number(edge.beforeAddress);
    const previous = displacements.get(String(edge.functionId));
    if (previous !== undefined && previous !== displacement) return false;
    displacements.set(String(edge.functionId), displacement);
    const oldPc = Number(edge.beforeAddress) + 2,
      nextPc = Number(edge.afterAddress) + 2;
    return (
      oldPc <= 0xffff &&
      nextPc <= 0xffff &&
      Number(edge.beforeTarget) - oldPc >= -128 &&
      Number(edge.beforeTarget) - oldPc <= 127 &&
      Number(edge.afterTarget) - nextPc >= -128 &&
      Number(edge.afterTarget) - nextPc <= 127 &&
      oldPc >>> 8 !== Number(edge.beforeTarget) >>> 8 &&
      nextPc >>> 8 === Number(edge.afterTarget) >>> 8
    );
  });
}

/** Validate one exact optimizer decision and all local references. */
export function decision(value: unknown, invalid?: EvidenceFieldFailure): boolean {
  if (
    !isEvidenceRecord(value) ||
    !hasExactEvidenceKeys(
      value,
      [
        "id",
        "scope",
        "mode",
        "sourceSites",
        "closurePoint",
        "baselineCandidateId",
        "selectedCandidateId",
        "candidates",
        "incomparableComponents",
        "tieBreak",
      ],
      ["routeProof", "functionOrder"],
    ) ||
    !isEvidenceText(value.id, invalid, ["id"]) ||
    !isEvidenceText(value.scope, invalid, ["scope"]) ||
    !new Set(["balanced", "speed", "size"]).has(String(value.mode)) ||
    !sourceSites(value.sourceSites, (path, detail) =>
      invalid?.(["sourceSites", ...path], detail),
    ) ||
    !CLOSURE_POINTS.has(String(value.closurePoint)) ||
    !isEvidenceText(value.baselineCandidateId, invalid, ["baselineCandidateId"]) ||
    !isEvidenceText(value.selectedCandidateId, invalid, ["selectedCandidateId"]) ||
    !Array.isArray(value.candidates) ||
    value.candidates.length === 0 ||
    !value.candidates.every((item, index) =>
      candidate(item, (path, detail) => invalid?.(["candidates", index, ...path], detail)),
    ) ||
    !isEvidenceOrdered(value.candidates as Record<string, unknown>[], (item) => String(item.id)) ||
    !areEvidenceStringsOrdered(value.incomparableComponents) ||
    !(value.incomparableComponents as string[]).every(
      (component, _itemIndex) =>
        component === "B" || component.startsWith("T:") || component.startsWith("R:"),
    ) ||
    !isEvidenceRecord(value.tieBreak)
  ) {
    return false;
  }
  if (value.functionOrder !== undefined && !functionOrder(value.functionOrder)) return false;
  const candidates = value.candidates as Record<string, unknown>[];
  const byId = new Map(candidates.map((item) => [String(item.id), item]));
  const feasible = new Map(
    candidates
      .filter((item) => (item.feasibility as Record<string, unknown>).kind === "feasible")
      .map((item) => [String(item.id), item.feasibility as Record<string, unknown>]),
  );
  const baselineCandidate = byId.get(String(value.baselineCandidateId));
  const selectedFeasible = feasible.get(String(value.selectedCandidateId));
  if (baselineCandidate === undefined || selectedFeasible === undefined) {
    return false;
  }
  if (value.functionOrder !== undefined) {
    const selectedId = String(value.selectedCandidateId);
    const suffix = ":function-order";
    const incumbent = feasible.get(selectedId.slice(0, -suffix.length));
    if (
      value.closurePoint !== "postLayout" ||
      value.baselineCandidateId === value.selectedCandidateId ||
      value.tieBreak.kind !== "none" ||
      !selectedId.endsWith(suffix) ||
      incumbent === undefined
    )
      return false;
    const before = incumbent.vector as Record<string, unknown>;
    const after = selectedFeasible.vector as Record<string, unknown>;
    if (
      before.programBytes !== after.programBytes ||
      canonicalEvidenceJson(before.resources) !== canonicalEvidenceJson(after.resources)
    )
      return false;
  }
  const baselineFeasibility = baselineCandidate.feasibility as Record<string, unknown>;
  if (baselineFeasibility.kind === "rejected") {
    if (baselineFeasibility.reasons === undefined) return false;
  } else if (baselineFeasibility.kind !== "feasible") {
    return false;
  }
  if (
    value.routeProof !== undefined &&
    (value.mode !== "balanced" ||
      value.closurePoint !== "postLayout" ||
      value.selectedCandidateId === value.baselineCandidateId ||
      baselineFeasibility.kind !== "feasible" ||
      !routeProof(
        value.routeProof,
        baselineFeasibility.vector as Record<string, unknown>,
        selectedFeasible.vector as Record<string, unknown>,
        (path, detail) => invalid?.(["routeProof", ...path], detail),
      ))
  )
    return false;
  const comparisonVector = (
    baselineFeasibility.kind === "feasible" ? baselineFeasibility.vector : selectedFeasible.vector
  ) as Record<string, unknown>;
  const admittedComponents = new Set<string>(["B"]);
  for (const path of comparisonVector.pathCycles as Record<string, unknown>[]) {
    admittedComponents.add(`T:${String(path.pathId)}`);
  }
  for (const resource of comparisonVector.resources as Record<string, unknown>[]) {
    admittedComponents.add(`R:${String(resource.id)}`);
  }
  if (
    (value.incomparableComponents as string[]).some(
      (component) => !admittedComponents.has(component),
    )
  ) {
    return false;
  }
  if (value.tieBreak.kind === "none") {
    return hasExactEvidenceKeys(value.tieBreak, ["kind"]);
  }
  if (
    value.tieBreak.kind !== "stableId" ||
    !hasExactEvidenceKeys(value.tieBreak, ["kind", "candidateIds"]) ||
    !areEvidenceStringsOrdered(value.tieBreak.candidateIds) ||
    value.tieBreak.candidateIds.length < 2 ||
    !(value.tieBreak.candidateIds as string[]).includes(String(value.selectedCandidateId)) ||
    !(value.tieBreak.candidateIds as string[]).every((id, _itemIndex) => feasible.has(id))
  ) {
    return false;
  }
  const vectors = (value.tieBreak.candidateIds as string[]).map((id) =>
    canonicalEvidenceJson(feasible.get(id)!.vector),
  );
  return vectors.every((vector) => vector === vectors[0]);
}
