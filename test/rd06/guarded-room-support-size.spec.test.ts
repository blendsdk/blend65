import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";

it("builds a smaller C64 PRG from the unchanged ledge room", async () => {
  const example = new URL("../../examples/ledge-room/", import.meta.url);
  const scratch = await mkdtemp(
    join(process.env.CODEOPS_TMPDIR || tmpdir(), "blend65-ledge-room-"),
  );

  try {
    const project = join(scratch, "blend65.json");
    const source = join(scratch, "src");
    await mkdir(source);
    await copyFile(new URL("blend65.json", example), project);
    await copyFile(new URL("src/room.blend", example), join(source, "room.blend"));

    const result = await buildProject({ project, optimization: "size" });
    if (result.kind !== "success") {
      throw new Error(`Ledge room size build failed: ${result.kind}`);
    }
    const generation = result.generation;
    if (!generation?.primaryArtifact) {
      throw new Error("Ledge room size build reported no primary artifact");
    }
    const prg = await readFile(resolve(generation.directory, generation.primaryArtifact));

    expect(prg.length).toBeGreaterThan(2);
    expect(prg.readUInt16LE(0)).toBe(0x0801);
    // The size build must beat the previous complete PRG.
    // Count all bytes, including the load header and fill.
    expect(prg.length).toBeLessThan(1_231);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 120_000);
