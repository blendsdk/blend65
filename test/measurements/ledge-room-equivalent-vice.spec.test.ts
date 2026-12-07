import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { buildProject } from "@blend65/compiler";
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ROOM = join(ROOT, "examples", "ledge-room");
const SCREEN = 0x0400;
const TOKEN = SCREEN + 16 * 40 + 13;
const ENTRY = 0x080d;
const SYS_PRG_HEADER = Uint8Array.of(
  0x01,
  0x08,
  0x0b,
  0x08,
  0x0a,
  0x00,
  0x9e,
  0x32,
  0x30,
  0x36,
  0x31,
  0x00,
  0x00,
  0x00,
);

/** Joystick port 2 drives a zero for each pressed control. */
const INPUT = { neutral: 0x1f, left: 0x1b, right: 0x17, fire: 0x0f, rightFire: 0x07 };
const SIBLING_X_BITS = 0xa4;

/** Feet use zero-based text coordinates, not VIC pixel coordinates. */
type Position = readonly [column: number, feet: number];

/** Read only declared fixture labels. Playback expectations use no code or layout addresses. */
const LABELS = [
  "entry",
  "first_publication",
  "room_ready",
  "joystick_sample",
  "terminal_nop",
] as const;
type Label = (typeof LABELS)[number];

/** Read one unambiguous ACME label and require it to lie in the loaded payload. */
function fixtureLabel(report: string, label: Label, bytes: number): number {
  const pattern = new RegExp(
    `^[ \\t]*${label}[ \\t]*=[ \\t]*\\$([\\da-fA-F]{1,4})[ \\t]*(?:;[^\\r\\n]*)?\\r?$`,
    "gm",
  );
  const matches = [...report.matchAll(pattern)];
  expect(matches, `ACME label ${label}`).toHaveLength(1);
  const address = Number.parseInt(matches[0]![1]!, 16);
  expect(address, label).toBeGreaterThanOrEqual(ENTRY);
  expect(address, label).toBeLessThan(0x0801 + bytes - 2);
  return address;
}

/** Lay out all 64 bytes: only the first byte of rows 13–20 can be opaque. */
function frame(rows: readonly number[]): Uint8Array {
  const bytes = new Uint8Array(64);
  rows.forEach((value, row) => (bytes[3 * (13 + row)] = value));
  return bytes;
}

const PLAYER_ART = [
  frame([0x18, 0x3c, 0x18, 0x7e, 0x5a, 0x3c, 0x24, 0x42]),
  frame([0x18, 0x3c, 0x18, 0x7e, 0x5a, 0x3c, 0x18, 0x24]),
];
const ENEMY_ART = [
  frame([0x3c, 0x7e, 0xdb, 0xff, 0x7e, 0x3c, 0x66, 0x42]),
  frame([0x3c, 0x7e, 0xdb, 0xff, 0x7e, 0x3c, 0x24, 0x66]),
];

/** Arm the stop waiter before resuming so even the shortest path cannot race the waiter. */
async function advanceTo(monitor: ViceMonitor, address: number, reason: string): Promise<void> {
  const [pc] = await Promise.all([monitor.waitForStop(15_000), monitor.resume()]);
  expect(pc, reason).toBe(address);
}

/** A timed-out test must finish stopping even an emulator that is still starting. */
async function withVice(
  prgPath: string,
  run: (monitor: ViceMonitor) => Promise<void>,
): Promise<void> {
  // Defer launch until the cleanup hook is registered. Both exit paths join the same stop.
  const starting = Promise.resolve().then(() => startVice(prgPath));
  let stopping: Promise<void> | undefined;
  const stop = (): Promise<void> =>
    (stopping ??= starting.then(
      (runtime) => ("kind" in runtime ? undefined : stopVice(runtime)),
      () => undefined, // The startup helper cleans up rejected launches.
    ));
  // Allow time for both an in-flight connection and the subsequent process stop.
  onTestFinished(stop, 30_000);
  try {
    const runtime = await starting;
    if ("kind" in runtime) throw new Error(runtime.reason);
    if (stopping === undefined) await run(runtime.monitor);
  } finally {
    await stop();
  }
}

/** Check the room map, blank-cell colors and the display mode before play and after a win. */
async function expectRoom(monitor: ViceMonitor, collected = false): Promise<void> {
  const expected = new Uint8Array(1000).fill(32);
  expected.fill(160, 20 * 40, 21 * 40);
  expected.fill(160, 17 * 40 + 11, 17 * 40 + 16);
  expected[TOKEN - SCREEN] = collected ? 32 : 42;
  expected[19 * 40 + 29] = 62;
  expect(await monitor.readMemory(SCREEN, SCREEN + 999)).toEqual(expected);
  if (!collected) {
    const colors = (await monitor.readIo(0xd800, 0xdbe7))
      .filter((_, index) => expected[index] === 32)
      .map((value) => value & 15);
    expect(colors).toEqual(new Uint8Array(expected.filter((cell) => cell === 32).length).fill(1));
  }
  const vic = await monitor.readIo(0xd011, 0xd028);
  expect(vic[0]! & 0x70).toBe(0x10);
  expect(vic[0x05]! & 0x10).toBe(0);
  expect(vic[0x07]! & 0xf0).toBe(0x10);
  expect([4, 6]).toContain(vic[0x07]! & 0x0e);
  expect((await monitor.readIo(0xdd00, 0xdd00))[0]! & 3).toBe(3);
  expect(vic[0x04]).toBe(3);
  expect([vic[0x06]! & 3, vic[0x0b]! & 3, vic[0x0c]! & 3]).toEqual([0, 0, 0]);
  expect([vic[0x10]! & 15, vic[0x16]! & 15, vic[0x17]! & 15]).toEqual([0, 3, 2]);
}

/** Resolve the pointers as VIC bank-zero addresses, not as fixed block numbers. */
async function expectArt(monitor: ViceMonitor, tick: number): Promise<void> {
  const pointers = await monitor.readMemory(0x07f8, 0x07f9);
  for (const [slot, art] of [PLAYER_ART, ENEMY_ART].entries()) {
    const address = pointers[slot]! * 64;
    // The VIC sees character ROM, not the underlying RAM, through this aperture.
    expect(address < 0x1000 || address >= 0x2000, `tick ${tick}, sprite ${slot}`).toBe(true);
    expect(await monitor.readMemory(address, address + 63), `tick ${tick}, sprite ${slot}`).toEqual(
      art[tick % 2],
    );
  }
}

/** Compare each publication to world coordinates and the enemy's ten-update patrol. */
async function expectActors(
  monitor: ViceMonitor,
  tick: number,
  player: Position,
  siblings: number,
  collected: boolean,
  won: boolean,
): Promise<void> {
  const vic = await monitor.readIo(0xd000, 0xd020);
  const playerX = 24 + 8 * player[0];
  const enemyColumn = 23 - Math.abs(5 - (tick % 10));
  const publication = {
    x: vic[0],
    y: vic[1],
    enemyX: vic[2],
    enemyY: vic[3],
    high: vic[0x10],
    border: vic[0x20]! & 15,
  };
  expect(publication, `publication after ${tick} updates`).toEqual({
    x: playerX & 0xff,
    y: 29 + 8 * player[1],
    enemyX: 24 + 8 * enemyColumn,
    enemyY: 189,
    high: siblings | (playerX >>> 8),
    border: won ? 5 : 0,
  });
  expect((await monitor.readMemory(TOKEN, TOKEN))[0], `token after ${tick} updates`).toBe(
    collected ? 32 : 42,
  );
  await expectArt(monitor, tick);
}

/** Observe SID control stores, not the value of its write-only gate register. */
async function watchEffects(monitor: ViceMonitor) {
  const gate = await monitor.setAccessTracepoint(0xd404, "store");
  const token = await monitor.setAccessTracepoint(TOKEN, "store");
  const player = await monitor.setAccessTracepoint(0xd000, "store");
  const enemy = await monitor.setAccessTracepoint(0xd002, "store");
  return { gate, token, player, enemy };
}

/** Keep the sampler execute checkpoint armed across IRQs. Exact $DC00 loads need a native trace. */
async function expectTerminal(
  monitor: ViceMonitor,
  terminal: number,
  checkpoint: number,
): Promise<void> {
  expect((await monitor.readMemory(terminal, terminal))[0]).toBe(0xea);
  await monitor.deleteCheckpoint(checkpoint);
  const vector = await monitor.readMemory(0x0314, 0x0315);
  const irq = vector[0]! | (vector[1]! << 8);
  expect(irq, "stock IRQ route is still available").toBeGreaterThanOrEqual(0xe000);
  const irqCheckpoint = await monitor.setExecuteCheckpoint(irq);
  for (let visit = 0; visit < 6; visit += 1) {
    await advanceTo(monitor, irq, "stock IRQ without re-entering the sampler");
  }
  await monitor.deleteCheckpoint(irqCheckpoint);
  await monitor.setExecuteCheckpoint(terminal);
  await advanceTo(monitor, terminal, "return to the terminal NOP without re-entering the sampler");
}

/** Expand fixed input runs without simulating the room rules. */
const repeat = (value: number, count: number): number[] => Array<number>(count).fill(value);
const ground = (...columns: number[]): Position[] =>
  columns.map((column): Position => [column, 20]);

const GATE_WITHOUT_TOKEN = [
  ...repeat(INPUT.right, 16),
  INPUT.rightFire,
  ...repeat(INPUT.right, 12),
  INPUT.left,
];
const GATE_POSITIONS: readonly Position[] = [
  ...ground(5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20),
  [21, 19],
  [22, 18],
  [23, 17],
  [24, 16],
  [25, 17],
  [26, 18],
  [27, 19],
  ...ground(28, 29, 29, 29, 29, 29, 28),
];

describe.sequential("Ledge Room equivalent reference", () => {
  let scratch: string;
  let prgPath: string;
  let labels: Record<Label, number>;

  beforeAll(async () => {
    scratch = await mkdtemp(join(process.env.CODEOPS_TMPDIR || tmpdir(), "ledge-room-equivalent-"));
    prgPath = join(scratch, "reference.prg");
    const symbols = join(scratch, "reference.sym");
    const fixture = join(ROOT, "test", "measurements", "ledge-room-equivalent.asm");
    execFileSync("acme", ["-f", "cbm", "-o", prgPath, "-l", symbols, fixture], {
      cwd: scratch,
      timeout: 15_000,
    });
    const [image, report] = await Promise.all([readFile(prgPath), readFile(symbols, "utf8")]);
    expect(Uint8Array.from(image.subarray(0, SYS_PRG_HEADER.length))).toEqual(SYS_PRG_HEADER);
    labels = {
      entry: fixtureLabel(report, "entry", image.length),
      first_publication: fixtureLabel(report, "first_publication", image.length),
      room_ready: fixtureLabel(report, "room_ready", image.length),
      joystick_sample: fixtureLabel(report, "joystick_sample", image.length),
      terminal_nop: fixtureLabel(report, "terminal_nop", image.length),
    };
    expect(labels.entry).toBe(ENTRY);
  }, 30_000);

  afterAll(async () => {
    if (scratch !== undefined) await rm(scratch, { recursive: true, force: true });
  });

  /** Stop at the next actual input instruction only after the previous update has published. */
  async function play(
    input: readonly number[],
    positions: readonly Position[],
    { wins = false, siblings = 0 } = {},
  ): Promise<void> {
    expect(input).toHaveLength(positions.length);
    await withVice(prgPath, async (monitor) => {
      const entry = await monitor.setExecuteCheckpoint(labels.entry);
      await advanceTo(monitor, labels.entry, "BASIC SYS enters the reference");
      await monitor.deleteCheckpoint(entry);
      const ready = await monitor.setExecuteCheckpoint(labels.room_ready);
      await advanceTo(monitor, labels.room_ready, "initial publication before the first wait");
      await monitor.deleteCheckpoint(ready);
      await expectRoom(monitor);
      await expectActors(monitor, 0, [4, 20], 0, false, false);
      if (siblings !== 0) {
        // Seed unused slots after initial actor publication and before the first gameplay update.
        await monitor.writeIo(0xd010, Uint8Array.of(siblings));
        expect((await monitor.readIo(0xd010, 0xd010))[0]).toBe(siblings);
      }
      const effects = await watchEffects(monitor);
      const effectIds = Object.values(effects);
      await monitor.setExecuteCheckpoint(labels.joystick_sample);
      const terminal = await monitor.setExecuteCheckpoint(labels.terminal_nop);
      await monitor.setJoystick2(INPUT.neutral);
      await advanceTo(monitor, labels.joystick_sample, "first input sample");
      monitor.takeCheckpointHits();
      for (const [index, control] of input.entries()) {
        const tick = index + 1;
        const won = wins && tick === input.length;
        await monitor.setJoystick2(control);
        await advanceTo(
          monitor,
          won ? labels.terminal_nop : labels.joystick_sample,
          `update ${tick}`,
        );
        const hits = monitor.takeCheckpointHits();
        const gateWrite = hits.indexOf(effects.gate);
        const collects = wins && tick === 12;
        expect(
          hits.filter((hit) => hit === effects.token),
          `token cell stores on update ${tick}`,
        ).toHaveLength(collects ? 1 : 0);
        expect(
          hits.filter((hit) => hit === effects.gate),
          `SID control stores on update ${tick}`,
        ).toHaveLength(collects || (wins && tick === 13) ? 1 : 0);
        if (gateWrite >= 0) {
          expect(hits.indexOf(effects.player)).toBeGreaterThan(gateWrite);
          expect(hits.indexOf(effects.enemy)).toBeGreaterThan(gateWrite);
          if (collects) expect(hits.indexOf(effects.token)).toBeLessThan(gateWrite);
        }
        await expectActors(monitor, tick, positions[index]!, siblings, wins && tick >= 12, won);
      }
      if (wins) {
        await monitor.setJoystick2(INPUT.left);
        await expectTerminal(monitor, labels.terminal_nop, terminal);
        expect(monitor.takeCheckpointHits().filter((hit) => effectIds.includes(hit))).toEqual([]);
        await expectActors(monitor, input.length, positions.at(-1)!, siblings, true, true);
        await expectRoom(monitor, true);
      }
    });
  }

  test("should publish a resident PRG when the unchanged source is built for size", async () => {
    const projectRoot = join(scratch, "public-room");
    const project = join(projectRoot, "blend65.json");
    await mkdir(join(projectRoot, "src"), { recursive: true });
    await copyFile(join(ROOM, "blend65.json"), project);
    await copyFile(join(ROOM, "src", "room.blend"), join(projectRoot, "src", "room.blend"));
    const build = await buildProject({ project, optimization: "size" });
    if (build.kind !== "success") throw new Error("Public size build did not publish a PRG");
    const { directory, primaryArtifact } = build.generation;
    const output = relative(projectRoot, directory);
    expect(output === ".." || output.startsWith(`..${sep}`) || isAbsolute(output)).toBe(false);
    expect(basename(primaryArtifact)).toBe(primaryArtifact);
    expect(primaryArtifact).toMatch(/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.prg$/u);
    const image = await readFile(join(directory, primaryArtifact));
    expect(Uint8Array.from(image.subarray(0, SYS_PRG_HEADER.length))).toEqual(SYS_PRG_HEADER);
    expect(image.length).toBeGreaterThan(SYS_PRG_HEADER.length);
  }, 60_000);

  test("should collect once and not re-enter the sampler after winning on update 28", async () => {
    await play(
      [
        ...repeat(INPUT.neutral, 3),
        ...repeat(INPUT.right, 4),
        INPUT.rightFire,
        ...repeat(INPUT.right, 20),
      ],
      [
        ...ground(4, 4, 4, 5, 6, 7, 8),
        [9, 19],
        [10, 18],
        [11, 17],
        [12, 16],
        [13, 17],
        [14, 17],
        [15, 17],
        [16, 18],
        [17, 19],
        ...ground(18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29),
      ],
      { wins: true },
    );
  }, 120_000);

  test("should reset the player when the enemy collides on update 17", async () => {
    await play(
      repeat(INPUT.right, 17),
      ground(5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 4),
    );
  }, 120_000);

  test("should keep playing without the token and clear X bit 8 when leaving the gate", async () => {
    await play(GATE_WITHOUT_TOKEN, GATE_POSITIONS);
  }, 120_000);

  test("should clear only the published actor's high X bit when first publishing each actor", async () => {
    const highX = 0xd010;
    await withVice(prgPath, async (monitor) => {
      const first = await monitor.setExecuteCheckpoint(labels.first_publication);
      const ready = await monitor.setExecuteCheckpoint(labels.room_ready);
      await advanceTo(monitor, labels.first_publication, "before the first actor X store");
      await monitor.deleteCheckpoint(first);
      await monitor.writeIo(highX, Uint8Array.of(0xff));
      expect((await monitor.readIo(highX, highX))[0], "debugger seed").toBe(0xff);

      const x0 = await monitor.setAccessTracepoint(0xd000, "store");
      const y0 = await monitor.setAccessTracepoint(0xd001, "store");
      const x1 = await monitor.setStoreCheckpoint(0xd002);
      const y1 = await monitor.setAccessTracepoint(0xd003, "store");
      const readHigh = await monitor.setAccessTracepoint(highX, "load");
      const writeHigh = await monitor.setAccessTracepoint(highX, "store");
      monitor.takeCheckpointHits();

      // Stop at X1, not at the high-bit store itself. The player's store has completed
      // regardless of whether the monitor reports the X1 stop before or after its write.
      const [pc] = await Promise.all([monitor.waitForStop(15_000), monitor.resume()]);
      expect(pc, "enemy X store must stop execution before room-ready").not.toBe(labels.room_ready);
      expect(monitor.takeCheckpointHits().filter((hit) => hit !== x1)).toEqual([
        x0,
        y0,
        readHigh,
        writeHigh,
      ]);
      const player = await monitor.readIo(0xd000, highX);
      expect([player[0], player[1], player[0x10]], "player publication").toEqual([56, 189, 0xfe]);
      expect(monitor.takeCheckpointHits(), "debugger read is not a source access").toEqual([]);

      await advanceTo(monitor, labels.room_ready, "both initial positions are published");
      expect(monitor.takeCheckpointHits().filter((hit) => hit !== ready)).toEqual([
        y1,
        readHigh,
        writeHigh,
      ]);
      const actors = await monitor.readIo(0xd000, highX);
      expect([actors[0], actors[1], actors[2], actors[3], actors[0x10]], "initial actors").toEqual([
        56, 189, 168, 189, 0xfc,
      ]);
      expect(monitor.takeCheckpointHits(), "debugger read is not a source access").toEqual([]);
    });
  }, 120_000);

  test("should preserve sibling X bits when publication sets and clears the player's high bit", async () => {
    await play(GATE_WITHOUT_TOKEN, GATE_POSITIONS, { siblings: SIBLING_X_BITS });
  }, 120_000);

  test("should only jump again when fire is released and pressed again", async () => {
    await play(
      [...repeat(INPUT.fire, 10), INPUT.neutral, INPUT.fire],
      [
        [4, 19],
        [4, 18],
        [4, 17],
        [4, 16],
        [4, 17],
        [4, 18],
        [4, 19],
        ...ground(4, 4, 4, 4),
        [4, 19],
      ],
    );
  }, 120_000);
});
