import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";

const example = fileURLToPath(new URL("../../examples/ledge-room/", import.meta.url));

// The unchanged example must shrink its complete PRG and resident RAM without trading other resources.
it("should shrink Ledge Room in size mode without trading other resources", async () => {
  const root = await mkdtemp(
    join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "ledge-room-sheet-placement-size-"),
  );
  try {
    const project = join(root, "blend65.json");
    await mkdir(join(root, "src"));
    await copyFile(join(example, "blend65.json"), project);
    await copyFile(join(example, "src/room.blend"), join(root, "src/room.blend"));

    const build = await buildProject({ project, optimization: "size" });
    if (build.kind !== "success") throw new Error(JSON.stringify(build.diagnostics));

    const { directory, primaryArtifact } = build.generation;
    expect(primaryArtifact).toMatch(/\.prg$/u);
    const image = await readFile(join(directory, primaryArtifact));
    expect(image.length, "nonempty PRG payload").toBeGreaterThan(2);
    expect(image.readUInt16LE(0), "resident BASIC load address").toBe(0x0801);

    const costs = JSON.parse(await readFile(join(directory, ".costs.json"), "utf8")) as {
      totals: {
        programBytes: number;
        resources: { id: string; kind: string; value: number }[];
      };
    };
    const resources = new Map(costs.totals.resources.map(({ id, value }) => [id, value]));

    expect
      .soft(image.length, "complete PRG including the load header and alignment fill")
      .toBeLessThan(1345);
    expect
      .soft(costs.totals.programBytes, "program bytes exclude only the two-byte load header")
      .toBe(image.length - 2);
    expect.soft(resources.get("zeroPage"), "zero-page byte budget").toBeLessThanOrEqual(10);
    expect
      .soft(resources.get("hardwareStack"), "hardware-stack byte budget")
      .toBeLessThanOrEqual(6);
    expect.soft(resources.get("scratch"), "no scratch storage").toBe(0);
    expect.soft(resources.get("residentRam"), "resident RAM must also shrink").toBeLessThan(1424);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}, 120_000);
