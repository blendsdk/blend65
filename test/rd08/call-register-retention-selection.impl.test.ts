/**
 * Keeping a byte in an index register keeps the construction size selection
 * would choose without it.
 *
 * The final observers compare the canonical reference and a selected loop
 * construction instruction for instruction. A reload fold that one layout
 * takes and the other does not makes them refuse the construction, and the
 * build silently falls back to a larger canonical one. This pins the selected
 * construction and size for a word-counter program whose declared locals are
 * stored and reloaded with nothing between them, the shape that exposed it.
 */
import { describe, expect, it } from "vitest";
import { buildProfileSource } from "../rd05/profile-fixture.js";

const target = "c64-pal-prg-kernal-6581";

/** Eight ordinals and their ordered pairs, counted with word counters. */
const source = `module Game;
place(at: $3400) let answers: byte[80] = [; 0];
function main(): void {
  let sum: byte = 0;
  let count: byte = 0;
  for (let ordinal: word = 0; ordinal < 8; ordinal += 1) {
    answers[ordinal + 2] = byte(ordinal);
    sum += byte(ordinal);
    count += 1;
  }
  answers[0] = sum; answers[1] = count;
  let output: byte = 10;
  for (let column: word = 0; column < 8; column += 1) {
    for (let other: word = column + 1; other < 8; other += 1) {
      answers[output] = byte(column); output += 1;
      answers[output] = byte(other); output += 1;
    }
  }
  answers[66] = output;
}
`;

/** The selected candidate's construction, without its source and profile prefix. */
function selected(costs: unknown): string[] {
  const decisions = (costs as { decisions?: { selectedCandidateId: string }[] }).decisions ?? [];
  return decisions.map(({ selectedCandidateId }) =>
    selectedCandidateId.split(":").slice(2).join(":"),
  );
}

describe("register retention keeps the selected construction", () => {
  it("keeps the low-byte construction for adjacent declared-local reloads in size mode", async () => {
    const artifacts = await buildProfileSource(source, target, "size");
    // Later steps may add their own names behind the construction.
    expect(selected(artifacts.costs)).toEqual([
      expect.stringMatching(/^closed:low-byte:full:known-values(?::|$)/u),
    ]);
    expect(artifacts.prg.length).toBe(1050);
  }, 180_000);
});
