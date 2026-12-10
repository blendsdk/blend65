import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";

const target = "c64-pal-prg-kernal-6581";
const example = fileURLToPath(new URL("../../examples/ledge-room/", import.meta.url));

/** The Room's four hot bytes and their initial values, in declaration order. */
const HOT_BYTES = [
  ["playerColumn", "START_COLUMN"],
  ["feet", "GROUND"],
  ["enemyColumn", "ENEMY_LEFT"],
  ["jumpSteps", "0"],
] as const;

const playerSpritePosition = 0xd000;
const enemySpriteY = 0xd003;
const spriteEnable = 0xd015;
const tokenCell = 0x0400 + 16 * 40 + 13;

const neutral = 0x1f;
const left = 0x04;
const right = 0x08;
const fire = 0x10;

/** The unchanged Room with its four hot bytes moved into one `zeropage` block. */
async function zeroPageRoom(): Promise<string> {
  let source = await readFile(join(example, "src/room.blend"), "utf8");
  for (const [name, value] of HOT_BYTES) {
    const declaration = `let ${name}: byte = ${value};`;
    expect(source, name).toContain(declaration);
    source = source.replace(declaration, "");
  }
  const fields = HOT_BYTES.map(([name, value]) => `${name}: byte = ${value};`).join(" ");
  expect(source).toContain("let enemyMovingRight");
  return source.replace("let enemyMovingRight", `zeropage { ${fields} }\nlet enemyMovingRight`);
}

/** Wait for the owned store checkpoint rather than accepting an unrelated monitor stop. */
async function reachStore(monitor: ViceMonitor, checkpoint: number): Promise<void> {
  monitor.takeCheckpointHits();
  const stopped = monitor.waitForStop();
  await monitor.resume();
  await stopped;
  expect(monitor.takeCheckpointHits()).toContain(checkpoint);
}

/** Check the published player coordinates using the room's tile-to-pixel conversion. */
async function expectPlayer(
  monitor: ViceMonitor,
  column: number,
  feet: number,
  action: string,
): Promise<void> {
  const position = await monitor.readIo(playerSpritePosition, playerSpritePosition + 1);
  expect(position, action).toEqual(Uint8Array.of(24 + column * 8, 29 + feet * 8));
}

describe.sequential("Ledge Room with its hot bytes in zero page on PAL C64 in VICE", () => {
  it("plays the room by its rules from a size build that keeps the bytes in zero page", async () => {
    const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "zero-page-room-"));
    try {
      await mkdir(join(root, "src"));
      await copyFile(join(example, "blend65.json"), join(root, "blend65.json"));
      await writeFile(join(root, "src/room.blend"), await zeroPageRoom());
      const built = await buildProject({
        project: join(root, "blend65.json"),
        optimization: "size",
      });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const { directory, primaryArtifact } = built.generation;

      // The build evidence shows the construction under test: the hot bytes sit
      // in zero page, and a direct size recipe was selected over the canonical
      // program, so startup initializes those bytes in place.
      const labels = await readFile(join(directory, ".labels"), "utf8");
      for (const [name] of HOT_BYTES) {
        const match = new RegExp(`\\bb65_Room_${name}\\w*\\s*=\\s*\\$([0-9a-f]+)`, "iu").exec(
          labels,
        );
        expect(match, `${name} label`).not.toBeNull();
        expect(Number.parseInt(match![1]!, 16), `${name} home`).toBeLessThan(0x100);
      }
      const costs = JSON.parse(await readFile(join(directory, ".costs.json"), "utf8")) as {
        decisions: { id: string; selectedCandidateId: string; baselineCandidateId: string }[];
      };
      const decision = costs.decisions.find(({ id }) => id === "size.whole-program");
      expect(decision?.selectedCandidateId).not.toBe(decision?.baselineCandidateId);
      expect(decision?.selectedCandidateId).toContain(":direct:original:full:");

      const started = await startVice(join(directory, primaryArtifact), 100_000_000, target);
      if ("kind" in started) throw new Error(started.reason);
      const { monitor } = started;
      try {
        const published = await monitor.setStoreCheckpoint(enemySpriteY);
        try {
          await monitor.setJoystick2(neutral);
          let enabled = 0;
          for (let stop = 0; stop < 16 && enabled !== 3; stop += 1) {
            await reachStore(monitor, published);
            enabled = (await monitor.readIo(spriteEnable, spriteEnable))[0] ?? 0;
          }
          expect(enabled, "room has enabled both sprites").toBe(3);
          await expectPlayer(monitor, 4, 20, "initial player position");
          expect(await monitor.readMemory(tokenCell, tokenCell)).toEqual(Uint8Array.of(42));

          /** Hold the active-low input until the next completed gameplay update. */
          async function step(
            pressed: number,
            column: number,
            feet: number,
            action: string,
          ): Promise<void> {
            await monitor.setJoystick2(neutral & ~pressed);
            await reachStore(monitor, published);
            await expectPlayer(monitor, column, feet, action);
          }

          for (let column = 5; column <= 9; column += 1) {
            await step(right, column, 20, `right on the ground: column ${column}`);
          }
          await step(right | fire, 10, 19, "fresh fire starts a jump from the ground");
          await step(right | fire, 11, 18, "rise toward the ledge");
          await step(right | fire, 12, 17, "pass through the one-way ledge");
          await step(right | fire, 13, 16, "reach the token column above the ledge");
          expect(await monitor.readMemory(tokenCell, tokenCell)).toEqual(Uint8Array.of(42));
          await step(fire, 13, 17, "land on the ledge");
          expect(await monitor.readMemory(tokenCell, tokenCell)).toEqual(Uint8Array.of(32));
          await step(fire, 13, 17, "held fire does not jump again on the ledge");
          await step(left, 12, 17, "release fire and move left on the ledge");
          await step(left, 11, 17, "reach the supported left edge");
          await step(left | fire, 10, 16, "jump using support from before the leftward move");
          await step(left | right | fire, 10, 15, "opposite directions cancel during the jump");
          await step(fire, 10, 14, "second remaining upward step");
          await step(fire, 10, 13, "third and final remaining upward step");
          for (let row = 14; row <= 20; row += 1) {
            await step(fire, 10, row, `fall outside the ledge while holding fire: row ${row}`);
          }
          await step(fire, 10, 20, "held fire does not jump again on the ground");
          await step(0, 10, 20, "release fire on the ground");
          await step(fire, 10, 19, "the next fresh press jumps again");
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
