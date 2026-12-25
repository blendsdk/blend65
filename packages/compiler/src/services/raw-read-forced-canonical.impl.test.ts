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
    canonicalImage: "088323c44c91807b6b65f35f12ae23df0e5e5ef8b1446c775d10b0276a7113db",
  },
  {
    name: "an initialized object owns the raw word",
    original: "place(at: $3202) let result: byte;",
    replacement: "place(at: $3200) let input: word = 42;\nplace(at: $3202) let result: byte;",
    reason: "Fixed raw read has no exact returning machine cycle",
    canonicalImage: "74a72a4221d15131aaa01bdcf8458e1a423fde8c94154f67cd0f6aedd0cd20a0",
  },
  {
    name: "the raw word is read from a platform address",
    original: "peekw($3200)",
    replacement: "peekw($D020)",
    reason: unprovedObservation,
    canonicalImage: "4166b2db68f4dcb58ed0a825348388a28b2e8b18de7c78127c8538ec7614b6f5",
  },
  {
    name: "the raw word address is computed at run time",
    original: "peekw($3200)",
    replacement: "peekw($3200 + word(peek($3300)))",
    reason: unprovedObservation,
    canonicalImage: "1e7d9c9ec30afb0bdb6babbf0748e3427371305a5d80ffa154dbe04d199521ff",
  },
  {
    name: "the loop also writes to the raw word",
    original: "    observed();",
    replacement: "    poke($3200, 0);\n    observed();",
    reason: unprovedObservation,
    canonicalImage: "907cae2a6bffab8a50a2be4719f560a16a46fb625d8a6018f705fc054eb8ab02",
  },
  {
    name: "the row call is conditional",
    original: "    result = row(rows, column);",
    replacement: "    if (column > 7) { result = row(rows, column); }",
    reason: unprovedObservation,
    canonicalImage: "786448215677beeebe16e9d647af555ee54f40ae7acf527dc968183f0e1b6703",
  },
  {
    name: "the observation call does not return",
    original: "export function observed(): void {}",
    replacement: "export function observed(): void { while (true) {} }",
    reason: unprovedObservation,
    canonicalImage: "990373cd6ae4ee195cebeda02bc2a13f853c29713c1d07b9a2b2cf43448356ac",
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
