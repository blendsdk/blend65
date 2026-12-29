import { afterEach, expect, it, vi } from "vitest";
import { buildCost } from "../../test-support/build-cost-fixture.js";
import type { SizeCostVector } from "./evidence.js";
import * as knownValues from "./known-values-candidate.js";
import * as registerValues from "./register-values-candidate.js";
import { retryOf } from "./size-selection.js";
import * as selection from "./whole-program-selection.js";

/** Sharing wins on resources when both the ordinary and retried paths have unknown cycles. */
const SOURCE = `module Game;
struct Span { low: word; high: word; tag: byte; }
place(at: $C200) let log: word[64];
place(at: $C280) let count: byte = 0;
function note(value: word): void { log[count] = value; count += 1; }

function build(entry: word): void {
  let span: Span = { low: peekw(entry + 16) + 5, high: peekw(entry + 20), tag: peek(entry + 36) };
  note(span.tag);
  note(span.low + span.high);
  note(span.high);
}
function keep(entry: word, offset: byte): void {
  let at: word = peekw(entry);
  let got: byte = peek(at + offset);
  let wide: word = peekw(at + offset + 4);
  note(wide);
  note(got);
  note(wide - got);
}
function keepAcrossBuild(entry: word): void {
  let got: byte = peek(peekw(entry) + 5);
  let wide: word = peekw(peekw(entry + 2) + 1);
  build(entry + 4);
  note(got);
  note(wide);
}
function recordAcrossKeep(entry: word): void {
  let span: Span = { low: peekw(entry + 16) - 9, high: peekw(entry + 22), tag: peek(entry + 37) };
  keep(entry + 2, 2);
  note(span.low);
  note(span.tag);
  note(span.high);
}
function main(): void {
  build($C0C0);
  keep($C0C2, 1);
  build($C0C4);
  keep($C0C6, 3);
  keepAcrossBuild($C0C8);
  recordAcrossKeep($C0CA);
}
`;

afterEach(() => vi.restoreAllMocks());

it("should keep an admitted retry eligible when known-values adds a competing entrant", async () => {
  const frontiers: ReadonlyMap<string, SizeCostVector>[] = [];
  const original = selection.selectWholeProgram;
  vi.spyOn(selection, "selectWholeProgram").mockImplementation((input) => {
    frontiers.push(new Map([...input.feasible].map(([id, entry]) => [id, entry.cost])));
    return original(input);
  });

  // Values in registers are only added to the build that the search has chosen.
  vi.spyOn(registerValues, "registerValuesBuild").mockReturnValue(undefined);
  const disabled = vi.spyOn(knownValues, "knownValuesEntrant").mockReturnValue(undefined);
  const before = await buildCost(SOURCE, "speed");
  disabled.mockRestore();
  const after = await buildCost(SOURCE, "speed");

  expect(frontiers).toHaveLength(2);
  const baseline = frontiers[0]!;
  const enabled = frontiers[1]!;
  const admitted = [...baseline.keys()].filter((id) => retryOf({ id }) === "separate-reference");
  expect(admitted.length).toBeGreaterThan(0);
  expect(before.selected).toBe("closed:original:full:separate-reference");
  expect([...enabled.keys()].some((id) => id.includes(":known-values"))).toBe(true);
  expect([...enabled.keys()]).toEqual(expect.arrayContaining(admitted));
  expect(after.selected).toBe(before.selected);
  expect(after.bytes).toBe(1606);
  expect(after.ram).toBe(1818);
  expect(after.cycles).toBeUndefined();
  const winner = admitted.find((id) => id.endsWith(`:${after.selected}`))!;
  expect(enabled.get(winner)?.resources.find(({ id }) => id === "zeroPage")?.value).toBe(7);
}, 120_000);
