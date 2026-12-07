import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { withProfileProject } from "./profile-fixture.js";

const target = "c64-pal-prg-kernal-6581";
const columns = [28, 29, 30, 31, 32, 61, 125, 126, 127, 252, 253, 255];
const directed = columns.flatMap((column) => [0, 1].map((carry) => ({ column, carry })));

/** Observe a real public build on the pinned stock PAL machine, never a CPU mock. */
async function observe(
  source: string,
  inspect: (monitor: ViceMonitor) => Promise<void>,
  optimization: "none" | "size" = "size",
): Promise<void> {
  await withProfileProject(source, target, async (project) => {
    const built = await buildProject({ project, optimization });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const started = await startVice(
      join(built.generation.directory, built.generation.primaryArtifact),
      100_000_000,
      target,
    );
    if ("kind" in started) throw new Error(started.reason);
    try {
      for (const resource of ["VICIIModel", "SidModel", "CIA1Model", "CIA2Model"] as const) {
        expect(await started.monitor.readIntegerResource(resource), resource).toBe(0);
      }
      await inspect(started.monitor);
    } finally {
      await stopVice(started);
    }
  });
}

/** Arm the stop waiter before resuming; tracepoints do not replace the required stopping marker. */
async function reach(monitor: ViceMonitor, checkpoint: number): Promise<readonly number[]> {
  const stopped = monitor.waitForStop(30_000);
  await monitor.resume();
  await stopped;
  const hits = monitor.takeCheckpointHits();
  expect(hits, "the source marker actually ran").toContain(checkpoint);
  return hits;
}

/** A balanced PHP exposes its own saved byte at the top of the native hardware stack. */
async function savedStatus(
  monitor: ViceMonitor,
): Promise<{ address: number; sp: number; p: number }> {
  const { sp } = await monitor.readCpuRegisters();
  expect(sp).toBeLessThan(0xff);
  const address = 0x0100 + sp + 1;
  return { address, sp, p: (await monitor.readMemory(address, address))[0]! };
}

const sweepSource = `module Game;
function main(): void {
  asm_php();
  asm_sei();
  poke($C102, $56);
  let index: word = 0;
  while (index < 256) {
    poke($C100, byte(index));
    poke($C101, byte(255 - index));
    poke($D010, $A5);
    let playerX: word = 24 + word(peek($C100)) * 8;
    let playerY: byte = peek($C102);
    let enemyX: word = 24 + word(peek($C101)) * 8;
    c64.vic.setSpritePosition(0, playerX, playerY);
    c64.vic.setSpritePosition(1, enemyX, 189);
    poke($C400 + index, peek($D000));
    poke($C500 + index, peek($D002));
    poke($C600 + index, peek($D010));
    poke($C700 + index, peek($D001));
    poke($C800 + index, peek($D003));
    index = index + 1;
  }
  poke($C1FF, 1);
  asm_plp();
}`;

/** Status seeding uses only a source-balanced save/pull, with the emulator writing the saved byte. */
function directedSource(slot: number): string {
  return `module Game;
function main(): void {
  asm_php();
  asm_sei();
  let remaining: byte = ${directed.length};
  while (remaining > 0) {
    asm_php();
    poke($C1F0, 1);
    asm_plp();
    asm_php();
    poke($C1F2, 1);
    asm_plp();
    let privateX: word = 24 + word(peek($C100)) * 8;
    c64.vic.setSpritePosition(${slot}, privateX, peek($C102));
    asm_php();
    poke($C1F1, 1);
    asm_plp();
    remaining = remaining - 1;
  }
  asm_plp();
}`;
}

describe.sequential("native low-nine-bit sprite delivery on stock PAL", () => {
  it("observes every byte at both separately staged named-local sites", async () => {
    await observe(sweepSource, async (monitor) => {
      const done = await monitor.setStoreCheckpoint(0xc1ff);
      await reach(monitor, done);
      const bytes = await monitor.readMemory(0xc400, 0xc8ff);
      for (let column = 0; column < 256; column++) {
        const first = (24 + 8 * column) & 0x1ff;
        const second = (24 + 8 * (255 - column)) & 0x1ff;
        expect(
          [
            bytes[column],
            bytes[256 + column],
            bytes[512 + column],
            bytes[768 + column],
            bytes[1024 + column],
          ],
          `column ${column}`,
        ).toEqual([
          first & 255,
          second & 255,
          (0xa5 & ~3) | ((first >>> 8) & 1) | (((second >>> 8) & 1) << 1),
          0x56,
          189,
        ]);
      }
    });
  });

  it.each([0, 1, 7])(
    "checks slot %i device order and status",
    async (slot) => {
      const statuses: number[][] = [];
      for (const optimization of ["none", "size"] as const) {
        const observed: number[] = [];
        await observe(
          directedSource(slot),
          async (monitor) => {
            const entry = await monitor.setStoreCheckpoint(0xc1f0);
            const exit = await monitor.setStoreCheckpoint(0xc1f1);
            const control = await monitor.setStoreCheckpoint(0xc1f2);
            const events = new Map<number, string>();
            const xPort = 0xd000 + 2 * slot;
            for (const port of [xPort, xPort + 1, 0xd010]) {
              for (const operation of ["load", "store"] as const) {
                events.set(
                  await monitor.setAccessTracepoint(port, operation),
                  `${operation}:${port}`,
                );
              }
            }
            for (const { column, carry } of directed) {
              await reach(monitor, entry);
              const saved = await savedStatus(monitor);
              // Seed N/V/Z and either C; keep binary mode and IRQ masking explicit.
              const seeded = 0xe6 | carry;
              await monitor.writeMemory(saved.address, Uint8Array.of(seeded));
              await monitor.writeMemory(0xc100, Uint8Array.of(column));
              await monitor.writeMemory(0xc102, Uint8Array.of(0x56));
              const siblings = carry === 0 ? 0xa5 : 0x5a;
              await monitor.writeIo(0xd010, Uint8Array.of(siblings));
              await reach(monitor, control);
              const restored = await savedStatus(monitor);
              expect(restored.sp).toBe(saved.sp);
              expect(restored.p & 0xcf, "source PHP/PLP restores seeded flags").toBe(seeded & 0xcf);
              const hits = await reach(monitor, exit);
              expect(hits.flatMap((id) => (events.has(id) ? [events.get(id)!] : []))).toEqual([
                `store:${xPort}`,
                `store:${xPort + 1}`,
                "load:53264",
                "store:53264",
              ]);
              const x = (24 + 8 * column) & 0x1ff;
              const shared = (siblings & ~(1 << slot)) | (((x >>> 8) & 1) << slot);
              expect(await monitor.readIo(xPort, xPort + 1), `x=${column}, C=${carry}`).toEqual(
                Uint8Array.of(x & 255, 0x56),
              );
              expect((await monitor.readIo(0xd010, 0xd010))[0]).toBe(shared);
              const after = await savedStatus(monitor);
              expect(after.sp, "balanced depth at each source status save").toBe(saved.sp);
              expect(after.p & 0x0d, `binary mode, I and cleared carry at x=${column}`).toBe(4);
              observed.push(after.p & 0xcf);
            }
          },
          optimization,
        );
        statuses.push(observed);
      }
      // Exit-flag equivalence supports the independent value, device-order and status-save oracles.
      expect(statuses[1]).toEqual(statuses[0]);
    },
    120_000,
  );

  it("observes both fixed pointer consumers independently of coordinate work", async () => {
    await observe(
      `module Game;
function main(): void {
  asm_php();
  asm_sei();
  poke($C1F0, 1);
  poke($D018, $14);
  let block: byte = peek($C100);
  let animation: byte = peek($C101);
  c64.vic.setSpritePointer(0, block + animation);
  c64.vic.setSpritePointer(1, block + 2 + animation);
  poke($C1FF, 1);
  asm_plp();
}`,
      async (monitor) => {
        await reach(monitor, await monitor.setStoreCheckpoint(0xc1f0));
        await monitor.writeMemory(0xc100, Uint8Array.of(0x31, 3));
        await reach(monitor, await monitor.setStoreCheckpoint(0xc1ff));
        expect(await monitor.readMemory(0x07f8, 0x07f9)).toEqual(Uint8Array.of(0x34, 0x36));
      },
    );
  });

  it("keeps a second full-word consumer, computed slot, effectful Y and raw pointer aliases correct", async () => {
    const source = `module Game;
function effectY(): byte {
  poke($C104, peek($C104) + 1);
  poke($D020, 6);
  return peek($C102);
}
function publishFull(): word {
  let fullX: word = 24 + word(peek($C100)) * 8;
  c64.vic.setSpritePosition(peek($C103), fullX, effectY());
  return fullX;
}
function main(): void {
  asm_php();
  asm_sei();
  poke($C1F0, 1);
  poke($D010, $A5);
  pokew($C300, publishFull());
  let block: byte = peek($C110);
  poke($C310, peek(&block));
  poke(&block, peek($C111));
  poke($D018, c64.vic.vicScreenSelect($2000) | 4);
  poke($07F9, $88);
  poke($23F9, $99);
  c64.vic.setSpritePointer(1, block);
  poke($C311, block);
  poke($C1FF, 1);
  asm_plp();
}`;
    await observe(source, async (monitor) => {
      const entry = await monitor.setStoreCheckpoint(0xc1f0);
      const done = await monitor.setStoreCheckpoint(0xc1ff);
      const yEffect = await monitor.setAccessTracepoint(0xd020, "store");
      const xStore = await monitor.setAccessTracepoint(0xd00e, "store");
      const yStore = await monitor.setAccessTracepoint(0xd00f, "store");
      await reach(monitor, entry);
      await monitor.writeMemory(0xc100, Uint8Array.of(255, 0, 0x56, 7, 0));
      await monitor.writeMemory(0xc110, Uint8Array.of(0x31, 0x62));
      const hits = await reach(monitor, done);
      expect(hits.filter((id) => [yEffect, xStore, yStore].includes(id))).toEqual([
        yEffect,
        xStore,
        yStore,
      ]);
      expect(await monitor.readMemory(0xc300, 0xc301)).toEqual(Uint8Array.of(0x10, 0x08));
      expect((await monitor.readMemory(0xc104, 0xc104))[0]).toBe(1);
      expect(await monitor.readIo(0xd00e, 0xd00f)).toEqual(Uint8Array.of(0x10, 0x56));
      expect((await monitor.readIo(0xd010, 0xd010))[0]).toBe(0x25);
      expect(await monitor.readMemory(0xc310, 0xc311)).toEqual(Uint8Array.of(0x31, 0x62));
      expect((await monitor.readMemory(0x07f9, 0x07f9))[0]).toBe(0x88);
      expect((await monitor.readMemory(0x23f9, 0x23f9))[0]).toBe(0x62);
    });
  });

  it("characterizes literal provenance separately from the required live low-nine-bit rule", async () => {
    const values = ["$01FF", "$0200", "$0300"];
    const calls = [false, true]
      .flatMap((live, group) =>
        values.map((value, index) => {
          const offset = group * 6 + index * 2;
          return `poke($D010, 0);
      ${live ? `pokew($C100, ${value});` : ""}
      c64.vic.setSpritePosition(0, ${live ? "peekw($C100)" : value}, 56);
      poke(${0xc300 + offset}, peek($D000));
      poke(${0xc301 + offset}, peek($D010));`;
        }),
      )
      .join("\n");
    await observe(
      `module Game;
function main(): void {
  asm_php();
  asm_sei();
  ${calls}
  poke($C1FF, 1);
  asm_plp();
}`,
      async (monitor) => {
        await reach(monitor, await monitor.setStoreCheckpoint(0xc1ff));
        const bytes = await monitor.readMemory(0xc300, 0xc30b);
        expect(Array.from(bytes.slice(6))).toEqual([255, 1, 0, 0, 0, 1]);
        expect(Array.from(bytes.slice(0, 3))).toEqual([255, 1, 0]);
        expect(Array.from(bytes.slice(4, 6))).toEqual([0, 1]);
        // The literal $0200 route is observed, not an oracle for live values; its repair is separate.
        console.info("literal-only $0200 ninth bit (characterization, not live oracle)", bytes[3]);
      },
    );
  });
});
