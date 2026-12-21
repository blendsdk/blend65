import type { CostsEvidence } from "./evidence-types.js";
import type { EvidenceFieldFailure } from "./evidence-diagnostics.js";
import { sourceSites, measuredValue, costVector } from "./costs-value-validation.js";
import { decision } from "./costs-decision-validator.js";
import {
  areEvidenceStringsOrdered,
  evidenceItems,
  canonicalEvidenceJson,
  hasExactEvidenceKeys,
  isEvidenceCount,
  isEvidenceOrdered,
  isEvidenceRecord,
  isEvidenceText,
} from "./evidence-validation.js";

const OPTIMIZATION = new Set(["none", "balanced", "speed", "size"]);
const OWNER_KINDS = new Set([
  "function",
  "symbol",
  "asset",
  "compiler",
  "platform",
  "loadUnit",
  "candidate",
]);
const COMPONENTS = new Set([
  "code",
  "initializedData",
  "bss",
  "global",
  "sfa",
  "zeroPage",
  "hardwareStack",
  "asset",
  "helper",
  "table",
  "loader",
  "scratch",
  "padding",
  "reservation",
  "diskFile",
  "diskMetadata",
  "sectorOverhead",
  "existingRom",
  "callSite",
  "startup",
  "exit",
  "branchRepair",
  "replication",
  "platform",
]);
const PROGRAM_COMPONENTS = new Set([
  "code",
  "initializedData",
  "asset",
  "helper",
  "table",
  "loader",
  "padding",
  "callSite",
  "startup",
  "exit",
  "branchRepair",
  "replication",
  "platform",
]);
const RESIDENT_COMPONENTS = new Set([
  ...PROGRAM_COMPONENTS,
  "bss",
  "global",
  "sfa",
  "zeroPage",
  "hardwareStack",
  "scratch",
  "reservation",
]);
const DISK_FORBIDDEN = new Set([
  "bss",
  "sfa",
  "zeroPage",
  "hardwareStack",
  "scratch",
  "reservation",
  "existingRom",
]);
/** Validate one exact cost owner. */
function owner(value: unknown, invalid?: EvidenceFieldFailure): boolean {
  return (
    isEvidenceRecord(value) &&
    hasExactEvidenceKeys(value, ["kind", "id"]) &&
    OWNER_KINDS.has(String(value.kind)) &&
    isEvidenceText(value.id, invalid, ["id"])
  );
}

/** Return whether one byte accounting/component pair is admitted. */
function admittedPair(accounting: unknown, component: unknown): boolean {
  if (!isEvidenceText(accounting) || !COMPONENTS.has(String(component))) return false;
  switch (accounting) {
    case "program":
      return PROGRAM_COMPONENTS.has(String(component));
    case "residentRam":
      return RESIDENT_COMPONENTS.has(String(component));
    case "zeroPage":
      return new Set(["sfa", "zeroPage", "scratch", "reservation"]).has(String(component));
    case "sfa":
      return component === "sfa";
    case "hardwareStack":
      return component === "hardwareStack";
    case "scratch":
      return component === "scratch";
    case "diskFile":
    case "diskContainer":
      return !DISK_FORBIDDEN.has(String(component));
    case "existingRom":
      return component === "existingRom";
    default:
      return false;
  }
}

/** Validate one exact machine-traffic entry. */
function traffic(value: unknown, invalid?: EvidenceFieldFailure): boolean {
  return (
    isEvidenceRecord(value) &&
    hasExactEvidenceKeys(value, ["kind", "target", "count"]) &&
    new Set(["read", "write", "rmw", "bankSwitch", "loaderTransfer"]).has(String(value.kind)) &&
    isEvidenceText(value.target, invalid, ["target"]) &&
    measuredValue(value.count, (path, detail) => invalid?.(["count", ...path], detail))
  );
}

/** Validate one closed cost-entry union. */
function entry(value: unknown, invalid?: EvidenceFieldFailure): boolean {
  if (!isEvidenceRecord(value)) {
    invalid?.([], "expected an object record");
    return false;
  }
  if (
    !isEvidenceText(value.id, invalid, ["id"]) ||
    !owner(value.owner, (path, detail) => invalid?.(["owner", ...path], detail))
  )
    return false;
  if (value.kind === "assumption") {
    return (
      hasExactEvidenceKeys(value, ["kind", "id", "owner", "sourceSites", "dependencyIds"]) &&
      sourceSites(value.sourceSites, (path, detail) =>
        invalid?.(["sourceSites", ...path], detail),
      ) &&
      Array.isArray(value.sourceSites) &&
      value.sourceSites.length > 0 &&
      areEvidenceStringsOrdered(value.dependencyIds)
    );
  }
  if (value.kind === "bytes") {
    return (
      hasExactEvidenceKeys(value, [
        "kind",
        "id",
        "owner",
        "component",
        "accounting",
        "bytes",
        "sourceSites",
        "dependencyIds",
      ]) &&
      admittedPair(value.accounting, value.component) &&
      isEvidenceCount(value.bytes, invalid, ["bytes"]) &&
      sourceSites(value.sourceSites, (path, detail) =>
        invalid?.(["sourceSites", ...path], detail),
      ) &&
      areEvidenceStringsOrdered(value.dependencyIds)
    );
  }
  if (value.kind === "blocks") {
    return (
      hasExactEvidenceKeys(value, [
        "kind",
        "id",
        "owner",
        "component",
        "blocks",
        "sourceSites",
        "dependencyIds",
      ]) &&
      new Set(["diskFile", "diskMetadata", "sectorOverhead"]).has(String(value.component)) &&
      isEvidenceCount(value.blocks, invalid, ["blocks"]) &&
      sourceSites(value.sourceSites, (path, detail) =>
        invalid?.(["sourceSites", ...path], detail),
      ) &&
      areEvidenceStringsOrdered(value.dependencyIds)
    );
  }
  return (
    value.kind === "cycles" &&
    hasExactEvidenceKeys(value, [
      "kind",
      "id",
      "owner",
      "pathId",
      "cycles",
      "traffic",
      "sourceSites",
      "dependencyIds",
    ]) &&
    isEvidenceText(value.pathId, invalid, ["pathId"]) &&
    measuredValue(value.cycles, (path, detail) => invalid?.(["cycles", ...path], detail)) &&
    Array.isArray(value.traffic) &&
    value.traffic.every((item, index) =>
      traffic(item, (path, detail) => invalid?.(["traffic", index, ...path], detail)),
    ) &&
    isEvidenceOrdered(
      value.traffic as Record<string, unknown>[],
      (item) => `${String(item.kind)}\0${String(item.target)}`,
    ) &&
    sourceSites(value.sourceSites, (path, detail) => invalid?.(["sourceSites", ...path], detail)) &&
    areEvidenceStringsOrdered(value.dependencyIds)
  );
}

/** Return the required canonical order key for cost entries. */
function entryKey(value: Record<string, unknown>): string {
  const itemOwner = value.owner as Record<string, unknown>;
  const discriminator =
    value.kind === "bytes"
      ? `${String(value.accounting)}\0${String(value.component)}`
      : value.kind === "blocks"
        ? String(value.component)
        : value.kind === "assumption"
          ? ""
          : String(value.pathId);
  return `${String(value.kind)}\0${discriminator}\0${String(itemOwner.kind)}\0${String(itemOwner.id)}\0${String(value.id)}`;
}

/** Return whether entry dependencies resolve and contain no cycle. */
function dependenciesAreClosed(entries: readonly Record<string, unknown>[]): boolean {
  const byId = new Map(entries.map((item) => [String(item.id), item]));
  if (byId.size !== entries.length) return false;
  for (const item of entries) {
    const dependencies = item.dependencyIds as string[];
    if (dependencies.some((id) => !byId.has(id) || id === item.id)) return false;
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): boolean => {
    if (visiting.has(id)) return false;
    if (visited.has(id)) return true;
    visiting.add(id);
    for (const dependency of byId.get(id)!.dependencyIds as string[]) {
      if (!visit(dependency)) return false;
    }
    visiting.delete(id);
    visited.add(id);
    return true;
  };
  return [...byId.keys()].every(visit);
}

/** Compose directly comparable exact/range cycle entries for one semantic path. */
function composedCycles(
  entries: readonly Record<string, unknown>[],
): Record<string, unknown> | null {
  const values = entries.map(({ cycles }) => cycles as Record<string, unknown>);
  if (values.length === 0) return null;
  if (values.some(({ kind }) => kind === "unknown")) return { kind: "unknown" };
  if (values.some(({ kind }) => kind === "symbolic")) {
    return values.length === 1 ? values[0]! : null;
  }
  const minimum = values.reduce(
    (sum, item) =>
      sum + (item.kind === "exact" ? (item.value as number) : (item.minimum as number)),
    0,
  );
  const maximum = values.reduce(
    (sum, item) =>
      sum + (item.kind === "exact" ? (item.value as number) : (item.maximum as number)),
    0,
  );
  return minimum === maximum
    ? { kind: "exact", value: minimum }
    : { kind: "range", minimum, maximum };
}

/** Validate the complete closed costs-evidence version-1 value. */
export function costsEvidenceValue(
  value: unknown,
  invalid?: EvidenceFieldFailure,
): value is CostsEvidence {
  if (!isEvidenceRecord(value)) {
    invalid?.([], "record must be an object record");
    return false;
  }
  if (
    !hasExactEvidenceKeys(value, [
      "kind",
      "schemaVersion",
      "mode",
      "totals",
      "entries",
      "decisions",
    ])
  ) {
    invalid?.([], "record must contain exactly its required and optional fields");
    return false;
  }
  if (value.kind !== "blend65.costs") {
    invalid?.(["kind"], "kind must identify this artifact family");
    return false;
  }
  if (value.schemaVersion !== 1) {
    invalid?.(["schemaVersion"], "schemaVersion must equal 1");
    return false;
  }
  if (!OPTIMIZATION.has(String(value.mode))) {
    invalid?.(
      ["mode"],
      "optimization mode must be supported and agree with decision records; none has no decisions",
    );
    return false;
  }
  if (!costVector(value.totals, (path, detail) => invalid?.(["totals", ...path], detail))) {
    invalid?.(
      ["totals"],
      "totals must contain valid nonnegative costs, ordered cycle bounds and standard resources",
    );
    return false;
  }
  if (
    !evidenceItems(
      value.entries,
      (item, _index, report) => entry(item, report),
      invalid,
      ["entries"],
      "expected a bytes/blocks/cycles/assumption entry with valid ownership, attribution and costs",
    )
  ) {
    return false;
  }
  if (!isEvidenceOrdered(value.entries as Record<string, unknown>[], entryKey)) {
    invalid?.(["entries"], "entries must be unique and in canonical order");
    return false;
  }
  if (!dependenciesAreClosed(value.entries as Record<string, unknown>[])) {
    invalid?.(["entries"], "entry dependency IDs must be closed and acyclic");
    return false;
  }
  if (
    !evidenceItems(
      value.decisions,
      (item, _index, report) => decision(item, report),
      invalid,
      ["decisions"],
      "expected a decision record with valid candidates, costs and selected outcome",
    )
  ) {
    return false;
  }
  if (!isEvidenceOrdered(value.decisions as Record<string, unknown>[], (item) => String(item.id))) {
    invalid?.(["decisions"], "decisions must be unique and in canonical order");
    return false;
  }
  if (value.mode === "none" && value.decisions.length !== 0) {
    invalid?.(
      ["decisions"],
      "optimization mode must be supported and agree with decision records; none has no decisions",
    );
    return false;
  }
  if ((value.decisions as Record<string, unknown>[]).some(({ mode }) => mode !== value.mode)) {
    invalid?.(
      ["decisions"],
      "optimization mode must be supported and agree with decision records; none has no decisions",
    );
    return false;
  }
  const totals = value.totals as Record<string, unknown>;
  const entries = value.entries as Record<string, unknown>[];
  const programBytes = entries
    .filter((item) => item.kind === "bytes" && item.accounting === "program")
    .reduce((sum, item) => sum + (item.bytes as number), 0);
  if (programBytes !== totals.programBytes) {
    invalid?.(
      ["totals", "programBytes"],
      "programBytes must equal the sum of program-accounted byte entries",
    );
    return false;
  }
  const pathCycles = totals.pathCycles as Record<string, unknown>[];
  if (
    pathCycles.some((path) => {
      const matching = entries.filter(
        (item) => item.kind === "cycles" && item.pathId === path.pathId,
      );
      const composed = composedCycles(matching);
      return (
        composed === null || canonicalEvidenceJson(composed) !== canonicalEvidenceJson(path.cycles)
      );
    })
  ) {
    invalid?.(
      ["totals", "pathCycles"],
      "path cycle totals must match the composition of their cycle entries",
    );
    return false;
  }
  if (
    entries.some(
      (item) => item.kind === "cycles" && !pathCycles.some(({ pathId }) => pathId === item.pathId),
    )
  ) {
    invalid?.(["entries"], "path cycle totals must match the composition of their cycle entries");
    return false;
  }
  const dimensions = new Set<string>();
  for (const item of entries.filter(({ kind }) => kind === "bytes")) {
    const itemOwner = item.owner as Record<string, unknown>;
    const identity = `${String(itemOwner.kind)}\0${String(itemOwner.id)}\0${String(item.component)}\0${String(item.accounting)}`;
    if (dimensions.has(identity)) {
      invalid?.(
        ["entries"],
        "byte entries must not repeat an owner/component/accounting dimension",
      );
      return false;
    }
    dimensions.add(identity);
  }
  return true;
}
