import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { profileRecord, profileRecords } from "./profile-fixture.js";

/** Reject missing or malformed numeric evidence rather than coercing it to a passing value. */
function evidenceNumber(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`Expected a non-negative integer for ${key}`);
  }
  return value;
}

/** Require one resident interval so duplicate or absent startup evidence cannot pass. */
function interval(records: Record<string, unknown>[], id: string): Record<string, unknown> {
  const matches = records.filter((row) => row.id === id);
  expect(matches, `resident interval ${id}`).toHaveLength(1);
  const result = profileRecord(matches[0]);
  expect(evidenceNumber(result, "end") - evidenceNumber(result, "start")).toBe(
    evidenceNumber(result, "size"),
  );
  return result;
}

/** Convert CPU addresses using the PRG load header, not a file offset mistaken for a PC. */
function loadedBytes(prg: Buffer, address: number, length: number): Buffer {
  expect(prg.length).toBeGreaterThanOrEqual(2);
  const loadAddress = prg.readUInt16LE(0);
  const offset = 2 + address - loadAddress;
  expect(offset).toBeGreaterThanOrEqual(2);
  expect(offset + length).toBeLessThanOrEqual(prg.length);
  return prg.subarray(offset, offset + length);
}

/** Each source frame has thirteen blank rows, eight pixel rows and one padding byte. */
function expectedSpriteBytes(): Buffer {
  const pixelRows = [
    [0x18, 0x3c, 0x18, 0x7e, 0x5a, 0x3c, 0x24, 0x42],
    [0x18, 0x3c, 0x18, 0x7e, 0x5a, 0x3c, 0x18, 0x24],
    [0x3c, 0x7e, 0xdb, 0xff, 0x7e, 0x3c, 0x66, 0x42],
    [0x3c, 0x7e, 0xdb, 0xff, 0x7e, 0x3c, 0x24, 0x66],
  ];
  return Buffer.concat(
    pixelRows.map((rows) =>
      Buffer.from([...Array<number>(39).fill(0), ...rows.flatMap((pixel) => [pixel, 0, 0]), 0]),
    ),
  );
}

describe("public Ledge Room sprite placement", () => {
  it("selects a smaller complete optimized PRG with earlier aligned art while preserving the full executed startup and omitting unreachable restore", async () => {
    const root = await mkdtemp(
      join(process.env.CODEOPS_TMPDIR ?? "/tmp/opencode", "blend65-sprite-prefix-"),
    );
    try {
      await mkdir(join(root, "src"));
      await copyFile(
        new URL("../../examples/ledge-room/blend65.json", import.meta.url),
        join(root, "blend65.json"),
      );
      await copyFile(
        new URL("../../examples/ledge-room/src/room.blend", import.meta.url),
        join(root, "src/room.blend"),
      );
      const built = await buildProject({
        project: join(root, "blend65.json"),
        optimization: "size",
      });
      expect(built.kind, JSON.stringify(built.diagnostics)).toBe("success");
      if (built.kind !== "success") throw new Error("The public size build failed");
      const directory = built.generation.directory;
      const prg = await readFile(join(directory, built.generation.primaryArtifact));
      const costs = profileRecord(
        JSON.parse(await readFile(join(directory, ".costs.json"), "utf8")),
      );
      const memory = profileRecord(
        JSON.parse(await readFile(join(directory, ".memory.json"), "utf8")),
      );
      const intervals = profileRecords(memory.intervals).filter(
        (row) => row.addressSpaceId === "cpu16",
      );

      expect(prg.readUInt16LE(0)).toBe(0x0801);
      const entry = interval(intervals, "code.startup.entry");
      expect(entry).toMatchObject({ start: 0x080d, end: 0x09a3, size: 406 });
      expect(intervals.filter((row) => row.id === "code.startup.restore")).toHaveLength(0);
      const snapshot = interval(intervals, "platform.startup-state");
      expect(snapshot.size).toBe(58);

      // These fixed instruction addresses retain the original DDRA capture and write. A shortened
      // prefix must not pass merely because it still contains the same opcodes.
      expect(loadedBytes(prg, 0x0959, 3)).toEqual(Buffer.from([0xad, 0x02, 0xdd]));
      expect(loadedBytes(prg, 0x0961, 3)).toEqual(Buffer.from([0x8d, 0x02, 0xdd]));

      const totals = profileRecord(costs.totals);
      const zeroPage = profileRecords(totals.resources).filter((row) => row.id === "zeroPage");
      expect(zeroPage).toHaveLength(1);
      expect(profileRecord(zeroPage[0])).toMatchObject({
        id: "zeroPage",
        kind: "standard",
        value: 10,
      });
      expect(evidenceNumber(totals, "programBytes")).toBe(prg.length - 2);

      const sheets = intervals.filter((row) => row.kind === "initializedData" && row.size === 256);
      expect(sheets).toHaveLength(1);
      const sheet = profileRecord(sheets[0]);
      const sheetStart = evidenceNumber(sheet, "start");
      expect(evidenceNumber(sheet, "end")).toBe(sheetStart + 256);
      expect(sheetStart % 64).toBe(0);
      expect(sheetStart).toBeGreaterThanOrEqual(0x080d);
      expect(sheetStart).toBeLessThan(0x0f00);
      expect(loadedBytes(prg, sheetStart, 256)).toEqual(expectedSpriteBytes());

      const decisions = profileRecords(costs.decisions).filter(
        (row) => row.id === "size.whole-program" && row.mode === "size",
      );
      expect(decisions).toHaveLength(1);
      const decision = profileRecord(decisions[0]);
      expect(decision.baselineCandidateId).toEqual(expect.any(String));
      const candidates = profileRecords(decision.candidates);
      const incumbents = candidates.filter((row) => row.id === decision.baselineCandidateId);
      const selected = candidates.filter((row) => row.id === decision.selectedCandidateId);
      expect(incumbents).toHaveLength(1);
      expect(selected).toHaveLength(1);
      const incumbent = profileRecord(incumbents[0]);
      const winner = profileRecord(selected[0]);
      expect(winner.id).not.toBe(incumbent.id);
      const incumbentFeasibility = profileRecord(incumbent.feasibility);
      const winnerFeasibility = profileRecord(winner.feasibility);
      expect(incumbentFeasibility.kind).toBe("feasible");
      expect(winnerFeasibility.kind).toBe("feasible");
      const incumbentVector = profileRecord(incumbentFeasibility.vector);
      const winnerVector = profileRecord(winnerFeasibility.vector);

      // The incumbent is an optimized full-restore recipe, not the smaller
      // direct-lowering sibling. Compare all loaded bytes, including fill.
      expect(evidenceNumber(incumbentVector, "programBytes")).toBe(2373);
      expect(evidenceNumber(winnerVector, "programBytes")).toBe(prg.length - 2);
      expect(prg.length).toBeLessThan(2375);
      const feasibleSizes = candidates
        .map((candidate) => profileRecord(candidate.feasibility))
        .filter((feasibility) => feasibility.kind === "feasible")
        .map((feasibility) => evidenceNumber(profileRecord(feasibility.vector), "programBytes"));
      expect(prg.length - 2).toBe(Math.min(...feasibleSizes));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
