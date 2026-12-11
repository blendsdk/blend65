import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";

const INCUMBENT_PRG_BYTES = 1203;

/** Build the public example in isolation and count every published PRG byte, including fill. */
async function buildLedgeRoomPrgByteLength(
  variant: "unchanged" | "start-beyond-gate",
): Promise<number> {
  const example = new URL("../../examples/ledge-room/", import.meta.url);
  const tempRoot = process.env.CODEOPS_TMPDIR || tmpdir();
  const workspace = await mkdtemp(join(tempRoot, "blend65-ledge-room-"));

  try {
    const project = join(workspace, "blend65.json");
    const source = join(workspace, "src");
    const room = join(source, "room.blend");
    await mkdir(source);
    await copyFile(new URL("blend65.json", example), project);
    await copyFile(new URL("src/room.blend", example), room);

    if (variant === "start-beyond-gate") {
      const contents = await readFile(room, "utf8");
      const initializer = "let playerColumn: byte = START_COLUMN;";
      expect(contents.split(initializer)).toHaveLength(2);
      expect(contents).toContain("const GATE_COLUMN: byte = 29;");
      expect(contents).toContain(
        "return hasToken && playerColumn == GATE_COLUMN && feet == GROUND;",
      );
      await writeFile(room, contents.replace(initializer, "let playerColumn: byte = 30;"), "utf8");
    }

    const result = await buildProject({ project, optimization: "size" });
    if (result.kind !== "success") {
      throw new Error(`Expected a successful Ledge Room build, got ${result.kind}`);
    }

    const { directory, primaryArtifact } = result.generation;
    const prg = await readFile(join(directory, primaryArtifact));
    expect(prg.byteLength).toBeGreaterThan(2);
    expect(prg.readUInt16LE(0)).toBe(0x0801);
    return prg.byteLength;
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

it("publishes a smaller complete Ledge Room PRG in size mode", async () => {
  expect(await buildLedgeRoomPrgByteLength("unchanged")).toBeLessThan(INCUMBENT_PRG_BYTES);
}, 120_000);

it("publishes the incumbent-size Ledge Room PRG when the player starts beyond the win column", async () => {
  expect(await buildLedgeRoomPrgByteLength("start-beyond-gate")).toBe(INCUMBENT_PRG_BYTES);
}, 120_000);
