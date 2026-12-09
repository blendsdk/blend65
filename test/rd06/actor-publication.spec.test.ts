import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";

const example = fileURLToPath(new URL("../../examples/ledge-room/", import.meta.url));

it("publishes the unchanged PAL/6581 Room in fewer than 1,461 complete PRG bytes in size mode", async () => {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "room-publication-"));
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
    // Measure the published file, not just code or a payload that excludes the load word.
    expect(image.length, "whole PRG including the two-byte load address").toBeLessThan(1461);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}, 60_000);
