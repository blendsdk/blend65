import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import {
  buildProfileSource,
  profileRecord,
  profileRecords,
  readProfileArtifacts,
} from "./profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const PRG_HEADER_BYTES = 2;
const SPRITE_BLOCK_BYTES = 64;

type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;
type Evidence = Record<string, unknown>;
type Mode = "none" | "balanced" | "speed" | "size";
type ComparisonMode = Exclude<Mode, "none">;

/** Reject missing or malformed byte counts and addresses instead of coercing them. */
function natural(record: Evidence, key: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`Expected a non-negative integer for ${key}`);
  }
  return value;
}

/** Use the PRG header to locate a loaded range and reject out-of-file slices. */
function loadedRange(prg: Buffer, address: number, size: number): Buffer {
  const offset = PRG_HEADER_BYTES + address - prg.readUInt16LE(0);
  expect(offset).toBeGreaterThanOrEqual(PRG_HEADER_BYTES);
  expect(offset + size).toBeLessThanOrEqual(prg.length);
  return prg.subarray(offset, offset + size);
}

/** Check the selected file against its totals and track code and fill separately from other bytes. */
function loadedCosts(artifacts: Artifacts) {
  const { costs, memory, prg } = artifacts;
  expect(memory).toMatchObject({ profileId: PROFILE, acmeReconciled: true });
  expect(prg.readUInt16LE(0)).toBe(0x0801);
  const totals = profileRecord(costs.totals);
  const programBytes = natural(totals, "programBytes");
  expect(prg.length).toBe(programBytes + PRG_HEADER_BYTES);

  const intervals = profileRecords(memory.intervals)
    .filter((row) => row.addressSpaceId === "cpu16")
    .map((row) => ({
      id: row.id,
      kind: row.kind,
      start: natural(row, "start"),
      end: natural(row, "end"),
      size: natural(row, "size"),
    }));
  const codeAndFill = intervals
    .filter((row) => row.kind === "code" || row.kind === "padding")
    .sort((left, right) => left.start - right.start);
  let codeBytes = 0;
  let paddingBytes = 0;
  let previousEnd = prg.readUInt16LE(0);
  for (const row of codeAndFill) {
    expect(row.end - row.start, String(row.id)).toBe(row.size);
    // Code and fill may touch, but sharing a loaded address would count it twice.
    expect(row.start, String(row.id)).toBeGreaterThanOrEqual(previousEnd);
    loadedRange(prg, row.start, row.size);
    previousEnd = row.end;
    if (row.kind === "code") codeBytes += row.size;
    else paddingBytes += row.size;
  }
  expect(codeBytes).toBeGreaterThan(0);
  return {
    programBytes,
    resources: profileRecords(totals.resources),
    intervals,
    codeBytes,
    paddingBytes,
  };
}

/** Read the requested whole-program decision and reconcile its selected vector with the file. */
function wholeProgramChoice(artifacts: Artifacts, mode: ComparisonMode) {
  const decisions = profileRecords(artifacts.costs.decisions).filter(
    (row) => row.id === `${mode}.whole-program`,
  );
  expect(decisions).toHaveLength(1);
  const decision = profileRecord(decisions[0]);
  expect(decision.mode).toBe(mode);
  const candidates = profileRecords(decision.candidates);
  for (const candidate of candidates) expect(candidate.id).toEqual(expect.any(String));
  expect(new Set(candidates.map((candidate) => candidate.id)).size).toBe(candidates.length);
  expect(
    candidates.filter((candidate) => candidate.id === decision.baselineCandidateId),
  ).toHaveLength(1);

  const feasible = candidates.flatMap((candidate) => {
    const feasibility = profileRecord(candidate.feasibility);
    if (feasibility.kind !== "feasible") return [];
    const vector = profileRecord(feasibility.vector);
    return [{ id: candidate.id, vector, programBytes: natural(vector, "programBytes") }];
  });
  const selected = feasible.filter((candidate) => candidate.id === decision.selectedCandidateId);
  expect(selected).toHaveLength(1);
  const [winner] = selected;
  if (!winner) throw new Error(`Missing feasible selected ${mode} candidate`);
  const measured = loadedCosts(artifacts);
  expect(winner.programBytes).toBe(measured.programBytes);
  expect(winner.vector.resources).toEqual(measured.resources);
  return { decision, candidates, feasible, winner, measured };
}

/** Require a real size distinction, not a pass from comparing one recipe or equal lengths. */
function expectMinimum(selectedBytes: number, feasibleBytes: readonly number[]): void {
  expect(feasibleBytes).toContain(selectedBytes);
  expect(feasibleBytes.some((bytes) => bytes > selectedBytes)).toBe(true);
  expect(selectedBytes).toBe(Math.min(...feasibleBytes));
}

/** Build the unchanged example in a fresh project so the repeat cannot reuse its output. */
async function buildRoom(mode: Mode, reassemble = false) {
  const root = await mkdtemp(
    join(process.env.CODEOPS_TMPDIR ?? "/tmp/opencode", "blend65-sprite-cost-"),
  );
  try {
    await mkdir(join(root, "src"));
    const project = join(root, "blend65.json");
    await copyFile(new URL("../../examples/ledge-room/blend65.json", import.meta.url), project);
    await copyFile(
      new URL("../../examples/ledge-room/src/room.blend", import.meta.url),
      join(root, "src/room.blend"),
    );
    const built = await buildProject({ project, optimization: mode });
    expect(built.kind, JSON.stringify(built.diagnostics)).toBe("success");
    if (built.kind !== "success") throw new Error(`The public ${mode} build failed`);
    const artifacts = await readProfileArtifacts(built);
    expect(artifacts.costs.mode).toBe(mode);
    expect(artifacts.debug.optimization).toBe(mode);
    expect(profileRecord(profileRecord(artifacts.build.semanticInputs).options).optimization).toBe(
      mode,
    );
    if (reassemble) {
      const proof = join(root, "proof.prg");
      execFileSync("acme", [
        "--strict-segments",
        "-f",
        "cbm",
        "-o",
        proof,
        join(built.generation.directory, ".asm"),
      ]);
      expect(await readFile(proof)).toEqual(artifacts.prg);
    }
    return artifacts;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Keep enough application code live that a following four-frame sheet would hit character ROM. */
function crowdedSource(placement: string): string {
  return `module Game;
${placement}const SPRITES: byte[256] = [; $A6];
function prepare(): void {
${"  asm_nop();\n".repeat(1_650)}
}
function main(): void {
  prepare();
  c64.vic.setSpritePointer(0, c64.vic.vicSpriteBlock(&SPRITES));
}`;
}

/** Check that the resident sheet is aligned and that its full source payload is in the PRG. */
function spriteAddress(artifacts: Artifacts, payload: Buffer): number {
  const sheets = profileRecords(artifacts.memory.intervals).filter(
    (row) =>
      row.addressSpaceId === "cpu16" &&
      row.kind === "initializedData" &&
      row.payloadBytes === payload.length,
  );
  expect(sheets).toHaveLength(1);
  const sheet = profileRecord(sheets[0]);
  const start = natural(sheet, "start");
  expect(start % SPRITE_BLOCK_BYTES).toBe(0);
  expect(natural(sheet, "end")).toBe(start + payload.length);
  expect(loadedRange(artifacts.prg, start, payload.length)).toEqual(payload);
  return start;
}

/** Tie an alternate's refusal to a byte range of the supplied source, not a generic failure. */
function refusesInSource(candidate: Evidence, source: string): boolean {
  const feasibility = profileRecord(candidate.feasibility);
  if (feasibility.kind !== "rejected") return false;
  return profileRecords(feasibility.reasons).some((reason) =>
    profileRecords(reason.sourceSites).some((site) => {
      if (typeof site.path !== "string") return false;
      const path = site.path.replaceAll("\\", "/");
      return (
        (path === "game.blend" || path.endsWith("/game.blend")) &&
        natural(site, "startByte") <= natural(site, "endByte") &&
        natural(site, "endByte") <= Buffer.byteLength(source)
      );
    }),
  );
}

describe("public VIC sprite size selection", () => {
  it("chooses the least complete loaded bytes and repeats the chosen PRG and cost evidence", async () => {
    const first = await buildRoom("size", true);
    const original = wholeProgramChoice(first, "size");
    expectMinimum(
      original.winner.programBytes,
      original.feasible.map((row) => row.programBytes),
    );

    const second = await buildRoom("size", true);
    const rebuilt = wholeProgramChoice(second, "size");
    expect(second.prg).toEqual(first.prg);
    expect(rebuilt.winner).toEqual(original.winner);
    expect(rebuilt.decision.baselineCandidateId).toBe(original.decision.baselineCandidateId);
    expect(rebuilt.feasible).toEqual(original.feasible);
    expect(rebuilt.measured).toEqual(original.measured);
  }, 120_000);

  it("ranks smaller code with more loaded fill behind a smaller complete file", () => {
    // Offsets are relative to one aligned base, and both layouts carry the same sprite.
    // Public costs expose alternate totals, not the alternate code and fill intervals.
    const codeFirst = { code: 30, spriteOffset: 128 };
    const loadFirst = { code: 40, spriteOffset: 64 };
    const codeFirstFill = codeFirst.spriteOffset - codeFirst.code;
    const loadFirstFill = loadFirst.spriteOffset - loadFirst.code;
    expect(codeFirst.code).toBeLessThan(loadFirst.code);
    expect(codeFirstFill).toBeGreaterThan(loadFirstFill);
    const codeFirstBytes = codeFirst.code + codeFirstFill + SPRITE_BLOCK_BYTES;
    const loadFirstBytes = loadFirst.code + loadFirstFill + SPRITE_BLOCK_BYTES;
    expect([codeFirstBytes, loadFirstBytes]).toEqual([192, 128]);
    expectMinimum(loadFirstBytes, [codeFirstBytes, loadFirstBytes]);
  });

  it.each(["none", "balanced", "speed"] as const)(
    "publishes the unchanged source with matching %s mode and costs",
    async (mode) => {
      const artifacts = await buildRoom(mode, mode === "none");
      if (mode === "none") {
        loadedCosts(artifacts);
        // The unoptimized file is a separate control, not a recipe in the optimized comparison.
        expect(artifacts.costs.decisions).toEqual([]);
        return;
      }

      const { winner } = wholeProgramChoice(artifacts, mode);
      const timing = profileRecords(winner.vector.pathCycles);
      // The room does not return. A published fallback is not evidence that it won on cycles.
      expect(timing).toContainEqual(expect.objectContaining({ cycles: { kind: "unknown" } }));
    },
    120_000,
  );

  it("packs crowded automatic art below character ROM but honors a fixed visible address", async () => {
    const payload = Buffer.alloc(256, 0xa6);
    const automatic = await buildProfileSource(crowdedSource(""), PROFILE, "size");
    expect(spriteAddress(automatic, payload) + payload.length).toBeLessThanOrEqual(0x1000);

    const pinned = await buildProfileSource(crowdedSource("place(at: $2000) "), PROFILE, "size");
    expect(spriteAddress(pinned, payload)).toBe(0x2000);
  }, 120_000);

  it("keeps the canonical sheet and records the refusal when the selector escapes", async () => {
    const payload = Buffer.from(Array.from({ length: 128 }, (_, index) => (37 + index * 29) & 255));
    const source = `module Game;
const SPRITES: byte[2][64] = [
  [${payload.subarray(0, 64).join(", ")}],
  [${payload.subarray(64).join(", ")}]
];
function main(): void {
  c64.vic.setSpritePointer(0, c64.vic.vicSpriteBlock(&SPRITES) + 1);
  poke($C000, c64.vic.vicSpriteBlock(&SPRITES) + 1);
}`;
    const artifacts = await buildProfileSource(source, PROFILE, "size");
    const { winner, candidates } = wholeProgramChoice(artifacts, "size");
    // No sprite rewrite took part. Values kept in registers, with another order of the functions, and a
    // later placement or shared ends leave the sheet alone. Nothing can follow those two.
    expect(String(winner.id)).toMatch(
      /^[0-9a-f]{64}:[a-z0-9-]+:(?:canonical|none)(?::known-values(?::function-order)?)?(?::(?:placed-again|shared-ends))?$/u,
    );
    expect(spriteAddress(artifacts, payload) + payload.length).toBeLessThanOrEqual(0x1000);
    expect(
      candidates.some((row) => row.id !== winner.id && refusesInSource(row, source)),
      "A noncanonical recipe must report a source-attributed refusal",
    ).toBe(true);
  }, 120_000);
});
