import { buildProject } from "@blend65/compiler";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/** Narrows parsed JSON objects without assuming that a build report is valid. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Size optimization must shrink the unchanged room program below 1,314 complete
// PRG bytes without increasing its resident memory or exceeding its other budgets.
it("should publish a smaller valid PRG within resource budgets when building the unchanged room example for size", async () => {
  const root = await mkdtemp(
    join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "blend65-call-first-size-"),
  );

  try {
    const example = fileURLToPath(new URL("../../examples/ledge-room/", import.meta.url));
    await mkdir(join(root, "src"));
    await copyFile(join(example, "blend65.json"), join(root, "blend65.json"));
    await copyFile(join(example, "src", "room.blend"), join(root, "src", "room.blend"));

    const build = await buildProject({
      project: join(root, "blend65.json"),
      optimization: "size",
    });
    if (build.kind !== "success") {
      throw new Error(`Room build failed: ${JSON.stringify(build.diagnostics, null, 2)}`);
    }

    expect(build.generation.primaryArtifact, "Primary artifact is a PRG").toMatch(/\.prg$/);
    const prg = await readFile(join(build.generation.directory, build.generation.primaryArtifact));
    expect([...prg.subarray(0, 2)], "PRG load address is $0801").toEqual([0x01, 0x08]);
    expect(prg.length, "PRG contains a nonempty payload").toBeGreaterThan(2);

    const costFiles = (await readdir(build.generation.directory)).filter((name) =>
      name.endsWith(".costs.json"),
    );
    expect(costFiles, "Generation contains exactly one cost report").toHaveLength(1);
    const costFile = costFiles[0];
    if (costFile === undefined) {
      throw new Error("Generation has no cost report");
    }
    const report: unknown = JSON.parse(
      await readFile(join(build.generation.directory, costFile), "utf8"),
    );
    if (!isRecord(report) || !isRecord(report.totals) || !Array.isArray(report.totals.resources)) {
      throw new Error("Cost report must contain totals and a resources array");
    }
    const totals = report.totals;
    const resources: readonly unknown[] = report.totals.resources;

    /** Selects a reported resource by identity, not by its position in the file. */
    function resourceValue(id: string): unknown {
      const entries = resources.filter(
        (entry): entry is Record<string, unknown> => isRecord(entry) && entry.id === id,
      );
      expect.soft(entries, `Exactly one ${id} resource is reported`).toHaveLength(1);
      return entries[0]?.value;
    }

    const zeroPage = resourceValue("zeroPage");
    const hardwareStack = resourceValue("hardwareStack");
    const scratch = resourceValue("scratch");
    const residentRam = resourceValue("residentRam");

    expect
      .soft(totals.programBytes, "Program bytes include all payload and alignment")
      .toBe(prg.length - 2);
    expect.soft(zeroPage, "Zero-page use is at most 10 bytes").toBeLessThanOrEqual(10);
    expect.soft(hardwareStack, "Hardware-stack use is at most 6 bytes").toBeLessThanOrEqual(6);
    expect.soft(scratch, "Scratch use is zero bytes").toBe(0);
    expect
      .soft(residentRam, "Resident RAM must not grow beyond 1,393 bytes")
      .toBeLessThanOrEqual(1393);

    console.info("Room size build costs:", {
      prgBytes: prg.length,
      programBytes: totals.programBytes,
      zeroPage,
      hardwareStack,
      scratch,
      residentRam,
    });
    expect(
      prg.length,
      "Complete PRG, including load header and alignment, must be below 1,314 bytes",
    ).toBeLessThan(1314);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
