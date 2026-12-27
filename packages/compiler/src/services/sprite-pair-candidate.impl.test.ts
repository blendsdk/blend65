import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  paddedRoom,
  record,
  records,
  wholeProgramDecision,
} from "./boing-ball-output-test-support.js";
import { buildProject } from "./services.js";

/**
 * The two sprite steps can save together what neither saves alone: the sprite
 * sheet starts on a 64-byte block, so a few bytes of code only shorten the
 * program when they pull the sheet back by a whole block. This room is Ledge
 * Room with `PADDING` one-byte `asm_nop()` calls at the start of `main`, which
 * put the end of the code where each sprite step alone stays inside the same
 * block.
 *
 * Later steps build on the pair, among them the one that saves the input
 * guards. The compiler only tries that step when the build before it can also
 * place the sprite sheet earlier, which depends on where the code ends. This
 * room is one where it does.
 *
 * The 64 bytes show in the builds right after the pair, and the checks look at those. The published
 * program does not show them: without the pair, later steps reach the very same file.
 *
 * Re-tuning: a compiler change elsewhere can move the end of the code, and the
 * first three checks then fail with a re-tuning message. Change `PADDING` one
 * NOP at a time and build the room in size mode until the `:dead-restore`
 * candidate, its `:sprite-coordinates` candidate and its `:sprite-pointers`
 * candidate all have the same program bytes, and
 * `:dead-restore:sprite-coordinates:sprite-pointers` is exactly 64 bytes (one
 * block) smaller. Then set `PUBLISHED_PRG` to the size of the published PRG.
 */
const LEDGE_ROOM = fileURLToPath(new URL("../../../../examples/ledge-room/", import.meta.url));

/** One-byte NOPs that place the end of the code just past a 64-byte block boundary. */
const PADDING = 56;

/** Shown when the room no longer sits where only the pair crosses a block boundary. */
const RETUNE = "the padding no longer puts the code at a block boundary; re-tune PADDING";

/** Bytes of the published PRG, load address included, that the room reaches with the pair. */
const PUBLISHED_PRG = 926;

/** Find one feasible candidate by its identity suffix and return its program bytes. */
function programBytes(candidates: unknown, suffix: string): number {
  const found = records(candidates).filter(
    ({ id }) => typeof id === "string" && id.endsWith(suffix),
  );
  expect(found, suffix).toHaveLength(1);
  const feasibility = record(found[0]!.feasibility);
  expect(feasibility.kind, suffix).toBe("feasible");
  const bytes = record(feasibility.vector).programBytes;
  if (typeof bytes !== "number") throw new TypeError(`Missing program bytes for ${suffix}`);
  return bytes;
}

describe("sprite step pair", () => {
  it("should offer both sprite steps together when neither saves alone", async () => {
    const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "sprite-pair-"));
    try {
      await mkdir(join(root, "src"));
      await copyFile(join(LEDGE_ROOM, "blend65.json"), join(root, "blend65.json"));
      const room = await readFile(join(LEDGE_ROOM, "src/room.blend"), "utf8");
      await writeFile(join(root, "src/room.blend"), paddedRoom(room, PADDING));
      const built = await buildProject({
        project: join(root, "blend65.json"),
        optimization: "size",
      });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const { directory, primaryArtifact } = built.generation;
      const evidence = record(JSON.parse(await readFile(join(directory, ".costs.json"), "utf8")));
      const decision = wholeProgramDecision(evidence, "size");
      const candidates = decision.candidates;

      const alone = programBytes(candidates, ":dead-restore");
      expect(programBytes(candidates, ":dead-restore:sprite-coordinates"), RETUNE).toBe(alone);
      expect(programBytes(candidates, ":dead-restore:sprite-pointers"), RETUNE).toBe(alone);
      expect(
        programBytes(candidates, ":dead-restore:sprite-coordinates:sprite-pointers"),
        RETUNE,
      ).toBe(alone - 64);
      expect(decision.selectedCandidateId).toMatch(
        /:dead-restore:sprite-coordinates:sprite-pointers:(?:.*:)?saved-input-guards(?::|$)/u,
      );
      expect((await readFile(join(directory, primaryArtifact))).length).toBe(PUBLISHED_PRG);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);
});
