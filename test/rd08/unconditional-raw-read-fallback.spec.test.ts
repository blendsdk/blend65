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
  const built = await buildProject({ project, optimization: mode, boundsCheck: false });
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

/** Fixed raw addresses the variations read or write; homes and data never use these. */
const rawAccess = /^\s+([a-z]{3})\S*\s+\$(3200|3201|d020|d021)\b/iu;
/** A transfer to the entry of a user routine; jumps between blocks are layout, not calls. */
const routineCall = /^\s*(?:jsr|jmp)\S*\s+b65_Game_([A-Za-z]+)_(?!block_)/u;

/**
 * Raw accesses and calls in the user routines, in emitted order. Equal lists
 * mean the raw word is read the same number of times, in the same order,
 * against the same calls, whatever happens to the code around it. Startup is
 * skipped because it saves and restores `$D020` itself.
 */
function rawAccessOrder(assembly: string): string[] {
  let user = false;
  return assembly.split("\n").flatMap((line) => {
    if (line.startsWith('; routine "')) user = line.startsWith('; routine "Game.');
    if (!user) return [];
    const raw = rawAccess.exec(line);
    if (raw !== null) return [`${raw[1]!.toLowerCase()} $${raw[2]!.toLowerCase()}`];
    const call = routineCall.exec(line);
    return call === null ? [] : [`call ${call[1]}`];
  });
}

// Unknown control, non-RAM effects and other occupants keep the safe construction.
for (const { name, original, replacement, reason } of variations) {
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
      // A canonical build that kept a value already in a register instead of loading
      // it again is named with a ":known-values" suffix; the access-order check
      // below still proves that no raw-word access moved or disappeared.
      expect
        .soft(/:canonical(?::known-values)?$/u.test(selectedCandidateId), selectedCandidateId)
        .toBe(true);

      // The canonical build may tidy its own temporaries, but it must access the raw
      // word exactly as the unoptimized build does: same accesses, same order, same
      // calls around them. Caching, moving or dropping a read changes this list.
      const unoptimized = await buildArtifacts(project, "none");
      const expected = rawAccessOrder(unoptimized.assembly);
      expect(
        expected.filter((step) => step.includes("$")).length,
        "raw accesses in the unoptimized build",
      ).toBeGreaterThan(1);
      expect
        .soft(rawAccessOrder(optimized.assembly), "raw accesses and calls, in order")
        .toEqual(expected);
      expect
        .soft(optimized.prg.length, "canonical PRG no larger than unoptimized")
        .toBeLessThanOrEqual(unoptimized.prg.length);

      expectFullRejection(decision, reason);
    });
  }, 120_000);
}
