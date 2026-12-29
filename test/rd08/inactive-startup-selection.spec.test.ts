import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { buildProfileSource, profileRecord, profileRecords } from "../rd05/profile-fixture.js";

/** The steps that go on from the compact form, in their order. */
const IMPROVED = ":known-values:register-values:known-values";

/**
 * Why the selected candidate would not be the compact form, or `undefined`
 * when it is: as built, or with values already in a register kept instead of
 * loaded again, first across the program and then within each block (the names of
 * those steps follow). It must occur exactly once, be feasible, and carry its own
 * costs: the improved form has 158 program bytes and 192 bytes of resident RAM
 * instead of 171 and 207; both use no zero page, no
 * scratch and three stack bytes, and have one path whose time is unknown.
 */
function compactSelectionFault(
  candidates: readonly Record<string, unknown>[],
  selectedId: unknown,
  compact: Record<string, unknown>,
): string | undefined {
  const compactId = String(compact["id"]);
  if (selectedId !== compactId && selectedId !== `${compactId}${IMPROVED}`)
    return `${String(selectedId)} is not the compact form`;
  const selected = candidates.filter((row) => row["id"] === selectedId);
  if (selected.length !== 1) return `${selected.length} candidates carry the selected id`;
  const feasibility = profileRecord(selected[0]!["feasibility"]);
  if (feasibility["kind"] !== "feasible") return "the selection is not feasible";
  const vector = profileRecord(feasibility["vector"]);
  const shorter = selectedId !== compactId;
  if (vector["programBytes"] !== (shorter ? 158 : 171)) return "wrong program bytes";
  const resources = Array.isArray(vector["resources"]) ? profileRecords(vector["resources"]) : [];
  const expected = { zeroPage: 0, residentRam: shorter ? 192 : 207, hardwareStack: 3, scratch: 0 };
  for (const [id, value] of Object.entries(expected)) {
    const found = resources.filter((resource) => resource["id"] === id);
    if (found.length !== 1 || found[0]!["value"] !== value) return `wrong or missing ${id}`;
  }
  const paths = Array.isArray(vector["pathCycles"]) ? profileRecords(vector["pathCycles"]) : [];
  if (paths.length !== 1 || profileRecord(paths[0]!["cycles"])["kind"] !== "unknown")
    return "not exactly one path of unknown time";
  return undefined;
}

const source = `module Game;
let seed: byte = 3;
let rows: byte[8];
let out: byte[16];
function row(table: const byte[8], column: word): byte { return table[column & 7]; }
function main(): void {
  for (let i: word = 0; i < 16; i += 1) { out[i] = row(rows, word(seed) + i); }
}
`;

it("ranks inactive compact startup once without tying on unknown timing", async () => {
  const { costs, prg } = await buildProfileSource(source, "c64-pal-prg-kernal-6581", "size");
  const decisions = profileRecords(costs["decisions"]).filter(
    (row) => row["id"] === "size.whole-program",
  );
  expect(decisions).toHaveLength(1);
  const decision = decisions[0]!;
  const candidates = profileRecords(decision["candidates"]);

  // With no startup loop to emit, the looped form is neither a rival nor a rejected build.
  const variants = (suffix: string) =>
    candidates.filter((row) => {
      const id = row["id"];
      return typeof id === "string" && id.endsWith(`:closed:original:${suffix}`);
    });
  expect(variants("compact-looped")).toEqual([]);
  expect(variants("full")).toMatchObject([
    { feasibility: { kind: "feasible", vector: { programBytes: 709 } } },
  ]);
  const compact = variants("compact-unrolled");
  expect(compact).toMatchObject([
    {
      feasibility: {
        kind: "feasible",
        vector: {
          programBytes: 171,
          pathCycles: [{ cycles: { kind: "unknown" } }],
          resources: expect.arrayContaining([
            expect.objectContaining({ id: "zeroPage", value: 0 }),
            expect.objectContaining({ id: "residentRam", value: 207 }),
            expect.objectContaining({ id: "hardwareStack", value: 3 }),
            expect.objectContaining({ id: "scratch", value: 0 }),
          ]),
        },
      },
    },
  ]);
  expect(
    compactSelectionFault(candidates, decision["selectedCandidateId"], compact[0]!),
  ).toBeUndefined();
  expect(decision).toMatchObject({ tieBreak: { kind: "none" }, incomparableComponents: [] });
  expect(createHash("sha256").update(prg).digest("hex")).toBe(
    "0f2104dfaadd8a1acd125e345ba15ec4b0cc044a362826a29c46913ab6a8f978",
  );
});

it("refuses a selection that is repeated, rejected or carries other costs", () => {
  const id = "p:closed:original:compact-unrolled";
  const selected = `${id}${IMPROVED}`;
  const resources = (residentRam: number) =>
    Object.entries({ zeroPage: 0, residentRam, hardwareStack: 3, scratch: 0 }).map(
      ([resourceId, value]) => ({ id: resourceId, value }),
    );
  const unknownPath = [{ cycles: { kind: "unknown" } }];
  const row = (rowId: string, vector: object, kind = "feasible") => ({
    id: rowId,
    feasibility: { kind, vector },
  });
  const compact = row(id, {
    programBytes: 171,
    resources: resources(207),
    pathCycles: unknownPath,
  });
  const known = { programBytes: 158, resources: resources(192), pathCycles: unknownPath };
  expect(compactSelectionFault([compact, row(selected, known)], selected, compact)).toBeUndefined();
  for (const candidates of [
    [compact, row(selected, known), row(selected, known)],
    [compact, row(selected, known, "rejected")],
    [compact, row(selected, { ...known, programBytes: 157 })],
    [compact, row(selected, { ...known, resources: resources(192).slice(1) })],
    [compact, row(selected, { ...known, pathCycles: [] })],
    [compact],
  ])
    expect(compactSelectionFault(candidates, selected, compact)).toBeDefined();
});
