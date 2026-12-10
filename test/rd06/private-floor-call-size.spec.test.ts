import { copyFile, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildProject } from "@blend65/compiler";
import { expect, test } from "vitest";

const EXAMPLE_DIRECTORY = fileURLToPath(new URL("../../examples/ledge-room/", import.meta.url));
const LOAD_HEADER_BYTES = 2;
const INCUMBENT_PRG_BYTES = 1247;
const RESOURCE_LIMITS = { hardwareStack: 6, zeroPage: 10, scratch: 0 };

/** Narrows a decoded JSON object before its named fields are read. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A resource byte count must be a nonnegative whole number. */
function isByteCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * The unchanged ledge-room example must build for size into a C64 PRG that loads at $0801
 * and beats the incumbent's complete file size without increasing the resource budgets.
 * The report counts the payload, including any fill, but excludes the two load-address bytes.
 */
test("builds a smaller complete ledge-room PRG without increasing resource use", async () => {
  const projectDirectory = await mkdtemp(
    join(process.env.CODEOPS_TMPDIR || tmpdir(), "ledge-room-size-"),
  );
  try {
    const project = join(projectDirectory, "blend65.json");
    await mkdir(join(projectDirectory, "src"));
    await copyFile(join(EXAMPLE_DIRECTORY, "blend65.json"), project);
    await copyFile(
      join(EXAMPLE_DIRECTORY, "src", "room.blend"),
      join(projectDirectory, "src", "room.blend"),
    );

    const result = await buildProject({ project, optimization: "size" });
    if (result.kind !== "success") {
      throw new Error(`Expected the ledge-room build to succeed; received ${result.kind}`);
    }

    const { directory, primaryArtifact } = result.generation;
    const prg = await readFile(resolve(directory, primaryArtifact));
    expect(prg.byteLength, "PRG must include a payload after its load header").toBeGreaterThan(
      LOAD_HEADER_BYTES,
    );
    expect(prg.readUInt16LE(0), "C64 PRG load address").toBe(0x0801);

    const costReports = (await readdir(directory)).filter((name) => name.endsWith(".costs.json"));
    const [costReport] = costReports;
    if (costReports.length !== 1 || costReport === undefined) {
      throw new Error(`Expected one .costs.json report; found ${costReports.length}`);
    }

    const report: unknown = JSON.parse(await readFile(join(directory, costReport), "utf8"));
    if (!isRecord(report) || !isRecord(report.totals)) {
      throw new Error("Expected the cost report to contain a totals object");
    }
    const { programBytes, resources } = report.totals;
    expect(programBytes, "reported payload size, including fill").toBe(
      prg.byteLength - LOAD_HEADER_BYTES,
    );
    if (!Array.isArray(resources)) {
      throw new Error("Expected the cost report to contain resource rows");
    }

    for (const [id, limit] of Object.entries(RESOURCE_LIMITS)) {
      const rows = resources.filter((row: unknown) => isRecord(row) && row.id === id);
      const row: unknown = rows[0];
      if (rows.length !== 1 || !isRecord(row) || !isByteCount(row.value)) {
        throw new Error(`Expected one resource row with a valid byte count for ${id}`);
      }
      expect(row.value, `${id} byte budget`).toBeLessThanOrEqual(limit);
    }

    expect(prg.byteLength, "complete PRG size, including load header and fill").toBeLessThan(
      INCUMBENT_PRG_BYTES,
    );
  } finally {
    await rm(projectDirectory, { recursive: true, force: true });
  }
}, 120_000);
