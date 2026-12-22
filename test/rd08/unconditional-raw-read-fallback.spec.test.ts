import { createHash } from "node:crypto";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import { unoptimizedPublished } from "../rd05/selection-evidence.js";

const target = "c64-pal-prg-kernal-6581";
const optimization = "size";
const fullSuffix = ":closed:original:full";
const unprovedObservation =
  "Raw indirect calls, control flow, platform or asynchronous observations remain unproved";

const source = `module Game;
place(at: $30FC) let rows: byte[8];
place(at: $3202) let result: byte;
export function row(data: const byte[8], column: word): byte {
  return data[column & 7];
}
export function observed(): void {}
export function main(): void {
  while (true) {
    let column: word = peekw($3200);
    result = row(rows, column);
    observed();
  }
}
`;

const variations = [
  {
    name: "an indexed page-fix read can touch the raw word",
    // A crossing can read from the old page at $3200–$3201 before reaching the array element.
    original: "place(at: $30FC) let rows: byte[8];",
    replacement: "place(at: $32FC) let rows: byte[8];",
    reason: "A competing machine access overlaps the fixed raw read",
  },
  {
    name: "an initialized object owns the raw word",
    original: "place(at: $3202) let result: byte;",
    replacement: "place(at: $3200) let input: word = 42;\nplace(at: $3202) let result: byte;",
    reason: "Fixed raw read has no exact returning machine cycle",
  },
  {
    name: "the raw word is read from a platform address",
    original: "peekw($3200)",
    replacement: "peekw($D020)",
    reason: unprovedObservation,
  },
  {
    name: "the raw word address is computed at run time",
    original: "peekw($3200)",
    replacement: "peekw($3200 + word(peek($3300)))",
    reason: unprovedObservation,
    optimizedBaseline: "6ebe7962bfcd7c977f887838f9b7a47273ca2b1041d7c5d42577fac56f755ddd",
  },
  {
    name: "the loop also writes to the raw word",
    original: "    observed();",
    replacement: "    poke($3200, 0);\n    observed();",
    reason: unprovedObservation,
  },
  {
    name: "the row call is conditional",
    original: "    result = row(rows, column);",
    replacement: "    if (column > 7) { result = row(rows, column); }",
    reason: unprovedObservation,
  },
  {
    name: "the observation call does not return",
    original: "export function observed(): void {}",
    replacement: "export function observed(): void { while (true) {} }",
    reason: unprovedObservation,
  },
] as const;

/** Apply exactly one change so a stale match cannot silently test the unchanged fixture. */
function varySource(original: string, replacement: string): string {
  const position = source.indexOf(original);
  if (position < 0 || position !== source.lastIndexOf(original) || original === replacement)
    throw new Error(`Expected exactly one source change at ${JSON.stringify(original)}`);
  return source.replace(original, replacement);
}

/** Require a legal build and read the exact generation before building the other mode. */
async function buildArtifacts(project: string, mode: "none" | typeof optimization) {
  const built = await buildProject({ project, optimization: mode, boundsChecks: false });
  if (built.kind !== "success")
    throw new Error(`Expected a successful ${mode} build: ${JSON.stringify(built.diagnostics)}`);
  return readProfileArtifacts(built);
}

/** Find the optimized decision and reject missing or malformed selection evidence. */
function wholeProgramDecision(costs: Record<string, unknown>) {
  const decisions = profileRecords(costs.decisions).filter(
    (decision) => decision.id === `${optimization}.whole-program` && decision.mode === optimization,
  );
  expect(decisions, "size whole-program decision").toHaveLength(1);
  const decision = decisions[0];
  if (decision === undefined) throw new Error("Missing size whole-program decision");

  const { selectedCandidateId } = decision;
  if (typeof selectedCandidateId !== "string" || selectedCandidateId.length === 0)
    throw new TypeError("Missing selected whole-program candidate ID");
  return { decision, selectedCandidateId };
}

/** Require the full construction to be considered and check reasons only on rejected candidates. */
function expectFullRejection(decision: Record<string, unknown>, expectedDetail: string): void {
  const fullCandidates = profileRecords(decision.candidates).filter(({ id }) => {
    if (typeof id !== "string" || id.length === 0)
      throw new TypeError("Missing whole-program candidate ID");
    return id.endsWith(fullSuffix);
  });
  expect(fullCandidates.length, "reported full candidates").toBeGreaterThan(0);

  const rejected = fullCandidates
    .map(({ feasibility }) => profileRecord(feasibility))
    .filter(({ kind }) => {
      if (kind !== "feasible" && kind !== "rejected")
        throw new TypeError("Invalid full candidate feasibility");
      return kind === "rejected";
    });
  expect(rejected.length, "rejected full candidates").toBeGreaterThan(0);

  const layoutDetails = rejected.flatMap(({ reasons }) =>
    profileRecords(reasons).flatMap(({ kind, detail }) => {
      if (typeof kind !== "string") throw new TypeError("Missing rejection reason kind");
      if (kind !== "layout") return [];
      if (typeof detail !== "string") throw new TypeError("Missing layout rejection detail");
      return [detail];
    }),
  );
  expect(layoutDetails, "layout reasons for rejecting the full construction").toContain(
    expectedDetail,
  );
}

/** Hash the full serialized PRG, including the two-byte load address. */
function prgHash(prg: Buffer): string {
  return createHash("sha256").update(prg).digest("hex");
}

// Unknown control, non-RAM effects and other occupants keep the safe construction.
for (const variation of variations) {
  const { name, original, replacement, reason } = variation;
  it(`retains canonical output when ${name}`, async () => {
    await withProfileProject(varySource(original, replacement), target, async (project) => {
      const optimized = await buildArtifacts(project, optimization);
      const { decision, selectedCandidateId } = wholeProgramDecision(optimized.costs);

      // The safe construction is the canonical reuse or, where size's own rule
      // ranks it ahead, the unoptimized build itself; never a transformation.
      if (unoptimizedPublished(optimized.costs, optimization)) {
        const unoptimized = await buildArtifacts(project, "none");
        expect.soft(optimized.prg.equals(unoptimized.prg), "unoptimized PRG bytes").toBe(true);
        expectFullRejection(decision, reason);
        return;
      }
      expect.soft(selectedCandidateId.endsWith(":canonical"), selectedCandidateId).toBe(true);

      if ("optimizedBaseline" in variation) {
        // Canonical optimized lowering already differs from none for this address.
        expect
          .soft(prgHash(optimized.prg), "canonical optimized PRG SHA-256")
          .toBe(variation.optimizedBaseline);
      } else {
        const unoptimized = await buildArtifacts(project, "none");
        expect.soft(optimized.prg.equals(unoptimized.prg), "serialized PRG bytes").toBe(true);
      }

      expectFullRejection(decision, reason);
    });
  }, 120_000);
}
