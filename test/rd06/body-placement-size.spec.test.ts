import { buildProject } from "@blend65/compiler";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/** Narrow parsed JSON before reading the cost report's required fields. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The unchanged Ledge Room example must produce a smaller complete program under
// size optimization without exceeding its zero-page, stack, scratch, or RAM limits.
it("should publish a smaller complete PRG within resource limits when building the unchanged Ledge Room example for size", async () => {
  const directory = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "ledge-room-size-"));

  try {
    const exampleDirectory = fileURLToPath(new URL("../../examples/ledge-room/", import.meta.url));
    await mkdir(join(directory, "src"));
    await copyFile(join(exampleDirectory, "blend65.json"), join(directory, "blend65.json"));
    await copyFile(
      join(exampleDirectory, "src", "room.blend"),
      join(directory, "src", "room.blend"),
    );

    const build = await buildProject({
      project: join(directory, "blend65.json"),
      optimization: "size",
    });
    if (build.kind !== "success") {
      throw new Error(`Ledge Room build failed: ${JSON.stringify(build.diagnostics, null, 2)}`);
    }

    expect(build.generation.primaryArtifact).toMatch(/\.prg$/);
    const prg = await readFile(join(build.generation.directory, build.generation.primaryArtifact));
    expect([...prg.subarray(0, 2)], "PRG load address must be $0801").toEqual([0x01, 0x08]);
    expect(prg.length, "PRG must contain a payload after its load header").toBeGreaterThan(2);
    expect.soft(prg.length, "Complete PRG including header and alignment fill").toBeLessThan(1_333);

    const costArtifacts = (await readdir(build.generation.directory)).filter((name) =>
      name.endsWith(".costs.json"),
    );
    const [costArtifact] = costArtifacts;
    if (costArtifacts.length !== 1 || costArtifact === undefined) {
      throw new Error("Expected exactly one published .costs.json report");
    }
    const report: unknown = JSON.parse(
      await readFile(join(build.generation.directory, costArtifact), "utf8"),
    );
    if (
      !isRecord(report) ||
      !isRecord(report.totals) ||
      typeof report.totals.programBytes !== "number" ||
      !Array.isArray(report.totals.resources)
    ) {
      throw new Error("Cost report must contain programBytes and resource totals");
    }

    const resources = new Map<string, number>();
    for (const resource of report.totals.resources) {
      if (
        !isRecord(resource) ||
        typeof resource.id !== "string" ||
        typeof resource.kind !== "string" ||
        typeof resource.value !== "number"
      ) {
        throw new Error("Each resource total must contain id, kind, and value");
      }
      resources.set(resource.id, resource.value);
    }

    console.info("Ledge Room size measurements", {
      prgBytes: prg.length,
      programBytes: report.totals.programBytes,
      zeroPage: resources.get("zeroPage"),
      hardwareStack: resources.get("hardwareStack"),
      scratch: resources.get("scratch"),
      residentRam: resources.get("residentRam"),
    });
    expect.soft(report.totals.programBytes, "Reported payload bytes").toBe(prg.length - 2);
    expect.soft(resources.get("zeroPage"), "Zero-page bytes").toBeLessThanOrEqual(10);
    expect.soft(resources.get("hardwareStack"), "Hardware stack bytes").toBeLessThanOrEqual(6);
    expect.soft(resources.get("scratch"), "Scratch bytes").toBe(0);
    expect.soft(resources.get("residentRam"), "Resident RAM bytes").toBeLessThan(1_412);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 120_000);
