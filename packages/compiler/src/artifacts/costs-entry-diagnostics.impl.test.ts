import { expect, it } from "vitest";
import { costsEvidenceValue } from "./costs-evidence-validator.js";
import { validateCostsEvidence } from "./evidence.js";

/** Zero costs isolate an entry-shape failure from unrelated attribution and reconciliation. */
function document(entries: readonly unknown[] = []) {
  return {
    kind: "blend65.costs",
    schemaVersion: 1,
    mode: "none",
    totals: {
      programBytes: 0,
      pathCycles: [],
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

it("should accept the unchanged zero-cost control", () => {
  expect(costsEvidenceValue(document())).toBe(true);
});

it.each([
  { name: "null", value: null },
  { name: "text", value: "not-a-record-é" },
  { name: "number", value: 7 },
  { name: "boolean", value: false },
  { name: "array", value: [] },
])("should explain the object shape required by a non-record costs element $name", ({ value }) => {
  const result = validateCostsEvidence(Buffer.from(JSON.stringify(document([value]))));
  expect(result.kind).toBe("error");
  if (result.kind !== "error") throw new Error("Expected an entry-shape refusal");
  expect(result.record.pointer).toBe("/entries/0");
  expect(result.record.message).toMatch(/expected an? (?:object|record)/iu);
});

it("should retain the entry-specific invariant for a malformed record", () => {
  const result = validateCostsEvidence(
    Buffer.from(
      JSON.stringify(
        document([
          { kind: "unsupported", id: "entry", owner: { kind: "compiler", id: "pipeline" } },
        ]),
      ),
    ),
  );
  expect(result.kind).toBe("error");
  if (result.kind !== "error") throw new Error("Expected a malformed entry refusal");
  expect(result.record.pointer).toBe("/entries/0");
  expect(result.record.message).toContain(
    "expected a bytes/blocks/cycles/assumption entry with valid ownership, attribution and costs",
  );
});
