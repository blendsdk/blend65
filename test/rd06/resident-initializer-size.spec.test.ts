import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, test } from "vitest";

test("the unchanged ledge-room project builds a smaller loadable PRG in size mode", async () => {
  const example = new URL("../../examples/ledge-room/", import.meta.url);
  const scratch = await mkdtemp(
    join(process.env.CODEOPS_TMPDIR || tmpdir(), "blend65-resident-initializer-"),
  );

  try {
    const project = join(scratch, "blend65.json");
    const source = join(scratch, "src");
    await mkdir(source);
    await copyFile(new URL("blend65.json", example), project);
    await copyFile(new URL("src/room.blend", example), join(source, "room.blend"));

    const result = await buildProject({ project, optimization: "size" });
    if (result.kind !== "success") {
      throw new Error(`Expected the unchanged project to build; got ${result.kind}`);
    }

    const { directory, primaryArtifact } = result.generation;
    const prg = await readFile(resolve(directory, primaryArtifact));
    expect(prg.byteLength, "the PRG must have a load header and payload").toBeGreaterThan(2);
    expect(prg.readUInt16LE(0), "the C64 PRG load address").toBe(0x0801);

    // Measure the whole published file, including its load header and any fill bytes.
    expect(prg.byteLength, "the complete PRG must beat the 1,219-byte incumbent").toBeLessThan(
      1_219,
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 120_000);
