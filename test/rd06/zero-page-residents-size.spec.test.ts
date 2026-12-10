import { buildProject } from "@blend65/compiler";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/** The report fields needed to check artifact accounting and resource budgets. */
interface CostReport {
  totals: {
    programBytes: number;
    resources: { id: string; value: number }[];
  };
}

/** Validate external JSON before using its accounting and resource fields. */
function isCostReport(value: unknown): value is CostReport {
  if (typeof value !== "object" || value === null || !("totals" in value)) {
    return false;
  }

  const { totals } = value;
  if (
    typeof totals !== "object" ||
    totals === null ||
    !("programBytes" in totals) ||
    typeof totals.programBytes !== "number" ||
    !("resources" in totals) ||
    !Array.isArray(totals.resources)
  ) {
    return false;
  }

  return totals.resources.every(
    (resource: unknown) =>
      typeof resource === "object" &&
      resource !== null &&
      "id" in resource &&
      typeof resource.id === "string" &&
      "value" in resource &&
      typeof resource.value === "number",
  );
}

it("publishes the unchanged Ledge Room example in size mode as a valid C64 PRG below 1,280 complete bytes within its resource budgets", async () => {
  const example = fileURLToPath(new URL("../../examples/ledge-room/", import.meta.url));
  const root = await mkdtemp(
    join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "ledge-room-zero-page-residents-size-"),
  );

  try {
    // Copy the original bytes so the size witness cannot depend on a simplified example.
    await mkdir(join(root, "src"), { recursive: true });
    await copyFile(join(example, "blend65.json"), join(root, "blend65.json"));
    await copyFile(join(example, "src", "room.blend"), join(root, "src", "room.blend"));

    const result = await buildProject({
      project: join(root, "blend65.json"),
      optimization: "size",
    });
    if (result.kind !== "success") {
      throw new Error(JSON.stringify(result.diagnostics));
    }

    const { directory, primaryArtifact } = result.generation;
    expect(primaryArtifact.endsWith(".prg"), "the primary artifact must be a PRG").toBe(true);
    const prg = await readFile(join(directory, primaryArtifact));
    expect([...prg.subarray(0, 2)], "the PRG must load at $0801").toEqual([0x01, 0x08]);
    expect(prg.length, "the PRG must contain payload after its load header").toBeGreaterThan(2);

    const costFiles = (await readdir(directory)).filter((name) => name.endsWith(".costs.json"));
    expect(costFiles, "the generation must contain exactly one cost report").toHaveLength(1);
    const costFile = costFiles[0];
    if (costFile === undefined) {
      throw new Error("The generation has no cost report.");
    }

    const report: unknown = JSON.parse(await readFile(join(directory, costFile), "utf8"));
    if (!isCostReport(report)) {
      throw new Error("The cost report must contain numeric program bytes and named resources.");
    }

    expect
      .soft(
        report.totals.programBytes,
        "reported program bytes must include all payload and alignment fill, excluding only the load header",
      )
      .toBe(prg.length - 2);

    const budgets = [
      { id: "zeroPage", bytes: 10, exact: false },
      { id: "hardwareStack", bytes: 6, exact: false },
      { id: "scratch", bytes: 0, exact: true },
      { id: "residentRam", bytes: 1371, exact: false },
    ];

    for (const { id, bytes, exact } of budgets) {
      const entries = report.totals.resources.filter((resource) => resource.id === id);
      expect.soft(entries, `the report must contain exactly one ${id} resource`).toHaveLength(1);
      const resource = entries[0];
      if (entries.length !== 1 || resource === undefined) {
        continue;
      }

      if (exact) {
        expect.soft(resource.value, `${id} must use exactly ${bytes} bytes`).toBe(bytes);
      } else {
        expect
          .soft(resource.value, `${id} must stay within its ${bytes}-byte budget`)
          .toBeLessThanOrEqual(bytes);
      }
    }

    // The complete file is the delivery cost, including its load header and alignment fill.
    expect(prg.length, "complete PRG bytes, including load header and fill").toBeLessThan(1280);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
