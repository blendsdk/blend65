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
    canonicalImage: "60f058d4a5ef2d12a9ac47f274da0904764357227656319c7886e3b670794ef2",
  },
  {
    name: "an initialized object owns the raw word",
    original: "place(at: $3202) let result: byte;",
    replacement: "place(at: $3200) let input: word = 42;\nplace(at: $3202) let result: byte;",
    reason: "Fixed raw read has no exact returning machine cycle",
    canonicalImage: "a4e69ee97151c3bd1fb65070c6f74a2cd9d8c7e2428df4bbe185df6bc5053ed0",
  },
  {
    name: "the raw word is read from a platform address",
    original: "peekw($3200)",
    replacement: "peekw($D020)",
    reason: unprovedObservation,
    canonicalImage: "bcc0e936fba0da4b83b059208f23c12aaa23f269d661779d41d368a32ce8e71b",
  },
  {
    name: "the raw word address is computed at run time",
    original: "peekw($3200)",
    replacement: "peekw($3200 + word(peek($3300)))",
    reason: unprovedObservation,
    canonicalImage: "e236230ed30397eb5bf267b1c3ba38eca395c7c0a3a0c2f289d909d5a0f31913",
  },
  {
    name: "the loop also writes to the raw word",
    original: "    observed();",
    replacement: "    poke($3200, 0);\n    observed();",
    reason: unprovedObservation,
    canonicalImage: "661020c0ed2e704f4847e813fc343c33f3461ff6c35bdfb67c0474ea936ae097",
  },
  {
    name: "the row call is conditional",
    original: "    result = row(rows, column);",
    replacement: "    if (column > 7) { result = row(rows, column); }",
    reason: unprovedObservation,
    canonicalImage: "2cabffb4207d1a53ac4f970df1367173c1ef88e29afae31cab0eff829cb94790",
  },
  {
    name: "the observation call does not return",
    original: "export function observed(): void {}",
    replacement: "export function observed(): void { while (true) {} }",
    reason: unprovedObservation,
    canonicalImage: "b8ce82e5530c3052cb770e803cb914ab635a0779da5730e5ccbf3b4d2c119446",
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
