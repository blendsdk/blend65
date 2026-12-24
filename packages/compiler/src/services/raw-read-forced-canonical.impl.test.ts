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
    canonicalImage: "40ad3371df620b4c5f0c6b60d6fa7d2291e8d2de3d769ee05f5cf1c6c6932b18",
  },
  {
    name: "an initialized object owns the raw word",
    original: "place(at: $3202) let result: byte;",
    replacement: "place(at: $3200) let input: word = 42;\nplace(at: $3202) let result: byte;",
    reason: "Fixed raw read has no exact returning machine cycle",
    canonicalImage: "a476e8733acd330d8c8eca4db95b07fd5a57c3f89afe24ffd319a674f2710c31",
  },
  {
    name: "the raw word is read from a platform address",
    original: "peekw($3200)",
    replacement: "peekw($D020)",
    reason: unprovedObservation,
    canonicalImage: "ef3d0d6fb0b0624f30dc4ff7fedddb762baf6404c4fdb6912c8a0dd63372724b",
  },
  {
    name: "the raw word address is computed at run time",
    original: "peekw($3200)",
    replacement: "peekw($3200 + word(peek($3300)))",
    reason: unprovedObservation,
    canonicalImage: "13c14868c5b5bf144c5c3f510e88364ab6889fac34b9c131db1745285fd1b7d2",
  },
  {
    name: "the loop also writes to the raw word",
    original: "    observed();",
    replacement: "    poke($3200, 0);\n    observed();",
    reason: unprovedObservation,
    canonicalImage: "3dc36ee16aeef40e33e084a9b7dc9a18c943787c4f285e5a4cfcfa49278d8ac9",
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
    canonicalImage: "0523ae6e47205c78d496b3b17d454a235832e6a4f181531b746febef832d2e01",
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
