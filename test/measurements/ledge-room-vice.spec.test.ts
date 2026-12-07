import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { labels } from "../rd05/boing-ball-fixture.js";
import { profileRecord, readProfileArtifacts } from "../rd05/profile-fixture.js";

const example = fileURLToPath(new URL("../../examples/ledge-room/", import.meta.url));
const target = "c64-pal-prg-kernal-6581";
const right = 0x17;
const rightAndFire = 0x07;
const idle = 0x1f;
const tokenCell = 0x0400 + 16 * 40 + 13;

/** Active-low inputs and hand-derived room positions at the update boundaries. */
const winTrace = [
  ...Array<number>(7).fill(right),
  rightAndFire,
  right,
  idle,
  idle,
  idle,
  ...Array<number>(16).fill(right),
];
const observations = new Map([
  [0, { column: 4, feet: 20, enemy: 18 }],
  [7, { column: 11, feet: 20, enemy: 21 }],
  [9, { column: 13, feet: 18, enemy: 19 }],
  [10, { column: 13, feet: 17, enemy: 18 }],
  [11, { column: 13, feet: 16, enemy: 19 }],
  [12, { column: 13, feet: 17, enemy: 20 }],
  [17, { column: 18, feet: 20, enemy: 21 }],
  [28, { column: 29, feet: 20, enemy: 20 }],
]);
const art = [
  [0x18, 0x3c, 0x18, 0x7e, 0x5a, 0x3c, 0x24, 0x42],
  [0x18, 0x3c, 0x18, 0x7e, 0x5a, 0x3c, 0x18, 0x24],
  [0x3c, 0x7e, 0xdb, 0xff, 0x7e, 0x3c, 0x66, 0x42],
  [0x3c, 0x7e, 0xdb, 0xff, 0x7e, 0x3c, 0x24, 0x66],
];

/** Resolve a unique entry instead of selecting a compiler-generated internal block. */
function addressOf(
  symbols: ReadonlyMap<string, number>,
  matches: (symbol: string) => boolean,
  description: string,
): number {
  const found = [...symbols].filter(([symbol]) => matches(symbol));
  expect(found, `one address for ${description}`).toHaveLength(1);
  return found[0]![1];
}

/** Compiler labels encode the source-level wait continuation and its owning routine. */
function isCountedWait(symbol: string): boolean {
  const match = /^b65_Room_main_block_\d+_([0-9a-f]+)$/u.exec(symbol);
  return match !== null && Buffer.from(match[1]!, "hex").toString().endsWith(".wait.0.continue");
}

/** Read both halves of the nine-bit VIC raster position while emulation is stopped. */
async function rasterLine(monitor: ViceMonitor): Promise<number> {
  const [control, low] = await monitor.readIo(0xd011, 0xd012);
  return ((control! & 0x80) << 1) | low!;
}

describe.sequential("Ledge Room on the PAL/6581 measurement baseline", () => {
  it.each(["none", "balanced", "speed", "size", "assembly"] as const)(
    "should execute the fixed winning playthrough in %s",
    async (variant) => {
      const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "ledge-room-"));
      try {
        let prgPath: string;
        let step: number;
        let finished: number;
        let waitCounted: number;
        if (variant === "assembly") {
          await copyFile(join(example, "twin.asm"), join(root, "twin.asm"));
          prgPath = join(root, "twin.prg");
          execFileSync("acme", ["-l", "twin.sym", "twin.asm"], { cwd: root });
          const symbols = labels(await readFile(join(root, "twin.sym"), "utf8"));
          step = addressOf(symbols, (label) => label === "frameStep", "frame step");
          finished = addressOf(symbols, (label) => label === "won", "win halt");
          waitCounted = addressOf(symbols, (label) => label === "waitCounted", "raster poll");
          const codeEnd = addressOf(symbols, (label) => label === "roomCodeEnd", "code end");
          const spriteFrames = addressOf(symbols, (label) => label === "spriteFrames", "art start");
          console.info("Ledge Room assembly resources", {
            codeAndBasicBytes: codeEnd - 0x0801,
            spriteAlignmentBytes: spriteFrames - codeEnd,
          });
        } else {
          const project = join(root, "blend65.json");
          await copyFile(join(example, "blend65.json"), project);
          await cp(join(example, "src"), join(root, "src"), { recursive: true });
          const build = await buildProject({ project, optimization: variant });
          if (build.kind !== "success") throw new Error(JSON.stringify(build.diagnostics));
          const artifacts = await readProfileArtifacts(build);
          const symbols = labels(artifacts.labels);
          prgPath = join(build.generation.directory, build.generation.primaryArtifact);
          step = addressOf(
            symbols,
            (label) => /^b65_Room_playFrame_[^_]+$/u.test(label),
            "frame step",
          );
          finished = addressOf(
            symbols,
            (label) => /^b65_Room_finishRoom_[^_]+$/u.test(label),
            "win halt",
          );
          waitCounted = addressOf(symbols, isCountedWait, "raster poll");
          const entries = artifacts.costs.entries;
          if (!Array.isArray(entries)) throw new Error("Missing compiler cost entries");
          const bytes = entries.map(profileRecord).filter((entry) => entry.kind === "bytes");
          const totals = profileRecord(artifacts.costs.totals);
          console.info(
            "Ledge Room compiler resources",
            variant,
            JSON.stringify({
              code: bytes.filter((entry) => entry.component === "code").map((entry) => entry.bytes),
              padding: bytes
                .filter((entry) => entry.component === "padding")
                .map((entry) => entry.bytes),
              resources: totals.resources,
            }),
          );
        }
        const prg = await readFile(prgPath);
        console.info("Ledge Room artifact", {
          variant,
          prgBytes: prg.length,
          sha256: createHash("sha256").update(prg).digest("hex"),
        });
        const started = await startVice(prgPath, 100_000_000, target);
        if ("kind" in started) throw new Error(started.reason);
        try {
          const { monitor } = started;
          await monitor.setExecuteCheckpoint(step);
          await monitor.setExecuteCheckpoint(finished);
          await monitor.setExecuteCheckpoint(waitCounted);
          const advance = async (tick: number): Promise<number> => {
            try {
              const stopped = monitor.waitForStop();
              await monitor.resume();
              return await stopped;
            } catch (error) {
              throw new Error(`Playback failed at tick ${tick}`, { cause: error });
            }
          };
          const advanceThroughWait = async (tick: number) => {
            for (let frame = 0; frame < 4; frame++) {
              expect(await advance(tick), `raster wait ${frame + 1} at tick ${tick}`).toBe(
                waitCounted,
              );
            }
            expect(await advance(tick)).toBe(step);
          };
          await advanceThroughWait(0);
          expect((await monitor.readIo(0xdd00, 0xdd00))[0]! & 3).toBe(3);
          expect((await monitor.readIo(0xd011, 0xd011))[0]! & 0x7f).toBe(0x1b);
          expect((await monitor.readIo(0xd016, 0xd016))[0]! & 0x1f).toBe(0x08);
          expect((await monitor.readIo(0xd018, 0xd018))[0]! & 0xfe).toBe(0x14);
          expect((await monitor.readIo(0xd015, 0xd015))[0]).toBe(3);
          expect(Array.from(await monitor.readIo(0xd027, 0xd028), (color) => color & 15)).toEqual([
            3, 2,
          ]);
          expect(await monitor.readMemory(0x0400 + 20 * 40, 0x0400 + 21 * 40 - 1)).toEqual(
            new Uint8Array(40).fill(160),
          );
          expect(await monitor.readMemory(0x0400 + 17 * 40 + 10, 0x0400 + 17 * 40 + 16)).toEqual(
            Uint8Array.of(32, 160, 160, 160, 160, 160, 32),
          );
          const gateCell = 0x0400 + 19 * 40 + 29;
          expect((await monitor.readMemory(gateCell, gateCell))[0]).toBe(62);
          expect((await monitor.readIo(0xd020, 0xd020))[0]! & 15).toBe(0);
          const noteGate = await monitor.setStoreCheckpoint(0xd404);
          const enemyPublication = await monitor.setStoreCheckpoint(0x07f9);
          const lineSpans: number[] = [];
          for (let tick = 0; tick <= winTrace.length; tick++) {
            const expected = observations.get(tick);
            if (expected !== undefined) {
              const xy = await monitor.readIo(0xd000, 0xd003);
              const xHigh = (await monitor.readIo(0xd010, 0xd010))[0]!;
              expect(
                [xy[0]! + 256 * (xHigh & 1), xy[1], xy[2]! + 128 * (xHigh & 2), xy[3]],
                `sprite positions at tick ${tick}`,
              ).toEqual([
                24 + 8 * expected.column,
                29 + 8 * expected.feet,
                24 + 8 * expected.enemy,
                189,
              ]);
              const pointer = await monitor.readMemory(0x07f8, 0x07f9);
              for (const sprite of [0, 1]) {
                const start = 64 * pointer[sprite]!;
                expect(start < 0x1000 || start >= 0x2000, "sprite data visible to VIC bank 0").toBe(
                  true,
                );
                const bytes = await monitor.readMemory(start, start + 63);
                const expectedFrame = new Uint8Array(64);
                art[sprite * 2 + (tick % 2)]!.forEach((row, index) => {
                  expectedFrame[(13 + index) * 3] = row;
                });
                expect(bytes, `sprite ${sprite} frame bytes at tick ${tick}`).toEqual(
                  expectedFrame,
                );
              }
              const token = (await monitor.readMemory(tokenCell, tokenCell))[0];
              expect(token).toBe(tick < 12 ? 42 : 32);
            }
            const sample = winTrace[tick];
            if (sample === undefined) break;
            await monitor.setJoystick2(sample);
            const firstLine = await rasterLine(monitor);
            const measuredTick = tick + 1;
            await advance(measuredTick);
            if (measuredTick === 12 || measuredTick === 13) {
              expect(monitor.takeCheckpointHits()).toContain(noteGate);
              expect((await monitor.readCpuRegisters()).a).toBe(measuredTick === 12 ? 0x11 : 0x10);
              await advance(measuredTick);
            }
            const hits = monitor.takeCheckpointHits();
            expect(hits, `enemy sprite pointer publication at tick ${measuredTick}`).toContain(
              enemyPublication,
            );
            const lastLine = await rasterLine(monitor);
            lineSpans.push((lastLine - firstLine + 312) % 312);
            if (measuredTick === winTrace.length) {
              expect(await advance(measuredTick)).toBe(finished);
            } else {
              await advanceThroughWait(measuredTick);
            }
          }
          expect((await monitor.readIo(0xd020, 0xd020))[0]! & 15).toBe(5);
          console.info("Ledge Room raster-line spans", {
            variant,
            lineSpans,
            max: Math.max(...lineSpans),
          });
        } finally {
          await stopVice(started);
        }
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    },
  );
});
