import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import * as costs from "../machine/optimization-cost.js";
import * as registerValues from "./register-values-candidate.js";
import {
  buildSource,
  canonicalSelection,
  record,
  records,
  wholeProgramDecision,
} from "./boing-ball-output-test-support.js";

/**
 * Pins the exact canonical image for every raw read the full construction
 * refuses. The selection rule is wrapped so that the canonical construction is
 * the one published, even where size ranks the unoptimized build ahead of it.
 * The raw-read fallback specification checks the order of the raw reads.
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

/**
 * The source variations, their expected refusal and the canonical image. Canonical
 * cleanup reads parked values where they live, so no image equals the unoptimized one.
 */
const variations = [
  {
    name: "an indexed page-fix read can touch the raw word",
    original: "place(at: $30FC) let rows: byte[8];",
    replacement: "place(at: $32FC) let rows: byte[8];",
    reason: "A competing machine access overlaps the fixed raw read",
    canonicalImage: "430b758ca48b988ff1cd137bdfe1cd4e5e7f5c3fb39027bda5095da886d999fd",
  },
  {
    name: "an initialized object owns the raw word",
    original: "place(at: $3202) let result: byte;",
    replacement: "place(at: $3200) let input: word = 42;\nplace(at: $3202) let result: byte;",
    reason: "Fixed raw read has no exact returning machine cycle",
    canonicalImage: "be51b3d54ff573c764877f212af59d279fde843d6706a7dd5e013f5ea4d5a7d4",
  },
  {
    name: "the raw word is read from a platform address",
    original: "peekw($3200)",
    replacement: "peekw($D020)",
    reason: unprovedObservation,
    canonicalImage: "33858811c172bffe24e8442dcdeaf0d2b13d3eeb9b8f7a277773009f8974c13e",
  },
  {
    name: "the raw word address is computed at run time",
    original: "peekw($3200)",
    replacement: "peekw($3200 + word(peek($3300)))",
    reason: unprovedObservation,
    canonicalImage: "5987509e99257ecccbfdbecd76e106f341ae0a6816ad41b9121fb18803f1788f",
  },
  {
    name: "the loop also writes to the raw word",
    original: "    observed();",
    replacement: "    poke($3200, 0);\n    observed();",
    reason: unprovedObservation,
    canonicalImage: "90e5235a15dcdcf6b6d6b0e5afde3119310c1ddcb4fb4a31e54e4d7577b20922",
  },
  {
    name: "the row call is conditional",
    original: "    result = row(rows, column);",
    replacement: "    if (column > 7) { result = row(rows, column); }",
    reason: unprovedObservation,
    canonicalImage: "49972054d4f28c52177aef94846786eb4c76a75f2f5c3adcf556643f3f84c087",
  },
  {
    name: "the observation call does not return",
    original: "export function observed(): void {}",
    replacement: "export function observed(): void { while (true) {} }",
    reason: unprovedObservation,
    canonicalImage: "330e1d48b1061c8009f9e971ce43a17c63b12c3d6193c115ad46c2bb4a1d279b",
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
    // Capture the real rule before the spy replaces the export it is read from.
    const select = costs.selectOptimizationCandidate;
    vi.spyOn(costs, "selectOptimizationCandidate").mockImplementation(canonicalSelection(select));
    // The image is pinned as the search leaves it, before any of its values stay in registers.
    vi.spyOn(registerValues, "registerValuesBuild").mockReturnValue(undefined);
    const optimized = await buildSource(varied, target, "size");
    const decision = wholeProgramDecision(optimized.costs, "size");
    expect(String(decision.selectedCandidateId)).toMatch(/:canonical$/u);
    expect(createHash("sha256").update(optimized.prg).digest("hex"), "canonical PRG SHA-256").toBe(
      variation.canonicalImage,
    );
    expectFullRejection(decision, variation.reason);
  },
  120_000,
);
