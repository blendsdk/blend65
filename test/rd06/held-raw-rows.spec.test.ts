import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { readProfileArtifacts } from "../rd05/profile-fixture.js";

const example = fileURLToPath(new URL("../../examples/ledge-room/", import.meta.url));

it("builds the unchanged PAL/6581 Ledge Room below 1,589 bytes in size mode", async () => {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "held-raw-rows-"));
  try {
    const project = join(root, "blend65.json");
    await mkdir(join(root, "src"));
    await copyFile(join(example, "blend65.json"), project);
    await copyFile(join(example, "src/room.blend"), join(root, "src/room.blend"));

    const built = await buildProject({ project, optimization: "size" });
    if (built.kind !== "success") {
      throw new Error(`Ledge Room size build failed: ${JSON.stringify(built.diagnostics)}`);
    }

    const { prg } = await readProfileArtifacts(built);
    // Measure the delivered file, including its load header, startup, data and alignment padding.
    expect(prg.length, "complete Ledge Room PRG byte count").toBeLessThan(1_589);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
