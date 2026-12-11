import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";

const DRAWING_PRG_BYTE_CEILING = 1189;
const INCUMBENT_PRG_BYTES = 1196;

/** Build a disposable copy so the control changes only the ledge store and never the example. */
async function buildLedgeRoomPrgLength(variant: "unchanged" | "ledge-at-0700"): Promise<number> {
  const example = new URL("../../examples/ledge-room/", import.meta.url);
  const tempRoot = process.env.CODEOPS_TMPDIR || tmpdir();
  const workspace = await mkdtemp(join(tempRoot, `blend65-ledge-room-${variant}-`));

  try {
    const project = join(workspace, "blend65.json");
    const source = join(workspace, "src");
    const room = join(source, "room.blend");
    await mkdir(source);
    await copyFile(new URL("blend65.json", example), project);
    await copyFile(new URL("src/room.blend", example), room);

    if (variant === "ledge-at-0700") {
      const contents = await readFile(room, "utf8");
      const ledgeStore = "poke(SCREEN + LEDGE * SCREEN_WIDTH + column, SOLID_TILE);";
      expect(contents.split(ledgeStore)).toHaveLength(2);
      await writeFile(
        room,
        contents.replace(ledgeStore, "poke($0700 + column, SOLID_TILE);"),
        "utf8",
      );
    }

    const result = await buildProject({ project, optimization: "size" });
    if (result.kind !== "success") {
      throw new Error(`Expected a successful Ledge Room build, got ${result.category} failure`);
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

it("publishes the unchanged Ledge Room size-mode PRG in at most 1189 bytes", async () => {
  const prgBytes = await buildLedgeRoomPrgLength("unchanged");
  expect(prgBytes).toBeLessThanOrEqual(DRAWING_PRG_BYTE_CEILING);
}, 120_000);

it("keeps the 1196-byte size-mode PRG when the ledge store uses $0700 as its base", async () => {
  expect(await buildLedgeRoomPrgLength("ledge-at-0700")).toBe(INCUMBENT_PRG_BYTES);
}, 120_000);
