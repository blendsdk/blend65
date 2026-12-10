import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, test } from "vitest";

test("publishes the unchanged ledge room as a smaller C64 PRG in size mode", async () => {
  const example = new URL("../../examples/ledge-room/", import.meta.url);
  const scratch = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "ledge-room-size-"));

  try {
    const sourceDirectory = join(scratch, "src");
    const project = join(scratch, "blend65.json");
    await mkdir(sourceDirectory);
    await copyFile(new URL("blend65.json", example), project);
    await copyFile(new URL("src/room.blend", example), join(sourceDirectory, "room.blend"));

    const result = await buildProject({ project, optimization: "size" });
    expect(result.kind).toBe("success");
    if (result.kind !== "success") {
      return;
    }

    const { directory, primaryArtifact } = result.generation;
    const prg = await readFile(join(directory, primaryArtifact));
    expect(prg.byteLength).toBeGreaterThanOrEqual(2);
    expect(prg.readUInt16LE(0)).toBe(0x0801);

    // The published file must beat the previous complete PRG, including its header and fill.
    expect(prg.byteLength).toBeLessThan(1215);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 120_000);
