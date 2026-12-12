import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { buildProfileSource, profileRecord, profileRecords } from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const PATH = "program.entry-to-return";
const SOURCE = [
  "module Game;",
  "",
  "let rows: byte[8] = [;0];",
  "function work(): void {",
  "  for (let i: word = 0; i < 8; i += 1) { rows[i] = 7; }",
  "}",
  "function main(): void { work(); }",
].join("\n");

// Keep the load address and BASIC line in the image but start charging at the PHP at $080D.
const OPTIMIZED = [
  "01080b080a009e32303631000000",
  "0878d8a6008e8008a5018d810829f8090685018a09078500ad02dd8d820829fc8d02dd",
  "a9008d78088d79088d7a088d7b088d7c088d7d088d7e088d7f08bae8bd00014828d8",
  "a200a9079d7808e8e00890f8",
  "78ad82088d02ddad81088501ad80088500bae8bd00019a482860",
].join("");
const ORIGINAL = [
  "01080b080a009e32303631000000",
  "0878d8a6008ecf08a5038dd208a5018dd00829f8090685018a09078500ad02dd8dd10829fc8d02dd",
  "a9008dc7088dc8088dc9088dca088dcb088dcc088dcd088dce08bae8bd00014828d8",
  "205d084ca808a9008dd508a9008dd608add508c908add608e900900160",
  "add5081869c78502a90869008503a000a9079102",
  "add5081869018dd308add60869008dd408add3088dd508add4088dd6084c6708",
  "78add2088503add1088d02ddadd0088501adcf088500bae8bd00019a482860",
].join("");

// The two LDA $0100,X reads cannot cross a page. Charge no interrupt or video stalls.
const SAVE = 3 + 2 + 2 + 3 + 4 + (3 + 4 + 2 + 2 + 3) + (2 + 2 + 3) + (4 + 4 + 2 + 4);
const INITIALIZE = 2 + 8 * 4 + (2 + 2 + 4 + 3 + 4 + 2);
const RESTORE = 2 + (4 + 4) + 2 * (4 + 3) + (2 + 2 + 4 + 2 + 3 + 4 + 6);
// LDX/LDA; STA abs,X, INX, CPX; BCC from $085C to $0856 seven times, then fall through.
const REGISTER_CLOCKS = SAVE + INITIALIZE + 4 + 8 * (5 + 2 + 2) + 7 * 3 + 2 + RESTORE;

// The word counter compares both bytes before each store and once more before RTS.
const COMPARE = 4 + 2 + 4 + 2;
const ADDRESS_AND_STORE = 4 + 2 + 2 + 3 + 2 + 2 + 3 + 2 + 2 + 6;
const ADVANCE = 4 + 2 + 2 + 4 + (4 + 2 + 4) + 4 * 4;
const WORK = 2 * (2 + 4) + 8 * (COMPARE + 3 + ADDRESS_AND_STORE + ADVANCE + 3) + COMPARE + 2 + 6;
// This image saves and restores one more borrowed byte and reaches work via JSR, then JMPs to restore.
const WORD_CLOCKS = SAVE + (3 + 4) + INITIALIZE + 6 + WORK + 3 + (4 + 3) + RESTORE;

/** Only the original word induction may lack a bound. Any reported bound must cover the image. */
function checkClocks(cycles: Record<string, unknown>, original: boolean) {
  const clocks = original ? WORD_CLOCKS : REGISTER_CLOCKS;
  expect(clocks).toBe(original ? 874 : 246);
  if (original && cycles.kind === "unknown") return;
  if (cycles.kind === "exact") {
    expect(cycles.value).toBe(clocks);
    return;
  }
  expect(cycles.kind).toBe("range");
  expect(cycles.minimum).toBeGreaterThanOrEqual(0);
  expect(cycles.minimum).toBeLessThanOrEqual(clocks);
  expect(cycles.maximum).toBeGreaterThanOrEqual(clocks);
  expect(Number.isFinite(cycles.maximum)).toBe(true);
  if (!original) {
    expect(cycles.minimum).toBe(clocks);
    expect(cycles.maximum).toBeLessThanOrEqual(clocks + 2);
  }
}

/** Compare all four standard resources by identity, not publication order. */
function checkVector(
  vector: Record<string, unknown>,
  cycles: Record<string, unknown>,
  original: boolean,
) {
  expect(vector.programBytes).toBe(original ? 198 : 119);
  expect(vector.pathCycles).toEqual([{ pathId: PATH, cycles }]);
  const resources = profileRecords(vector.resources);
  expect(resources).toHaveLength(4);
  expect(resources).toEqual(
    expect.arrayContaining([
      { kind: "standard", id: "residentRam", value: original ? 216 : 130 },
      { kind: "standard", id: "zeroPage", value: original ? 2 : 0 },
      { kind: "standard", id: "hardwareStack", value: 3 },
      { kind: "standard", id: "scratch", value: 0 },
    ]),
  );
}

it.each(["none", "size", "balanced", "speed"] as const)(
  "publishes the cost of the linked counted program in %s",
  async (mode) => {
    const original = mode === "none" || mode === "balanced";
    const { prg, costs } = await buildProfileSource(SOURCE, PROFILE, mode);
    expect(prg.length).toBe(original ? 200 : 121);
    expect(prg.toString("hex")).toBe(original ? ORIGINAL : OPTIMIZED);
    expect(createHash("sha256").update(prg).digest("hex")).toBe(
      original
        ? "8ea30defbde5eb37b348ac60fc973115a7337f828e87bed5474eedff0c7728e8"
        : "b999e23164591e3f09d9a5f63225ac8fc77755bc6e8e45ffaefabb588e31d1c3",
    );

    const entries = profileRecords(costs.entries).filter((entry) => entry.id === `cycles:${PATH}`);
    expect(entries).toHaveLength(1);
    const entry = profileRecord(entries[0]);
    expect(entry).toMatchObject({ kind: "cycles", pathId: PATH });
    const cycles = profileRecord(entry.cycles);
    if (mode === "balanced") expect(cycles.kind).toBe("unknown");
    checkClocks(cycles, original);
    checkVector(profileRecord(costs.totals), cycles, original);

    const decisions = profileRecords(costs.decisions);
    if (mode === "none") {
      expect(decisions).toEqual([]);
      return;
    }
    const whole = decisions.filter(
      (decision) => typeof decision.id === "string" && decision.id.endsWith(".whole-program"),
    );
    expect(whole).toHaveLength(1);
    const decision = profileRecord(whole[0]);
    expect(decision.id).toBe(`${mode}.whole-program`);
    expect(decision.mode).toBe(mode);
    expect(decision.selectedCandidateId).toEqual(expect.any(String));
    const selected = profileRecords(decision.candidates).filter(
      (candidate) => candidate.id === decision.selectedCandidateId,
    );
    expect(selected).toHaveLength(1);
    const feasibility = profileRecord(profileRecord(selected[0]).feasibility);
    expect(feasibility.kind).toBe("feasible");
    checkVector(profileRecord(feasibility.vector), cycles, original);
    if (mode === "balanced") {
      expect(decision.baselineCandidateId).toBe(decision.selectedCandidateId);
      expect(decision.tieBreak).toEqual({ kind: "none" });
      expect(decision.incomparableComponents).toContain(`T:${PATH}`);

      // Unknown timing cannot win or tie, even when a smaller competitor has a bound.
      const competitor = profileRecords(decision.candidates).find((candidate) => {
        const feasible = profileRecord(candidate.feasibility);
        return feasible.kind === "feasible" && profileRecord(feasible.vector).programBytes === 119;
      });
      expect(competitor, "the feasible optimized competitor remains published").toBeDefined();
      const competitorVector = profileRecord(profileRecord(competitor?.feasibility).vector);
      const competitorPaths = profileRecords(competitorVector.pathCycles);
      expect(competitorPaths).toHaveLength(1);
      const competitorCycles = profileRecord(competitorPaths[0]?.cycles);
      expect(competitorCycles).toEqual({ kind: "range", minimum: 246, maximum: 248 });
      checkClocks(competitorCycles, false);
      checkVector(competitorVector, competitorCycles, false);
    }
  },
  30_000,
);
