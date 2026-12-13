import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { profileRecord, profileRecords, withProfileProject } from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const LENGTH = 8000;
const BASES = [0x4001, 0x6803] as const;
const CLEAR_ENTRY = 0x09e3;
const SELECTOR = 0xc000;
const READY = 0xc001;
const DONE = 0xc002;
const INPUT = 0xc006;
const RESULT = 0xc009;

/** Resolve the function's first published instruction before attaching the entry checkpoint. */
function clearEntry(debug: Record<string, unknown>): number {
  const name = "src/game.blend::Game.clear";
  const functions = profileRecords(debug.functions).filter((entry) => entry.qualifiedName === name);
  expect(functions, `Published function ${name}`).toHaveLength(1);
  const indexes = functions[0]!.rangeIndexes;
  const { ranges } = debug;
  if (!Array.isArray(indexes) || indexes.length === 0 || !Array.isArray(ranges)) {
    throw new Error(`Missing published code ranges for ${name}`);
  }
  return Math.min(
    ...indexes.map((index: unknown) => {
      if (typeof index !== "number" || !Number.isInteger(index)) {
        throw new Error(`Invalid code range index for ${name}`);
      }
      const { start } = profileRecord(profileRecord(ranges[index]).machine);
      if (typeof start !== "number" || !Number.isInteger(start)) {
        throw new Error(`Invalid linked entry address for ${name}`);
      }
      return start;
    }),
  );
}

/** Arm the stop before resuming and account for every checkpoint hit since the preceding stop. */
async function runTo(
  monitor: ViceMonitor,
  address: number,
  operation: "store" | "execute",
  stores: readonly number[] = [],
): Promise<void> {
  const checkpoint =
    operation === "store"
      ? await monitor.setStoreCheckpoint(address)
      : await monitor.setExecuteCheckpoint(address);
  try {
    const [pc] = await Promise.all([monitor.waitForStop(), monitor.resume()]);
    expect(
      monitor.takeCheckpointHits(),
      `${operation} checkpoint at $${address.toString(16)}`,
    ).toEqual([...stores, checkpoint]);
    if (operation === "execute") expect(pc).toBe(address);
  } finally {
    await monitor.deleteCheckpoint(checkpoint);
  }
}

/** The JSR frame holds the last byte of the call; its successor is the first caller instruction. */
async function returnAddress(monitor: ViceMonitor, sp: number): Promise<number> {
  const low = 0x100 + ((sp + 1) & 0xff);
  const high = 0x100 + ((sp + 2) & 0xff);
  const [lo] = await monitor.readMemory(low, low);
  const [hi] = await monitor.readMemory(high, high);
  return (((hi! << 8) | lo!) + 1) & 0xffff;
}

/**
 * Count stores in ascending chunks relative to the selected array, not the loop's
 * own run boundaries. The monitor reports checkpoint IDs; guard and other-buffer
 * checkpoints have no expected hits. Every selected byte must change from nonzero
 * to zero, so the exact count also rules out duplicate stores.
 */
async function watchFill(monitor: ViceMonitor, selected: number, other: number): Promise<number[]> {
  await monitor.setAccessTracepoint(selected - 1, "store");
  await monitor.setAccessTracepoint(selected + LENGTH, "store");
  await monitor.setAccessTracepointRange(other - 1, other + LENGTH, "store");
  const expected: number[] = [];
  for (let offset = 0; offset < LENGTH; offset += 256) {
    const count = Math.min(256, LENGTH - offset);
    const start = selected + offset;
    const id = await monitor.setAccessTracepointRange(start, start + count - 1, "store");
    for (let index = 0; index < count; index++) expected.push(id);
  }
  return expected;
}

describe.sequential("placed borrowed fill on the selected C64", () => {
  it("writes only the live-selected unaligned buffer and returns to a working caller", async () => {
    const source = `module Game;
place(at: $4001) let left: byte[${LENGTH}];
place(at: $6803) let right: byte[${LENGTH}];

place(at: $09E3) function clear(data: byte[${LENGTH}]): void {
  for (let i: word = 0; i < ${LENGTH}; i += 1) {
    data[i] = 0;
  }
}

function main(): void {
  poke($C001, 1);
  let savedWord: word = peekw($C006);
  let savedByte: byte = peek($C008);
  if (peek($C000) == 0) {
    clear(left);
  } else {
    clear(right);
  }
  pokew($C009, savedWord);
  poke($C00B, savedByte);
  poke($C002, 1);
}`;

    await withProfileProject(source, PROFILE, async (project) => {
      const built = await buildProject({
        project,
        optimization: "none",
        boundsCheck: false,
        divisionZeroCheck: false,
      });
      if (built.kind !== "success") {
        throw new Error(`Public ACME build failed: ${JSON.stringify(built.diagnostics)}`);
      }
      const { directory, primaryArtifact } = built.generation;
      const prg = join(directory, primaryArtifact);
      const debug = profileRecord(
        JSON.parse(await readFile(join(directory, ".debug.json"), "utf8")),
      );
      const entry = clearEntry(debug);
      expect(entry, "Explicit linked entry of Game.clear").toBe(CLEAR_ENTRY);

      for (const selection of [0, 1] as const) {
        const started = await startVice(prg, 100_000_000, PROFILE);
        if ("kind" in started) throw new Error(`VICE qualification is Unknown: ${started.reason}`);
        const { monitor } = started;
        try {
          await runTo(monitor, READY, "store");
          const inputs = Uint8Array.of(0x29 + selection, 0x93 - selection, 0x67 + selection);
          const pending = Uint8Array.of(0xee, 0xdd, 0xcc);
          await monitor.writeMemory(INPUT, inputs);
          await monitor.writeMemory(RESULT, pending);
          await monitor.writeMemory(SELECTOR, Uint8Array.of(selection));
          const buffers = BASES.map((base, side) => {
            const seed = new Uint8Array(LENGTH + 2);
            seed[0] = 0xa1 + side;
            seed[LENGTH + 1] = 0xb1 + side;
            for (let index = 0; index < LENGTH; index++) {
              seed[index + 1] = 1 + ((index * 13 + side * 71) % 255);
            }
            const expected = seed.slice();
            if (side === selection) expected.fill(0, 1, LENGTH + 1);
            return { base, seed, expected };
          });
          for (const { base, seed } of buffers) await monitor.writeMemory(base - 1, seed);

          /** Check all owned bytes and both nonzero guards, including the unselected array. */
          async function expectBuffers(phase: string): Promise<void> {
            for (const { base, expected } of buffers) {
              expect(
                await monitor.readMemory(base - 1, base + LENGTH),
                `${phase}: selector ${selection}, guarded buffer $${base.toString(16)}`,
              ).toEqual(expected);
            }
          }

          const other = selection === 0 ? 1 : 0;
          const stores = await watchFill(monitor, BASES[selection], BASES[other]);
          await runTo(monitor, entry, "execute");
          const before = await monitor.readCpuRegisters();
          const continuation = await returnAddress(monitor, before.sp);
          await runTo(monitor, continuation, "execute", stores);
          const after = await monitor.readCpuRegisters();

          // Stop immediately after RTS so the caller cannot hide register or flag damage.
          expect(after.x, "X at return").toBe(before.x);
          expect(after.y, "Y at return").toBe(0);
          expect(after.sp, "Stack after RTS").toBe((before.sp + 2) & 0xff);
          expect(after.p & 0xc3, "N=0, V=0, Z=1, C=1 at return").toBe(0x03);
          await expectBuffers("before caller continuation");
          expect(await monitor.readMemory(INPUT, INPUT + 2), "Caller inputs at return").toEqual(
            inputs,
          );
          expect(await monitor.readMemory(RESULT, RESULT + 2), "Continuation has not run").toEqual(
            pending,
          );

          // Changing the original inputs at return proves the caller uses its saved values.
          await monitor.writeMemory(INPUT, Uint8Array.of(0, 0, 0));
          await runTo(monitor, DONE, "store");
          expect(
            await monitor.readMemory(RESULT, RESULT + 2),
            "Values held across the call",
          ).toEqual(inputs);
          await expectBuffers("after caller continuation");
        } finally {
          await stopVice(started);
        }
      }
    });
  }, 120_000);
});
