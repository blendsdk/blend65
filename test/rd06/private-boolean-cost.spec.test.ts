import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { labels } from "../rd05/boing-ball-fixture.js";
import { profileRecord, profileRecords, readProfileArtifacts } from "../rd05/profile-fixture.js";
import { libraryFunctionBytes } from "../rd05/source-library-fixture.js";

/** Resolve the linked home rather than assuming a particular data or code layout. */
function roomAddress(symbols: Map<string, number>, name: string): number {
  const pattern = new RegExp(`^b65_Room_${name}_[0-9a-f]+$`, "u");
  const matches = [...symbols].filter(([symbol]) => pattern.test(symbol));
  expect(matches, `linked Room.${name}`).toHaveLength(1);
  const address = matches[0]![1];
  expect(Number.isInteger(address) && address >= 0 && address <= 0xffff).toBe(true);
  return address;
}

/** Absolute operands put the low byte first in the load image. */
function absolute(opcode: number, address: number): number[] {
  return [opcode, address & 0xff, address >> 8];
}

/** A constant device write costs five bytes. Only the collection path needs X preserved. */
function constantStores(value: number, address: number, preserveX: boolean): number[][] {
  const stores = [
    [0xa9, value, ...absolute(0x8d, address)],
    [0xa0, value, ...absolute(0x8c, address)],
  ];
  if (!preserveX) stores.push([0xa2, value, ...absolute(0x8e, address)]);
  return stores;
}

/** Price the private Boolean transitions and the entire PAL/6581 load image independently. */
it("keeps linked room transitions within local and whole-program budgets", async () => {
  const example = new URL("../../examples/ledge-room/", import.meta.url);
  const root = await mkdtemp(resolve(process.env.CODEOPS_TMPDIR ?? tmpdir(), "room-cost-"));
  try {
    const project = join(root, "blend65.json");
    await copyFile(new URL("blend65.json", example), project);
    await mkdir(join(root, "src"));
    await copyFile(new URL("src/room.blend", example), join(root, "src", "room.blend"));
    const built = await buildProject({ project, optimization: "size" });
    if (built.kind !== "success") throw new Error(`Room build failed: ${built.kind}`);
    const artifacts = await readProfileArtifacts(built);
    const { prg } = artifacts;
    const load = prg.readUInt16LE(0);
    expect(load).toBe(0x0801);
    expect.soft(prg.length, "PRG including load word").toBeLessThanOrEqual(1184);

    const resources = profileRecords(profileRecord(artifacts.costs.totals).resources);
    const limits = { zeroPage: 10, hardwareStack: 6, scratch: 0, residentRam: 1264 };
    for (const [id, limit] of Object.entries(limits)) {
      const entries = resources.filter((entry) => entry.id === id);
      expect(entries, id).toHaveLength(1);
      const value = entries[0]!.value;
      expect(Number.isSafeInteger(value), id).toBe(true);
      expect(value, id).toBeGreaterThanOrEqual(0);
      expect.soft(value, id).toBeLessThanOrEqual(limit);
    }

    const symbols = labels(artifacts.labels);
    const direction = roomAddress(symbols, "enemyMovingRight");
    const note = roomAddress(symbols, "notePlaying");
    const token = roomAddress(symbols, "hasToken");
    expect(new Set([direction, note, token]).size).toBe(3);

    /** Bound every search to the named routine and check its bytes at the linked entry. */
    function body(name: string): Buffer {
      const offset = roomAddress(symbols, name) - load + 2;
      const bytes = libraryFunctionBytes(artifacts, `src/room.blend::Room.${name}`);
      expect(offset).toBeGreaterThanOrEqual(2);
      expect(bytes.length).toBeGreaterThan(0);
      const linked = prg.subarray(offset, offset + bytes.length);
      expect([...linked], name).toEqual(bytes);
      return linked;
    }

    const enemy = body("moveEnemy");
    const frame = body("playFrame");
    const sidControl = 0xd404;
    const tokenCell = 0x0400 + 16 * 40 + 13;

    // At column 18, equality falls through to the three-byte INC of the false direction.
    const column = roomAddress(symbols, "enemyColumn");
    const leftTests = [
      [0xc9, 18],
      [0xe0, 18],
      [0xc0, 18],
      [0xa9, 18, ...absolute(0xcd, column)],
      [0xa2, 18, ...absolute(0xec, column)],
      [0xa0, 18, ...absolute(0xcc, column)],
    ];
    const reversal = [0xd0, 3, ...absolute(0xee, direction)];
    const turnsLeftEdge = leftTests.some((test) =>
      enemy.includes(Buffer.from([...test, ...reversal])),
    );
    expect.soft(turnsLeftEdge, "left edge: skip INC enemyMovingRight when unequal").toBe(true);

    // Releasing the gate leaves notePlaying true until the immediately following DEC.
    const release = frame.indexOf(Buffer.from(absolute(0xce, note)));
    expect.soft(release, "DEC notePlaying").toBeGreaterThanOrEqual(5);
    if (release >= 5) {
      expect.soft(constantStores(0x10, sidControl, false)).toContainEqual([
        ...frame.subarray(release - 5, release),
      ]);
    }

    const guard = frame.indexOf(Buffer.from([...absolute(0xae, token), 0xd0]));
    const collect = frame.indexOf(Buffer.from([0xe8, ...absolute(0x8e, token)]));
    expect.soft(guard, "LDX hasToken; BNE past collection").toBeGreaterThan(release);
    expect.soft(collect, "INX; STX hasToken").toBeGreaterThanOrEqual(guard + 5);

    // X rises from zero to one once. Both five-byte writes must leave it live for STX.
    if (collect >= 0) {
      const screen = collect + 4;
      const gate = screen + 5;
      const playing = gate + 5;
      expect.soft(constantStores(32, tokenCell, true)).toContainEqual([
        ...frame.subarray(screen, gate),
      ]);
      expect.soft(constantStores(0x11, sidControl, true)).toContainEqual([
        ...frame.subarray(gate, playing),
      ]);
      expect.soft([...frame.subarray(playing, playing + 3)]).toEqual(absolute(0x8e, note));
      if (guard >= 0) {
        const afterBranch = guard + 5;
        const target = afterBranch + frame.readInt8(afterBranch - 1);
        expect.soft(target, "taken BNE skips both writes and STX notePlaying").toBe(playing + 3);
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
