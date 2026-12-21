import type { EvidenceFieldFailure } from "./evidence-diagnostics.js";
import {
  hasExactEvidenceKeys,
  isEvidenceCount,
  isEvidenceOrdered,
  isEvidencePath,
  isEvidenceRecord,
  isEvidenceText,
} from "./evidence-validation.js";

const STANDARD_RESOURCES = ["zeroPage", "residentRam", "hardwareStack", "scratch"] as const;

/** Validate one source site used by cost attribution. */
function sourceSite(value: unknown, invalid?: EvidenceFieldFailure): boolean {
  return (
    isEvidenceRecord(value) &&
    hasExactEvidenceKeys(value, ["path", "startByte", "endByte"]) &&
    isEvidencePath(value.path, invalid, ["path"]) &&
    isEvidenceCount(value.startByte, invalid, ["startByte"]) &&
    isEvidenceCount(value.endByte, invalid, ["endByte"]) &&
    value.startByte <= value.endByte
  );
}

/** Validate a canonical source-site array. */
export function sourceSites(value: unknown, invalid?: EvidenceFieldFailure): boolean {
  return (
    Array.isArray(value) &&
    value.every((item, index) =>
      sourceSite(item, (path, detail) => invalid?.([index, ...path], detail)),
    ) &&
    isEvidenceOrdered(
      value as Record<string, unknown>[],
      (site) =>
        `${String(site.path)}\0${String(site.startByte).padStart(16, "0")}\0${String(site.endByte).padStart(16, "0")}`,
    )
  );
}

/** Validate one closed measured-value union. */
export function measuredValue(value: unknown, invalid?: EvidenceFieldFailure): boolean {
  if (!isEvidenceRecord(value)) return false;
  if (value.kind === "unknown") return hasExactEvidenceKeys(value, ["kind"]);
  if (value.kind === "exact") {
    return (
      hasExactEvidenceKeys(value, ["kind", "value"]) &&
      isEvidenceCount(value.value, invalid, ["value"])
    );
  }
  if (value.kind === "range") {
    const valid =
      hasExactEvidenceKeys(value, ["kind", "minimum", "maximum"]) &&
      isEvidenceCount(value.minimum, invalid, ["minimum"]) &&
      isEvidenceCount(value.maximum, invalid, ["maximum"]) &&
      value.minimum <= value.maximum;
    if (!valid) invalid?.([], "expected nonnegative cycle range bounds with minimum <= maximum");
    return valid;
  }
  return (
    value.kind === "symbolic" &&
    hasExactEvidenceKeys(value, ["kind", "expression", "variables"]) &&
    isEvidenceText(value.expression, invalid, ["expression"]) &&
    Array.isArray(value.variables) &&
    value.variables.every(
      (variable, itemIndex) =>
        isEvidenceRecord(variable) &&
        hasExactEvidenceKeys(variable, ["name", "minimum", "maximum"]) &&
        isEvidenceText(variable.name, invalid, ["variables", itemIndex, "name"]) &&
        isEvidenceCount(variable.minimum, invalid, ["variables", itemIndex, "minimum"]) &&
        isEvidenceCount(variable.maximum, invalid, ["variables", itemIndex, "maximum"]) &&
        variable.minimum <= variable.maximum,
    ) &&
    isEvidenceOrdered(value.variables as Record<string, unknown>[], (variable) =>
      String(variable.name),
    )
  );
}

/** Validate one optimizer cost vector. */
export function costVector(value: unknown, invalid?: EvidenceFieldFailure): boolean {
  if (
    !isEvidenceRecord(value) ||
    !hasExactEvidenceKeys(value, ["programBytes", "pathCycles", "resources"]) ||
    !isEvidenceCount(value.programBytes, invalid, ["programBytes"]) ||
    !Array.isArray(value.pathCycles) ||
    !value.pathCycles.every(
      (path, index) =>
        isEvidenceRecord(path) &&
        hasExactEvidenceKeys(path, ["pathId", "cycles"]) &&
        isEvidenceText(path.pathId, invalid, ["pathCycles", index, "pathId"]) &&
        measuredValue(path.cycles, (path, detail) =>
          invalid?.(["pathCycles", index, "cycles", ...path], detail),
        ),
    ) ||
    new Set(value.pathCycles.map((path) => (path as Record<string, unknown>).pathId)).size !==
      value.pathCycles.length ||
    !Array.isArray(value.resources) ||
    value.resources.length < STANDARD_RESOURCES.length
  ) {
    return false;
  }
  for (let index = 0; index < STANDARD_RESOURCES.length; index += 1) {
    const resource = value.resources[index];
    if (
      !isEvidenceRecord(resource) ||
      !hasExactEvidenceKeys(resource, ["kind", "id", "value"]) ||
      resource.kind !== "standard" ||
      resource.id !== STANDARD_RESOURCES[index] ||
      !isEvidenceCount(resource.value, invalid, ["resources", index, "value"])
    ) {
      return false;
    }
  }
  const pathCycles = value.pathCycles as Record<string, unknown>[];
  const profile = value.resources.slice(STANDARD_RESOURCES.length);
  const numericWorst = (measured: unknown): number | null => {
    if (!isEvidenceRecord(measured)) return null;
    if (measured.kind === "exact") return measured.value as number;
    if (measured.kind === "range") return measured.maximum as number;
    return null;
  };
  let priorKnownWorst: number | null = null;
  for (const path of pathCycles) {
    const current = numericWorst(path.cycles);
    if (current === null) continue;
    if (priorKnownWorst !== null && priorKnownWorst < current) return false;
    priorKnownWorst = current;
  }
  return (
    profile.every(
      (resource) =>
        isEvidenceRecord(resource) &&
        hasExactEvidenceKeys(resource, ["kind", "id", "value"]) &&
        resource.kind === "profile" &&
        isEvidenceText(resource.id) &&
        isEvidenceCount(resource.value),
    ) &&
    new Set(value.resources.map((resource) => (resource as Record<string, unknown>).id)).size ===
      value.resources.length
  );
}
