import { describe, expect, it, vi } from "vitest";
import { publicBuild } from "../../test-support/model-comparison.js";
import { decision as isValidDecision } from "../artifacts/costs-decision-validator.js";
import { compareOptimizationCosts } from "../machine/optimization-cost.js";
import type { SizeCostVector, SizeEvidenceCandidate } from "./evidence.js";
import { couldRankBehindUnprepared, selectWholeProgram } from "./whole-program-selection.js";

/** Whether the loops of the next builds may prepare addresses for their accesses. */
const prepares = vi.hoisted(() => ({ addresses: true }));

vi.mock("../semantic/loop-addresses.js", async (original) => {
  const actual = await original<typeof import("../semantic/loop-addresses.js")>();
  return {
    ...actual,
    walkLoopAddresses: (...input: Parameters<typeof actual.walkLoopAddresses>) =>
      prepares.addresses ? actual.walkLoopAddresses(...input) : input[1],
  };
});

/** Data that keeps the file as long as it is, whatever the code before it takes, and its reader. */
const DATA = "place(at: $2000) const table: byte[4] = [1, 2, 3, 4];";
const READ = "poke($C5F1, table[peek($C0F2) & 3]);";

/** Two loops, one with an unchanged start and one over words, called from two places. */
const LOOPS = (data = "", start = "") => `module Game;
place(at: $C100) let list: byte[600];
place(at: $C400) let rows: word[60];
${data}
function work(at: word, value: byte): void {
  for (let i: byte = 0; i < 40; i += 1) { list[at + i] = value; }
  for (let i: byte = 0; i < 40; i += 1) { rows[i] = at; }
}
function main(): void { ${start} work(peek($C0F0), 3); poke($C5F0, 1); work(peek($C0F1), 9); }`;

const PROGRAMS = {
  "a file as long as its code": LOOPS(),
  // The data keeps the file as long as it is, so zero page decides in `size`.
  "a file that ends with data at a fixed place": LOOPS(DATA, READ),
};

/** Three addresses at once, so the loop takes more zero page than the program as written. */
const THREE = `
  for (let i: byte = 0; i < 40; i += 1) {
    list[at + i] = value; list[(at & 63) + i] = i; list[(at >> 1) + i] = 7;
  }`;

/** The three addresses beside a variable that takes a part of zero page. */
const besideZeroPage = (taken: number) => `module Game;
place(at: $C100) let list: byte[600];
zeropage { mine: byte[${taken}]; }
function work(at: word, value: byte): void {${THREE}
}
function main(): void { mine[peek($C0F2) & 127] = 1; work(peek($C0F0), 3); poke($C5F0, 1); work(peek($C0F1), 9); }`;

/** Two addresses that each serve one access, so forming them beforehand takes more code. */
const COPY = `module Game;
place(at: $C100) let list: byte[600];
function main(): void {
  let at: word = peek($C020);
  for (let i: byte = 0; i < 8; i += 1) { list[at + i + 2] = list[at + i]; }
}`;

/**
 * The three addresses in a file that is as long as it is, whatever its code takes. The constant in
 * the first index and the code behind the endless loop leave something to simplify without them.
 */
const FIXED_LENGTH = `module Game;
place(at: $C100) let list: byte[600];
${DATA}
function work(at: word, value: byte): void {
  list[at + 5] = value;${THREE}
}
function main(): void { while (true) { ${READ} work(peek($C0F0), peek($C0F1)); } }`;

/** Build a program with and without prepared addresses. */
async function both(source: string, mode: "size" | "speed" | "balanced") {
  prepares.addresses = false;
  const without = await publicBuild(source, mode);
  prepares.addresses = true;
  return { without, now: await publicBuild(source, mode) };
}

describe("a build that may prepare addresses for its loops", () => {
  describe.each(Object.entries(PROGRAMS))("with %s", (_name, source) => {
    it.each(["size", "speed", "balanced"] as const)(
      "should never rank behind the best build without them in %s",
      async (mode) => {
        const { without, now } = await both(source, mode);
        const { kind } = compareOptimizationCosts(mode, without.cost!, now.cost!);
        expect(kind).not.toBe("less");
      },
    );
  });

  it("should not publish the program as written when only its zero page is less", async () => {
    const { without, now } = await both(FIXED_LENGTH, "size");
    expect(without.selected).not.toBe("none");
    expect(now.selected).not.toBe("none");
    expect(now.selected).not.toContain("loop-addresses");
  });

  it("should be the build without them when its addresses do not fit in zero page", async () => {
    // Zero page has 142 bytes for a program and the addresses take 6. At 141 nothing builds.
    for (const taken of [137, 140]) {
      const { without, now } = await both(besideZeroPage(taken), "size");
      expect(now.selected).toBe(without.selected);
      expect(now.prg).toEqual(without.prg);
    }
  });

  it("should be the same recipe without them when they only make it longer", async () => {
    const { without, now } = await both(besideZeroPage(134), "size");
    expect(now.selected).toBe(without.selected);
    expect(now.prg).toEqual(without.prg);
  });

  it("should be the recipe without them when they let plain lowering win", async () => {
    const { without, now } = await both(COPY, "size");
    expect(without.selected).toMatch(/:full(:|$)/u);
    expect(now.selected).toBe(without.selected);
    expect(now.prg).toEqual(without.prg);
  });

  it("should keep them when they make the program shorter", async () => {
    const { without, now } = await both(LOOPS(), "size");
    expect(now.cost!.programBytes).toBeLessThan(without.cost!.programBytes);
  });
});

describe("whether the chosen recipe is built once more without prepared addresses", () => {
  const known = { kind: "exact", value: 9 } as const;
  const unknown = { kind: "unknown" } as const;

  it.each([
    ["speed", "only a scaled counter", "a known time", true],
    ["speed", "only a scaled counter", "no known time", false],
    ["speed", "a pointer", "a known time", true],
    ["speed", "a pointer", "no known time", false],
    ["size", "a pointer", "no known time", true],
    ["size", "only a scaled counter", "a known time", false],
    ["balanced", "a pointer", "a known time", true],
    ["balanced", "a pointer", "no known time", false],
    ["balanced", "only a scaled counter", "a known time", false],
  ] as const)("should in %s with %s and %s be %s", (mode, loops, time, expected) => {
    const cycles = time === "a known time" ? known : unknown;
    const cost = {
      programBytes: 9,
      resources: [],
      // One path without a known time does not hide the other.
      pathCycles: [
        { pathId: "handler", cycles: unknown },
        { pathId: "main", cycles },
      ],
    };
    expect(couldRankBehindUnprepared(mode, loops === "a pointer", cost)).toBe(expected);
  });
});

describe("choosing between plain builds with and without prepared addresses", () => {
  const cost = (programBytes: number, ram: number, cycles: number): SizeCostVector => ({
    programBytes,
    resources: [
      { kind: "standard", id: "zeroPage", value: 2 },
      { kind: "standard", id: "residentRam", value: ram },
      { kind: "standard", id: "hardwareStack", value: 2 },
      { kind: "standard", id: "scratch", value: 0 },
    ],
    pathCycles: [{ pathId: "main", cycles: { kind: "exact", value: cycles } }],
  });

  /** Decide in `balanced`, where one better part does not make up for a worse one. */
  function choose(prepared: SizeCostVector): string {
    const rows = [
      ["p:none", cost(100, 100, 100)],
      ["p:simplified", cost(90, 90, 90)],
      ["p:simplified:loop-addresses", prepared],
    ] as const;
    const evidence: SizeEvidenceCandidate[] = rows.map(([id, vector]) => ({
      id,
      feasibility: { kind: "feasible", vector },
    }));
    const result = selectWholeProgram({
      mode: "balanced",
      feasible: new Map(rows.map(([id, vector]) => [id, { cost: vector, plain: true as const }])),
      optionalEntrants: new Set(["p:simplified"]),
      lastEntrants: new Set(["p:simplified:loop-addresses"]),
      evidence,
      directId: "p:none",
      directFeasible: true,
      referenceRejected: false,
      sizeBaselineId: "p:none",
      sizeWinnerId: "p:none",
      proveRoutes: () => undefined,
      startupRefusal: { kind: "semantics", detail: "not used", sourceSites: [] },
      scope: "main",
      sourceSites: [],
    });
    if (result.kind !== "decided") throw new Error("Expected a decision");
    expect(isValidDecision(JSON.parse(JSON.stringify(result.decision)))).toBe(true);
    expect(result.decision.candidates).toHaveLength(rows.length);
    return result.decision.selectedCandidateId;
  }

  it("should take the build with them when it is better", () => {
    expect(choose(cost(80, 80, 80))).toBe("p:simplified:loop-addresses");
  });

  it("should keep the build without them when neither is better", () => {
    expect(choose(cost(80, 95, 80))).toBe("p:simplified");
  });

  it("should keep the build without them when the other is worse than the program as written", () => {
    expect(choose(cost(110, 110, 110))).toBe("p:simplified");
  });
});
