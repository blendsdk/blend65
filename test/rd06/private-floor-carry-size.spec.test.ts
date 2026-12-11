import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";

it("builds a smaller complete Ledge Room PRG in size mode", async () => {
  const example = new URL("../../examples/ledge-room/", import.meta.url);
  const tempRoot = process.env.CODEOPS_TMPDIR || tmpdir();
  const workspace = await mkdtemp(join(tempRoot, "blend65-ledge-room-"));

  try {
    const project = join(workspace, "blend65.json");
    const source = join(workspace, "src");
    await mkdir(source);
    await copyFile(new URL("blend65.json", example), project);
    await copyFile(new URL("src/room.blend", example), join(source, "room.blend"));

    const result = await buildProject({ project, optimization: "size" });
    if (result.kind !== "success") {
      throw new Error(`Expected a successful Ledge Room build, got ${result.kind}`);
    }

    const { directory, primaryArtifact } = result.generation;
    const prg = await readFile(join(directory, primaryArtifact));
    expect(prg.byteLength).toBeGreaterThan(2);
    expect(prg.readUInt16LE(0)).toBe(0x0801);
    // The limit counts every file byte, including the load address and fill.
    expect(prg.byteLength).toBeLessThan(1209);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}, 120_000);
