import { ok } from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";

const INCUMBENT_PRG_BYTES = 1_211;

it("publishes a smaller PRG for the unchanged ledge room", async () => {
  const example = new URL("../../examples/ledge-room/", import.meta.url);
  const scratchRoot = process.env.CODEOPS_TMPDIR || tmpdir();
  const scratch = await mkdtemp(join(scratchRoot, "ledge-room-size-"));

  try {
    const project = join(scratch, "blend65.json");
    const sourceDir = join(scratch, "src");
    await mkdir(sourceDir);
    await copyFile(new URL("blend65.json", example), project);
    await copyFile(new URL("src/room.blend", example), join(sourceDir, "room.blend"));

    const result = await buildProject({ project, optimization: "size" });
    ok(result.kind === "success", `Expected build success, got ${result.kind}`);
    const { directory, primaryArtifact } = result.generation;
    const prg = await readFile(join(directory, primaryArtifact));

    expect(prg.readUInt16LE(0)).toBe(0x0801);
    // Measure the whole published file, including the load header and fill bytes.
    expect(prg.length).toBeLessThan(INCUMBENT_PRG_BYTES);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 120_000);
