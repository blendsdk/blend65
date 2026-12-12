import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { labels } from "../rd05/boing-ball-fixture.js";
import { readProfileArtifacts } from "../rd05/profile-fixture.js";
import { withLibraryVice } from "../rd05/source-library-fixture.js";

const TOKEN_CELL = 0x0400 + 16 * 40 + 13;
const SID_CONTROL = 0xd404;

// A landing removes the token before starting the note. The next update releases it once.
it("preserves Room turns, landing guards and ordered device effects at size", async () => {
  const example = new URL("../../examples/ledge-room/", import.meta.url);
  const root = await mkdtemp(resolve(process.env.CODEOPS_TMPDIR ?? tmpdir(), "room-vice-"));
  try {
    const project = join(root, "blend65.json");
    await mkdir(join(root, "src"));
    await copyFile(new URL("blend65.json", example), project);
    await copyFile(new URL("src/room.blend", example), join(root, "src", "room.blend"));
    const built = await buildProject({ project, optimization: "size" });
    if (built.kind !== "success") {
      throw new Error(`Room size build did not succeed: ${built.kind}`);
    }
    const artifacts = await readProfileArtifacts(built);
    const symbols = labels(artifacts.labels);

    /** Never seed memory or stop execution at an ambiguous source symbol. */
    function address(name: string): number {
      const pattern = new RegExp(`^b65_Room_${name}_[0-9a-f]+$`, "u");
      const [match, other] = [...symbols].filter(([label]) => pattern.test(label));
      if (!match || other) throw new Error(`Expected one Room label for ${name}`);
      return match[1];
    }

    const play = address("playFrame");
    const publish = address("publishActors");
    await withLibraryVice(
      built,
      artifacts,
      "c64-pal-prg-kernal-6581",
      async (monitor, stopAt) => {
        // Let startup draw the token and publish the initial actors before tracing updates.
        await stopAt(play);
        await monitor.setJoystick2(0x1f);
        expect(await monitor.readMemory(TOKEN_CELL, TOKEN_CELL)).toEqual(Uint8Array.of(42));
        const token = await monitor.setAccessTracepoint(TOKEN_CELL, "store");
        const voice = await monitor.setAccessTracepoint(SID_CONTROL, "store");
        expect(token).not.toBe(voice);
        monitor.takeCheckpointHits();

        const falling = {
          playerColumn: 13,
          feet: 16,
          jumpSteps: 0,
          previousFire: 0,
          enemyColumn: 21,
          enemyMovingRight: 1,
          hasToken: 0,
          notePlaying: 0,
          animationFrame: 0,
        };
        const onLedge = { ...falling, feet: 17, enemyColumn: 22, animationFrame: 1 };

        /** Change only gameplay state at frame entry, never the screen or sound registers. */
        async function seed(state: typeof falling) {
          for (const [name, value] of Object.entries(state)) {
            await monitor.writeMemory(address(name), Uint8Array.of(value));
          }
        }

        /** Keep device order and duplicates, excluding the temporary execution stops. */
        function stores() {
          return monitor.takeCheckpointHits().filter((id) => id === token || id === voice);
        }

        /** Check exact state bytes before rendering, then catch any late duplicate effects. */
        async function frame(reason: string, expected: typeof falling, writes: number[]) {
          await stopAt(publish);
          // SID control is write-only. Its trace proves store order, not the data byte.
          expect(stores(), reason).toEqual(writes);
          for (const [name, value] of Object.entries(expected)) {
            const at = address(name);
            expect(await monitor.readMemory(at, at), `${reason}: ${name}`).toEqual(
              Uint8Array.of(value),
            );
          }
          expect(await monitor.readMemory(TOKEN_CELL, TOKEN_CELL), reason).toEqual(
            Uint8Array.of(expected.hasToken === 1 ? 32 : 42),
          );
          await stopAt(play);
          expect(stores(), `${reason}: after publication`).toEqual([]);
        }

        try {
          await seed({ ...falling, feet: 20, enemyColumn: 22 });
          await frame(
            "grounded below the token; turn at the right edge",
            { ...onLedge, feet: 20, enemyColumn: 23, enemyMovingRight: 0 },
            [],
          );

          await seed({ ...falling, playerColumn: 12, enemyColumn: 19, enemyMovingRight: 0 });
          await frame(
            "land one column short; turn at the left edge",
            { ...onLedge, playerColumn: 12, enemyColumn: 18 },
            [],
          );

          await seed({ ...falling, feet: 17 });
          await frame("already standing on the ledge; keep moving right at 22", onLedge, []);

          await seed({
            ...falling,
            feet: 18,
            jumpSteps: 2,
            enemyColumn: 20,
            enemyMovingRight: 0,
          });
          await frame(
            "rise through the ledge from below; keep moving left at 19",
            { ...onLedge, jumpSteps: 1, enemyColumn: 19, enemyMovingRight: 0 },
            [],
          );

          // Run the descent, landing, release and quiet frame without intervening writes.
          await seed({ ...falling, feet: 15 });
          await frame("still above the ledge", { ...onLedge, feet: 16 }, []);
          const collected = {
            ...onLedge,
            enemyColumn: 23,
            enemyMovingRight: 0,
            hasToken: 1,
            notePlaying: 1,
            animationFrame: 0,
          };
          await frame("clear the cell before sounding the note", collected, [token, voice]);
          const released = { ...collected, enemyColumn: 22, notePlaying: 0, animationFrame: 1 };
          await frame("release the note on the next update", released, [voice]);
          await frame(
            "do not release twice",
            { ...released, enemyColumn: 21, animationFrame: 0 },
            [],
          );

          await seed({ ...falling, hasToken: 1 });
          await frame("land again after collection", { ...onLedge, hasToken: 1 }, []);
        } finally {
          await monitor.deleteCheckpoint(voice);
          await monitor.deleteCheckpoint(token);
        }
      },
      [false, true],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 180_000);
