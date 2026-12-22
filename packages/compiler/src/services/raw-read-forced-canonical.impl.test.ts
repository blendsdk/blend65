import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import * as costs from "../machine/optimization-cost.js";
import {
  buildSource,
  canonicalSelection,
  record,
  records,
  wholeProgramDecision,
} from "./boing-ball-output-test-support.js";

/**
 * The canonical reuse for an unconditional raw read keeps every assertion the
 * frozen raw-read fallback specification makes about it, exactly. The selection
 * rule is wrapped so that the canonical construction is the one published, even
 * where size now ranks the unoptimized build ahead of it.
 */

afterEach(() => vi.restoreAllMocks());

const target = "c64-pal-prg-kernal-6581";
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

/** The frozen variations, their expected refusal and, where it differs from none, the image. */
const variations = [
  {
    name: "an indexed page-fix read can touch the raw word",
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

/** The frozen eligibility check: the full construction is considered and refused for layout. */
function expectFullRejection(decision: Record<string, unknown>, expectedDetail: string): void {
  const fullCandidates = records(decision.candidates).filter(({ id }) => {
    if (typeof id !== "string" || id.length === 0)
      throw new TypeError("Missing whole-program candidate ID");
    return id.endsWith(fullSuffix);
  });
  expect(fullCandidates.length, "reported full candidates").toBeGreaterThan(0);
  const rejected = fullCandidates
    .map(({ feasibility }) => record(feasibility))
    .filter(({ kind }) => {
      if (kind !== "feasible" && kind !== "rejected")
        throw new TypeError("Invalid full candidate feasibility");
      return kind === "rejected";
    });
  expect(rejected.length, "rejected full candidates").toBeGreaterThan(0);
  const layoutDetails = rejected.flatMap(({ reasons }) =>
    records(reasons).flatMap(({ kind, detail }) => {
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

it.each(variations)(
  "should keep the canonical output and its refusal when $name",
  async (variation) => {
    const varied = varySource(variation.original, variation.replacement);
    const unoptimized = await buildSource(varied, target, "none");
    // Capture the real rule before the spy replaces the export it is read from.
    const select = costs.selectOptimizationCandidate;
    vi.spyOn(costs, "selectOptimizationCandidate").mockImplementation(canonicalSelection(select));
    const optimized = await buildSource(varied, target, "size");
    const decision = wholeProgramDecision(optimized.costs, "size");
    expect(String(decision.selectedCandidateId)).toMatch(/:canonical$/u);
    if ("optimizedBaseline" in variation)
      expect(
        createHash("sha256").update(optimized.prg).digest("hex"),
        "canonical optimized PRG SHA-256",
      ).toBe(variation.optimizedBaseline);
    else expect(optimized.prg.equals(unoptimized.prg), "serialized PRG bytes").toBe(true);
    expectFullRejection(decision, variation.reason);
  },
  120_000,
);
