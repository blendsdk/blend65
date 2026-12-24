import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { record, records, wholeProgramDecision } from "./boing-ball-output-test-support.js";
import { buildProject } from "./services.js";

/**
 * The two sprite steps can save together what neither saves alone: the sprite
 * sheet starts on a 64-byte block, so a few bytes of code only shorten the
 * program when they pull the sheet back by a whole block. This room is Ledge
 * Room with two changes that place it where that happens and where no later
 * step makes up for it:
 *
 * - `publishActors` also sets a sprite colour, so direct actor publication,
 *   which rewrites the whole routine, does not apply;
 * - `PADDING` one-byte `asm_nop()` calls at the start of `main` put the end
 *   of the code where each sprite step alone stays inside the same block.
 *
 * Without the pair the published program is 128 bytes larger.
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
const PADDING = 54;

/** Shown when the room no longer sits where only the pair crosses a block boundary. */
const RETUNE = "the padding no longer puts the code at a block boundary; re-tune PADDING";

/** Bytes of the published PRG, load address included, that the room reaches with the pair. */
const PUBLISHED_PRG = 1537;

/** Rewrite Ledge Room into the padded room without direct actor publication. */
function paddedRoom(room: string): string {
  const pointer = "  c64.vic.setSpritePointer(1, block + 2 + animationFrame);\n}";
  const main = "function main(): void {\n";
  if (!room.includes(pointer) || !room.includes(main)) throw new Error("Ledge Room changed");
  return room
    .replace(pointer, pointer.replace("\n}", "\n  c64.vic.setSpriteColor(0, 3);\n}"))
    .replace(main, main + "  asm_nop();\n".repeat(PADDING));
}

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
      await writeFile(join(root, "src/room.blend"), paddedRoom(room));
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
        /:dead-restore:sprite-coordinates:sprite-pointers:/u,
      );
      expect((await readFile(join(directory, primaryArtifact))).length).toBe(PUBLISHED_PRG);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);
});
