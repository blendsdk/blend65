import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { readProfileArtifacts } from "../rd05/profile-fixture.js";
import { libraryEntry, withLibraryVice } from "../rd05/source-library-fixture.js";

it("uses the pre-call capture when the selected support helper changes the source byte", async () => {
  const example = new URL("../../examples/ledge-room/", import.meta.url);
  const room = await readFile(new URL("src/room.blend", example), "utf8");
  // Return the copied old feet row after writing a distinct row to the global.
  // Only the pre-call snapshot can make the support comparison true.
  const control = room.replace(
    /function floorAt\(column: byte, feetRow: byte\): byte \{[\s\S]*?\n\}/u,
    `function floorAt(column: byte, feetRow: byte): byte {
  feet = 18;
  return feetRow;
}`,
  );
  expect(control).not.toBe(room);
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "saved-guard-snapshot-"));
  try {
    await mkdir(join(root, "src"));
    const project = join(root, "blend65.json");
    await copyFile(new URL("blend65.json", example), project);
    await writeFile(join(root, "src", "room.blend"), control);
    const built = await buildProject({ project, optimization: "size" });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const artifacts = await readProfileArtifacts(built);
    expect(artifacts.costs.decisions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "size.whole-program",
          selectedCandidateId: expect.stringMatching(/:held-raw-rows:saved-input-guards(?::|$)/u),
        }),
      ]),
    );
    const sample = libraryEntry(artifacts, "src/room.blend::Room.playFrame");
    await withLibraryVice(
      built,
      artifacts,
      "c64-pal-prg-kernal-6581",
      async (monitor, stopAt) => {
        await monitor.setJoystick2(0x1f);
        await stopAt(sample);
        expect(await monitor.readIo(0xd001, 0xd001)).toEqual(Uint8Array.of(29 + 20 * 8));
        await monitor.setJoystick2(0x0f);
        await stopAt(sample);
        // The helper wrote 18; the fresh fire press immediately steps to 17.
        expect(await monitor.readIo(0xd001, 0xd001)).toEqual(Uint8Array.of(29 + 17 * 8));
      },
      [false, true],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
