import { expect, it } from "vitest";
import { costsEvidenceValue } from "./costs-evidence-validator.js";

/** Minimal reconciled evidence: assumptions have no numeric contribution. */
function document() {
  const assumption = {
    kind: "assumption",
    id: "a",
    owner: { kind: "function", id: "Game.main" },
    sourceSites: [{ path: "src/game.blend", startByte: 10, endByte: 20 }],
    dependencyIds: [] as string[],
  };
  const cycles = {
    kind: "cycles",
    id: "cycles:entry",
    owner: { kind: "compiler", id: "pipeline" },
    pathId: "entry",
    cycles: { kind: "exact", value: 4 },
    traffic: [],
    sourceSites: [],
    dependencyIds: ["a"],
  };
  const entries: Record<string, unknown>[] = [assumption, cycles];
  return {
    kind: "blend65.costs",
    schemaVersion: 1,
    mode: "none",
    totals: {
      programBytes: 0,
      pathCycles: [{ pathId: "entry", cycles: { kind: "exact", value: 4 } }],
      resources: ["zeroPage", "residentRam", "hardwareStack", "scratch"].map((id) => ({
        kind: "standard",
        id,
        value: 0,
      })),
    },
    entries,
    decisions: [],
  };
}

it("should accept an attributed assumption dependency without adding numeric cost", () => {
  expect(costsEvidenceValue(document())).toBe(true);
});

it.each([
  ["empty identity", { id: "" }],
  ["missing owner", { owner: undefined }],
  ["unknown owner", { owner: { kind: "unowned", id: "x" } }],
  ["missing attribution", { sourceSites: [] }],
  ["escaping source path", { sourceSites: [{ path: "../outside", startByte: 0, endByte: 1 }] }],
  [
    "reversed source span",
    { sourceSites: [{ path: "src/game.blend", startByte: 20, endByte: 10 }] },
  ],
  ["numeric contribution", { bytes: 1 }],
  ["missing dependencies", { dependencyIds: undefined }],
])("should reject an assumption with %s", (_name, change) => {
  const value = document();
  value.entries[0] = { ...value.entries[0]!, ...change };
  expect(costsEvidenceValue(value)).toBe(false);
});

it.each([
  ["dangling dependency", ["missing"]],
  ["duplicate dependencies", ["a", "a"]],
  ["self dependency", ["cycles:entry"]],
])("should reject a cycles entry's %s", (_name, dependencies) => {
  const value = document();
  value.entries[1]!.dependencyIds = dependencies;
  expect(costsEvidenceValue(value)).toBe(false);
});

it("should reject a dependency cycle through an assumption", () => {
  const value = document();
  value.entries[0]!.dependencyIds = ["cycles:entry"];
  expect(costsEvidenceValue(value)).toBe(false);
});

it("should keep separate assumption identities in canonical order", () => {
  const value = document();
  const second = { ...value.entries[0]!, id: "b" };
  value.entries.splice(1, 0, second);
  value.entries[2]!.dependencyIds = ["a", "b"];
  expect(costsEvidenceValue(value)).toBe(true);
  value.entries.splice(0, 2, second, value.entries[0]!);
  expect(costsEvidenceValue(value)).toBe(false);
});

it("should reject duplicate entry identities even across different kinds", () => {
  const value = document();
  value.entries[1]!.id = "a";
  expect(costsEvidenceValue(value)).toBe(false);
});
