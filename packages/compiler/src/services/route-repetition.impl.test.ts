import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import {
  addCycleDifferences,
  repeatCycleDifference,
  worstCycleDifference,
} from "./entry-cycle-differences.js";
import type { CycleDifference, EntryCycleDifferences } from "./entry-cycle-differences.js";
import { deriveProgramPathCycles, deriveRoutePathDifferences } from "./entry-path-cycles.js";
import { proveRouteAdmission } from "./route-admission.js";

/** Source-linked arithmetic term with no assumptions about an instruction sequence. */
function term(delta: number): CycleDifference {
  return {
    maximum: delta,
    leaves: [
      {
        kind: "exact",
        delta,
        sourceSites: [{ path: "src/game.blend", startByte: 0, endByte: 1 }],
      },
    ],
  };
}

/** Real source loops, storage closure, calls and final placement. */
function fixture(body: string, declarations = "") {
  return effectFixture(
    `module Game;
${declarations}
function main(): void { asm_sei(); ${body} }`,
    "none",
    false,
    "original",
  ).candidate.shared.layout.program;
}

/** Isolate the walker's summation: charge a proved local difference at every NOP. */
function nopPrices(delta: number): EntryCycleDifferences {
  return {
    instructions: (block) =>
      term(block.instructions.filter((i) => i.opcode === "nop").length * delta),
    edge: () => term(0),
    returned: () => term(0),
    control: () => term(0),
  };
}

describe("summed route differences through repetitions", () => {
  it("should maximize savings at the zero-trip endpoint and costs at the last endpoint", () => {
    expect(repeatCycleDifference(term(-3), 0, 8)?.maximum).toBe(0);
    expect(repeatCycleDifference(term(3), 0, 8)?.maximum).toBe(24);
    expect(addCycleDifferences(term(10), repeatCycleDifference(term(-3), 0, 8))?.maximum).toBe(10);
  });

  it("should join whole summed alternatives rather than independent leaf maxima", () => {
    const first = addCycleDifferences(term(4), term(-9));
    const second = addCycleDifferences(term(-8), term(2));
    expect(worstCycleDifference(first, second)?.maximum).toBe(-5);
    expect(worstCycleDifference(first, second)?.leaves.map((leaf) => leaf.delta)).toEqual([4, -9]);
  });

  it.each([
    ["zero trips", 0, "", 0],
    ["normal completion", 3, "", -6],
    ["an early break", 3, "if (peek($C100) != 0) { break; }", -2],
    ["an early return", 3, "if (peek($C100) != 0) { return; }", -2],
  ] as const)("should retain %s in the placed-loop formula", (_name, count, exit, expected) => {
    const program = fixture(`for (let i: byte = 0; i < ${count}; i += 1) {
      asm_nop(); ${exit} poke($C200, i);
    }`);
    const record = deriveRoutePathDifferences(program, nopPrices(-2));
    expect(record?.paths[0]?.maxDelta).toBe(expected);
    expect(record?.paths[0]?.leaves.reduce((sum, leaf) => sum + leaf.delta, 0)).toBe(expected);
    // The callback isolates repetition arithmetic. Paired input values do not
    // waive the complete proof's other boundary and correspondence guards.
    if (exit === "") expect(proveRouteAdmission(program, program)?.paths[0]?.maxDelta).toBe(0);
    else expect(proveRouteAdmission(program, program)).toBeUndefined();
  });

  it("should compose nested counted loops without expanding their body evidence", () => {
    const program = fixture(`for (let row: byte = 0; row < 2; row += 1) {
      for (let column: byte = 0; column < 3; column += 1) { asm_nop(); }
    }`);
    const record = deriveRoutePathDifferences(program, nopPrices(-2));
    expect(record?.paths[0]?.maxDelta).toBe(-12);
    expect(record?.paths[0]?.leaves.filter((leaf) => leaf.delta < 0)).toHaveLength(1);
  });

  it("should retain every call occurrence when one callee summary is reused", () => {
    const program = fixture("work(); work();", "function work(): void { asm_nop(); }");
    const record = deriveRoutePathDifferences(program, nopPrices(-2));
    expect(record?.paths[0]?.maxDelta).toBe(-4);
    const calls = program.functions
      .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
      .filter((instruction) => instruction.opcode === "jsr" && instruction.source !== null);
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(
        record?.paths[0]?.leaves.some(
          (leaf) =>
            leaf.delta < 0 &&
            leaf.sourceSites.some(
              (site) => site.startByte === call.source!.start && site.endByte === call.source!.end,
            ),
        ),
      ).toBe(true);
    }
  });

  it("should refuse a missing local price rather than turn it into zero", () => {
    const program = fixture("asm_nop();");
    expect(
      deriveRoutePathDifferences(program, {
        ...nopPrices(-2),
        instructions: (block) =>
          block.instructions.some((i) => i.opcode === "nop") ? null : term(0),
      }),
    ).toBeUndefined();
  });

  it("should cover both named paths when an actual terminal call enters a steady loop", () => {
    const program = fixture(
      "if (peek($C110) != 0) { asm_nop(); } run();",
      `function run(): void {
      while (true) { poke($C200, peek($C100)); }
    }`,
    );
    expect(deriveProgramPathCycles(program).some((path) => path.cycles.kind === "range")).toBe(
      true,
    );
    const record = deriveRoutePathDifferences(program, nopPrices(0));
    expect(record?.paths).toHaveLength(2);
    expect(record?.paths.every((path) => path.maxDelta === 0)).toBe(true);
  });

  it("should bound explanation growth before allocating another oversized route", () => {
    const large: CycleDifference = {
      maximum: 0,
      leaves: Array.from({ length: 200_000 }, () => term(0).leaves[0]!),
    };
    expect(addCycleDifferences(large, term(0))?.maximum).toBeNaN();
  });
});
