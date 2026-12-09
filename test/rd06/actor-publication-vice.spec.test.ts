import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { labels } from "../rd05/boing-ball-fixture.js";
import { withProfileProject } from "../rd05/profile-fixture.js";

const example = fileURLToPath(new URL("../../examples/ledge-room/", import.meta.url));
const target = "c64-pal-prg-kernal-6581";
const highX = 0xd010;
const pointerTable = 0x07f8;
const worldNames = ["playerColumn", "feet", "enemyColumn", "animationFrame"] as const;
type World = readonly [playerColumn: number, feet: number, enemyColumn: number, frame: number];

const frameRows = [
  [0x18, 0x3c, 0x18, 0x7e, 0x5a, 0x3c, 0x24, 0x42],
  [0x18, 0x3c, 0x18, 0x7e, 0x5a, 0x3c, 0x18, 0x24],
  [0x3c, 0x7e, 0xdb, 0xff, 0x7e, 0x3c, 0x66, 0x42],
  [0x3c, 0x7e, 0xdb, 0xff, 0x7e, 0x3c, 0x24, 0x66],
];

/** Resolve a unique public source symbol without fixing its storage address or identity suffix. */
function sourceAddress(symbols: ReadonlyMap<string, number>, sourceName: string): number {
  const pattern = new RegExp(`^b65_${sourceName}_[0-9a-f]+$`, "u");
  const found = [...symbols].filter(([name]) => pattern.test(name));
  expect(found, sourceName).toHaveLength(1);
  return found[0]![1];
}

/** Start the published PRG on the exact machine; emulator unavailability is a failure. */
async function withBuiltVice(
  project: string,
  inspect: (monitor: ViceMonitor, symbols: ReadonlyMap<string, number>) => Promise<void>,
): Promise<void> {
  const build = await buildProject({ project, optimization: "size" });
  if (build.kind !== "success") throw new Error(JSON.stringify(build.diagnostics));
  const { directory, primaryArtifact } = build.generation;
  const symbols = labels(await readFile(join(directory, ".labels"), "utf8"));
  const runtime = await startVice(join(directory, primaryArtifact), 100_000_000, target);
  if ("kind" in runtime) throw new Error(runtime.reason);
  try {
    await inspect(runtime.monitor, symbols);
  } finally {
    await stopVice(runtime);
  }
}

/** Arm the waiter first so a short code path cannot race the host. */
async function advance(monitor: ViceMonitor): Promise<number> {
  const [pc] = await Promise.all([monitor.waitForStop(15_000), monitor.resume()]);
  return pc;
}

/** Read the JSR return word from page one, accounting for an eight-bit stack index. */
async function callerAddress(monitor: ViceMonitor): Promise<number> {
  const { sp } = await monitor.readCpuRegisters();
  const stack = await monitor.readMemory(0x0100, 0x01ff);
  const low = stack[(sp + 1) & 0xff]!;
  const high = stack[(sp + 2) & 0xff]!;
  return ((low | (high << 8)) + 1) & 0xffff;
}

/** Observe actual CPU accesses, with the option to stop on the enemy's first position store. */
async function watchPublication(monitor: ViceMonitor, stopAtEnemyX: boolean) {
  const events = new Map<number, string>();
  const accesses = [
    [0xd000, "store", "player X"],
    [0xd001, "store", "player Y"],
    [0xd002, "store", "enemy X"],
    [0xd003, "store", "enemy Y"],
    [highX, "load", "read X high bits"],
    [highX, "store", "write X high bits"],
    [pointerTable, "store", "player pointer"],
    [pointerTable + 1, "store", "enemy pointer"],
  ] as const;
  for (const [address, operation, name] of accesses) {
    const checkpoint =
      stopAtEnemyX && address === 0xd002
        ? await monitor.setStoreCheckpoint(address)
        : await monitor.setAccessTracepoint(address, operation);
    events.set(checkpoint, name);
  }
  return events;
}

/** Filter execution checkpoints out of the ordered access trace, retaining repeats. */
function takeAccesses(monitor: ViceMonitor, events: ReadonlyMap<number, string>): string[] {
  return monitor.takeCheckpointHits().flatMap((id) => {
    const event = events.get(id);
    return event === undefined ? [] : [event];
  });
}

/** Resolve real pointer values through the configured VIC bank and screen, then read the art. */
async function expectArt(monitor: ViceMonitor, art: number, frame: number): Promise<void> {
  const bank = 0x4000 * (3 - ((await monitor.readIo(0xdd00, 0xdd00))[0]! & 3));
  const screen = bank + 0x0400 * ((await monitor.readIo(0xd018, 0xd018))[0]! >>> 4);
  expect(bank, "Room VIC bank").toBe(0);
  expect(screen + 0x03f8, "pointer table selected by the VIC").toBe(pointerTable);
  const pointers = await monitor.readMemory(pointerTable, pointerTable + 1);
  for (const slot of [0, 1]) {
    const index = 2 * slot + frame;
    const address = bank + 64 * pointers[slot]!;
    expect(address, `slot ${slot} points to its relocated frame`).toBe(art + 64 * index);
    // In VIC bank zero, character ROM obscures the underlying RAM at $1000–$1FFF.
    expect(address + 63 < 0x1000 || address >= 0x2000, "sprite RAM is VIC-visible").toBe(true);
    const expected = new Uint8Array(64);
    frameRows[index]!.forEach((value, row) => (expected[3 * (13 + row)] = value));
    expect(await monitor.readMemory(address, address + 63), `slot ${slot} art`).toEqual(expected);
  }
}

/** Check the first call before the second can hide a wrong sibling bit, then check both pointers. */
async function expectPublication(
  monitor: ViceMonitor,
  events: ReadonlyMap<number, string>,
  art: number,
  [player, feet, enemy, frame]: World,
  siblingBits: number,
): Promise<void> {
  const playerX = (24 + 8 * player) % 512;
  const playerY = (29 + 8 * feet) % 256;
  const enemyX = (24 + 8 * enemy) % 512;
  const playerBit = Math.floor(playerX / 256);
  const enemyBit = 2 * Math.floor(enemyX / 256);
  const seed = siblingBits | ((playerBit | enemyBit) ^ 3);
  await monitor.writeIo(highX, Uint8Array.of(seed));
  expect((await monitor.readIo(highX, highX))[0], "independent seed").toBe(seed);

  // Stop in the caller, not on RTS: VICE can omit the preceding access at an RTS stop.
  const caller = await callerAddress(monitor);
  const returned = await monitor.setExecuteCheckpoint(caller);
  monitor.takeCheckpointHits();
  try {
    expect(await advance(monitor), "enemy X store before return").not.toBe(caller);
    expect(takeAccesses(monitor, events)).toEqual([
      "player X",
      "player Y",
      "read X high bits",
      "write X high bits",
      "enemy X",
    ]);
    const playerRegisters = await monitor.readIo(0xd000, highX);
    expect([playerRegisters[0], playerRegisters[1], playerRegisters[0x10]]).toEqual([
      playerX % 256,
      playerY,
      (seed & 0xfe) | playerBit,
    ]);

    expect(await advance(monitor), "caller resumes after both pointer stores").toBe(caller);
    expect(takeAccesses(monitor, events)).toEqual([
      "enemy Y",
      "read X high bits",
      "write X high bits",
      "player pointer",
      "enemy pointer",
    ]);
    const both = await monitor.readIo(0xd000, highX);
    expect([...both.subarray(0, 4), both[0x10]]).toEqual([
      playerX % 256,
      playerY,
      enemyX % 256,
      189,
      siblingBits | playerBit | enemyBit,
    ]);
    await expectArt(monitor, art, frame);
  } finally {
    await monitor.deleteCheckpoint(returned);
  }
}

describe.sequential("sprite publication on PAL/6581 VICE", () => {
  it("publishes both Room actors and animation frames in order, even at byte-coordinate boundaries", async () => {
    const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "room-actors-vice-"));
    try {
      const project = join(root, "blend65.json");
      await mkdir(join(root, "src"));
      await copyFile(join(example, "blend65.json"), project);
      await copyFile(join(example, "src/room.blend"), join(root, "src/room.blend"));
      await withBuiltVice(project, async (monitor, symbols) => {
        const publish = sourceAddress(symbols, "Room_publishActors");
        const art = sourceAddress(symbols, "Room_SPRITES");
        const homes = worldNames.map((name) => sourceAddress(symbols, `Room_${name}`));
        expect(new Set(homes).size, "distinct mutable source variables").toBe(worldNames.length);
        const entry = await monitor.setExecuteCheckpoint(publish);
        await monitor.setJoystick2(0x1f);
        expect(await advance(monitor), "startup publication").toBe(publish);
        const events = await watchPublication(monitor, true);
        await expectPublication(monitor, events, art, [4, 20, 18, 0], 0xa4);

        // Both slots cross X=256 and X=512. Large columns expose any use of X bits
        // above bit 8, and feet row 29 wraps Y from 253 to 5.
        const directed: readonly World[] = [
          [28, 28, 29, 0],
          [29, 29, 28, 1],
          [60, 60, 61, 0],
          [61, 61, 60, 1],
          [253, 253, 255, 0],
          [255, 255, 253, 1],
        ];
        for (const [index, stimulus] of directed.entries()) {
          expect(await advance(monitor), `publication for directed input ${index + 1}`).toBe(
            publish,
          );
          const original = await Promise.all(
            homes.map(async (address) => (await monitor.readMemory(address, address))[0]!),
          );
          for (const [field, address] of homes.entries()) {
            await monitor.writeMemory(address, Uint8Array.of(stimulus[field]!));
          }
          await expectPublication(monitor, events, art, stimulus, index % 2 === 0 ? 0x54 : 0xa8);
          // Restore source state at return, before the caller can use the directed values.
          for (const [field, address] of homes.entries()) {
            await monitor.writeMemory(address, Uint8Array.of(original[field]!));
          }
        }

        expect(await advance(monitor), "next neutral gameplay frame").toBe(publish);
        await expectPublication(monitor, events, art, [4, 20, 21, 1], 0xfc);
        expect((await monitor.readIo(0xd015, 0xd015))[0], "both Room sprites enabled").toBe(3);
        await monitor.deleteCheckpoint(entry);
      });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }, 120_000);

  it("observes the first position and reacquires the shared register after an intervening source write", async () => {
    const source = `module Game;
let playerColumn: byte = 28;
let enemyColumn: byte = 60;
let feet: byte = 29;
function publish(): void {
  let playerX: word = 24 + word(playerColumn) * 8;
  let playerY: byte = 29 + feet * 8;
  let enemyX: word = 24 + word(enemyColumn) * 8;
  c64.vic.setSpritePosition(0, playerX, playerY);
  poke($C000, peek($D010));
  poke($D010, $59);
  c64.vic.setSpritePosition(1, enemyX, 189);
  poke($C001, peek($D010));
}
function finish(): void { while (true) { asm_nop(); } }
function main(): void {
  poke($D010, $A5);
  publish();
  finish();
}
`;
    await withProfileProject(source, target, async (project) => {
      await withBuiltVice(project, async (monitor, symbols) => {
        const publish = sourceAddress(symbols, "Game_publish");
        const finish = sourceAddress(symbols, "Game_finish");
        const entry = await monitor.setExecuteCheckpoint(publish);
        expect(await advance(monitor), "before the first actor call").toBe(publish);
        await monitor.deleteCheckpoint(entry);
        await monitor.setExecuteCheckpoint(finish);
        const events = await watchPublication(monitor, false);
        events.set(await monitor.setAccessTracepoint(0xc000, "store"), "first observation");
        events.set(await monitor.setAccessTracepoint(0xc001, "store"), "second observation");
        monitor.takeCheckpointHits();

        expect(await advance(monitor), "finish after the two observations").toBe(finish);
        expect(takeAccesses(monitor, events)).toEqual([
          "player X",
          "player Y",
          "read X high bits",
          "write X high bits",
          "read X high bits",
          "first observation",
          "write X high bits",
          "enemy X",
          "enemy Y",
          "read X high bits",
          "write X high bits",
          "read X high bits",
          "second observation",
        ]);
        expect(await monitor.readMemory(0xc000, 0xc001)).toEqual(Uint8Array.of(0xa4, 0x5b));
        expect(await monitor.readIo(0xd000, 0xd003)).toEqual(Uint8Array.of(248, 5, 248, 189));
        expect((await monitor.readIo(highX, highX))[0]).toBe(0x5b);
      });
    });
  }, 120_000);
});
