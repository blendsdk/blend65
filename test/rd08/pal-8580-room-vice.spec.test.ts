import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { readProfileArtifacts } from "../rd05/profile-fixture.js";

/**
 * The repository's Ledge Room, built in `size` for a PAL C64 with an 8580
 * SID, must play on a machine started with that SID exactly as the room's
 * rules say. The project copy differs from the example only in its target,
 * and the published memory list must name that target before the build is
 * started.
 *
 * The expected positions follow the room's source:
 * - The player starts in column 4 with feet on row 20; the enemy starts in
 *   column 18 moving right, turns after reaching 23 and again after 18.
 * - Every update reads joystick 2, moves the player one column left or
 *   right, starts a four-row jump on a fresh fire press from supported
 *   ground, rises one row per update while jumping, otherwise falls one
 *   row per update towards the floor, then moves the enemy one column.
 * - Sprite 0 shows the player at x = 24 + 8 * column, y = 29 + 8 * feet;
 *   sprite 1 shows the enemy at x = 24 + 8 * column, y = 189. The two
 *   sprite pointers are the art block plus the animation frame, which flips
 *   every update, and that block plus two for the enemy.
 * - With the screen at $0400 the pointers live at $07F8 and $07F9, and the
 *   enemy pointer is the last store of each published update.
 *
 * The walk stays away from the enemy, the ledge and the gate column, so no
 * position needs the ninth x bit and no contact resets the player.
 */

const TARGET = "c64-pal-prg-kernal-8580";
const EXAMPLE = fileURLToPath(new URL("../../examples/ledge-room/", import.meta.url));

const SPRITE_POSITIONS = 0xd000;
const SPRITE_X_HIGH = 0xd010;
const SPRITE_ENABLE = 0xd015;
const PLAYER_POINTER = 0x07f8;
const ENEMY_POINTER = 0x07f9;

const NEUTRAL = 0x1f;
const LEFT = 0x04;
const RIGHT = 0x08;
const FIRE = 0x10;

/** The room's state after one update, as its rules compute it. */
interface Room {
  readonly column: number;
  readonly feet: number;
  readonly enemy: number;
  readonly enemyMovingRight: boolean;
  readonly jumpSteps: number;
  readonly previousFire: boolean;
  readonly frame: number;
}

const START: Room = {
  column: 4,
  feet: 20,
  enemy: 18,
  enemyMovingRight: true,
  jumpSteps: 0,
  previousFire: false,
  frame: 0,
};

/**
 * One update away from the ledge: the floor is row 20 everywhere this walk
 * goes, so support only needs the feet on the ground and no jump running.
 */
function update(room: Room, pressed: number): Room {
  const left = (pressed & LEFT) !== 0;
  const right = (pressed & RIGHT) !== 0;
  const fire = (pressed & FIRE) !== 0;
  const supported = room.jumpSteps === 0 && room.feet === 20;
  let column = room.column;
  if (left && !right && column > 2) column -= 1;
  if (right && !left && column < 29) column += 1;
  let jumpSteps = fire && !room.previousFire && supported ? 4 : room.jumpSteps;
  let feet = room.feet;
  if (jumpSteps > 0) {
    feet -= 1;
    jumpSteps -= 1;
  } else if (feet < 20) {
    feet += 1;
  }
  const enemy = room.enemyMovingRight ? room.enemy + 1 : room.enemy - 1;
  const enemyMovingRight = room.enemyMovingRight ? enemy !== 23 : enemy === 18;
  if (feet === 20 && column === enemy) throw new Error("the walk must not meet the enemy");
  if (column >= 11 && column <= 15) throw new Error("the walk must stay off the ledge");
  return {
    column,
    feet,
    enemy,
    enemyMovingRight,
    jumpSteps,
    previousFire: fire,
    frame: room.frame ^ 1,
  };
}

/** Wait for the owned store checkpoint rather than accepting an unrelated monitor stop. */
async function reachStore(monitor: ViceMonitor, checkpoint: number): Promise<void> {
  monitor.takeCheckpointHits();
  const stopped = monitor.waitForStop();
  await monitor.resume();
  await stopped;
  expect(monitor.takeCheckpointHits()).toContain(checkpoint);
}

/** Copy the example, select the 8580 machine, build it in `size` and check the build's machine. */
async function buildRoom(root: string): Promise<string> {
  await cp(join(EXAMPLE, "src"), join(root, "src"), { recursive: true });
  const settings: unknown = JSON.parse(await readFile(join(EXAMPLE, "blend65.json"), "utf8"));
  if (settings === null || typeof settings !== "object" || Array.isArray(settings))
    throw new TypeError("Ledge Room has no project object");
  const project = join(root, "blend65.json");
  await writeFile(project, JSON.stringify({ ...settings, target: TARGET }, null, 2));
  const built = await buildProject({ project, optimization: "size" });
  if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
  const { memory } = await readProfileArtifacts(built);
  expect(memory.profileId, "the published build is for the 8580 machine").toBe(TARGET);
  return join(built.generation.directory, built.generation.primaryArtifact);
}

describe.sequential("Ledge Room on a PAL C64 with an 8580 SID in VICE", () => {
  it("should publish both sprites and follow right, left and a jump as the room's rules say", async () => {
    const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "pal-8580-room-"));
    try {
      const started = await startVice(await buildRoom(root), 100_000_000, TARGET);
      if ("kind" in started) throw new Error(started.reason);
      try {
        const monitor = started.monitor;
        const published = await monitor.setStoreCheckpoint(ENEMY_POINTER);
        try {
          await monitor.setJoystick2(NEUTRAL);

          // The first publication comes before the sprites are enabled; the
          // first one seen with both enabled ends the first update.
          let enabled = 0;
          for (let stop = 0; stop < 16 && enabled !== 3; stop += 1) {
            await reachStore(monitor, published);
            enabled = (await monitor.readIo(SPRITE_ENABLE, SPRITE_ENABLE))[0] ?? 0;
          }
          expect(enabled, "room has enabled both sprites").toBe(3);
          let room = update(START, 0);

          const [firstPointer = 0] = await monitor.readMemory(PLAYER_POINTER, PLAYER_POINTER);
          const block = firstPointer - room.frame;

          /** Compare everything one update publishes with the rules' state. */
          async function expectRoom(action: string): Promise<void> {
            expect(await monitor.readIo(SPRITE_POSITIONS, SPRITE_POSITIONS + 3), action).toEqual(
              Uint8Array.of(24 + room.column * 8, 29 + room.feet * 8, 24 + room.enemy * 8, 189),
            );
            expect(
              ((await monitor.readIo(SPRITE_X_HIGH, SPRITE_X_HIGH))[0] ?? 0) & 0x03,
              `${action}: ninth x bits`,
            ).toBe(0);
            expect(
              await monitor.readMemory(PLAYER_POINTER, ENEMY_POINTER),
              `${action}: pointers`,
            ).toEqual(Uint8Array.of(block + room.frame, block + 2 + room.frame));
          }

          /** Hold the active-low input until the next completed update. */
          async function step(pressed: number, action: string): Promise<void> {
            await monitor.setJoystick2(NEUTRAL & ~pressed);
            await reachStore(monitor, published);
            room = update(room, pressed);
            await expectRoom(action);
          }

          await expectRoom("first update without input");
          expect(room).toMatchObject({ column: 4, feet: 20, enemy: 19 });

          for (const column of [5, 6, 7]) await step(RIGHT, `right to column ${column}`);
          for (const column of [6, 5]) await step(LEFT, `left to column ${column}`);
          expect(room).toMatchObject({ column: 5, feet: 20, enemy: 22, enemyMovingRight: false });

          await step(FIRE, "a fresh fire press starts a jump");
          await step(FIRE, "held fire keeps rising");
          for (const row of [17, 16]) await step(0, `rise to row ${row}`);
          expect(room).toMatchObject({ column: 5, feet: 16, jumpSteps: 0 });
          for (const row of [17, 18, 19, 20]) await step(0, `fall to row ${row}`);
          await step(0, "stand on the ground");
          expect(room).toMatchObject({ column: 5, feet: 20, enemy: 23 });
        } finally {
          await monitor.deleteCheckpoint(published);
        }
      } finally {
        await stopVice(started);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 180_000);
});
