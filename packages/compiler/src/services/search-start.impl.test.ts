import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { publicBuild } from "../../test-support/model-comparison.js";

/**
 * Later steps are built on the smallest build so far. In this room two builds tie there: one fills
 * the screen with one pointer, the other with two. Two pointers take less code, but padding in front
 * of the sprites hides that, and only on top of them can the player guards be saved.
 */
it("should go on from the build with the least code when the smallest builds cost the same", async () => {
  const example = new URL("../../../../examples/ledge-room/src/room.blend", import.meta.url);
  const room = await readFile(example, "utf8");
  const source = room
    .replace("module Room;", "module Game;")
    .replace(
      /function floorAt\(column: byte, feetRow: byte\): byte \{[\s\S]*?\n\}/u,
      "function floorAt(column: byte, feetRow: byte): byte {\n  feet = 18;\n  return feetRow;\n}",
    );
  const { prg, selected } = await publicBuild(source, "size");
  expect(selected).toMatch(/:two-pointers:.*:saved-input-guards:/u);
  // Going on from the other build ends at 1,217 bytes.
  expect(prg.length).toBeLessThanOrEqual(1077);
});
