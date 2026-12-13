import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { profileRecord, profileRecords, withProfileProject } from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const FIXTURES = [
  { length: 300, bases: [0x4801, 0x4a03] },
  { length: 8000, bases: [0x4001, 0x6803] },
] as const;
const SELECTOR = 0xc000;
const READY = 0xc001;
const DONE = 0xc002;
const INPUT = 0xc006;
const RESULT = 0xc009;

/** Find the first instruction of the source-owned fill so VICE can stop before it runs. */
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

/**
 * Stop at one exact milestone and account for every trace event since the preceding stop.
 * The wait is armed before resuming so it cannot miss a short routine.
 */
async function runTo(
  monitor: ViceMonitor,
  address: number,
  operation: "store" | "execute",
  trace: readonly number[] = [],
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
    ).toEqual([...trace, checkpoint]);
    if (operation === "execute") expect(pc).toBe(address);
  } finally {
    await monitor.deleteCheckpoint(checkpoint);
  }
}

/** Decode the JSR return address from page one without changing the stack or live registers. */
async function returnAddress(monitor: ViceMonitor, sp: number): Promise<number> {
  const low = 0x100 + ((sp + 1) & 0xff);
  const high = 0x100 + ((sp + 2) & 0xff);
  const [lo] = await monitor.readMemory(low, low);
  const [hi] = await monitor.readMemory(high, high);
  return (((hi! << 8) | lo!) + 1) & 0xffff;
}

/**
 * Watch the selected bytes and both its guard bytes; any store to the unselected
 * guarded range is unexpected. The monitor reports checkpoint IDs, not addresses.
 * Use a checkpoint per byte for the short fill, and per 256-byte run for the long
 * fill to verify the order of the runs and count their stores without 8000 probes.
 * The watches belong to this machine and are discarded when it is stopped.
 */
async function watchFill(
  monitor: ViceMonitor,
  selected: number,
  other: number,
  length: number,
): Promise<number[]> {
  await monitor.setAccessTracepoint(selected - 1, "store");
  await monitor.setAccessTracepoint(selected + length, "store");
  await monitor.setAccessTracepointRange(other - 1, other + length, "store");
  const runLength = length === 300 ? 1 : 256;
  const expected: number[] = [];
  for (let offset = 0; offset < length; offset += runLength) {
    const count = Math.min(runLength, length - offset);
    const start = selected + offset;
    const id = await monitor.setAccessTracepointRange(start, start + count - 1, "store");
    for (let i = 0; i < count; i++) expected.push(id);
  }
  return expected;
}

describe.sequential("borrowed fill loop on the selected C64", () => {
  it.each(FIXTURES)(
    "clears only the live-selected $length-byte buffer and continues with live caller values",
    async ({ length, bases }) => {
      const [left, right] = bases;
      const source = `module Game;
place(at: $${left.toString(16)}) let left: byte[${length}];
place(at: $${right.toString(16)}) let right: byte[${length}];

function clear(data: byte[${length}]): void {
  for (let i: word = 0; i < ${length}; i += 1) {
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

        for (const selection of [0, 1] as const) {
          const started = await startVice(prg, 100_000_000, PROFILE);
          if ("kind" in started)
            throw new Error(`VICE qualification is Unknown: ${started.reason}`);
          const { monitor } = started;
          try {
            await runTo(monitor, READY, "store");
            const inputs = Uint8Array.of(0x29 + selection, 0x93 - selection, 0x67 + selection);
            const pending = Uint8Array.of(0xee, 0xdd, 0xcc);
            await monitor.writeMemory(INPUT, inputs);
            await monitor.writeMemory(RESULT, pending);
            await monitor.writeMemory(SELECTOR, Uint8Array.of(selection));
            const buffers = bases.map((base, side) => {
              const seed = new Uint8Array(length + 2);
              seed[0] = 0xa1 + side;
              seed[length + 1] = 0xb1 + side;
              for (let i = 0; i < length; i++) seed[i + 1] = 1 + ((i * 13 + side * 71) % 255);
              const expected = seed.slice();
              if (side === selection) expected.fill(0, 1, length + 1);
              return { base, seed, expected };
            });
            for (const { base, seed } of buffers) await monitor.writeMemory(base - 1, seed);

            /** Check every byte, including the tail and both sides of each owned range. */
            async function expectBuffers(phase: string): Promise<void> {
              for (const { base, expected } of buffers) {
                expect(
                  await monitor.readMemory(base - 1, base + length),
                  `${phase}: selection ${selection}, buffer $${base.toString(16)} with sentinels`,
                ).toEqual(expected);
              }
            }

            const other = selection === 0 ? 1 : 0;
            const stores = await watchFill(monitor, bases[selection], bases[other], length);
            await runTo(monitor, entry, "execute");
            const before = await monitor.readCpuRegisters();
            const continuation = await returnAddress(monitor, before.sp);
            await runTo(monitor, continuation, "execute", stores);
            const after = await monitor.readCpuRegisters();

            // At the actual RTS boundary, no caller instruction may hide register or flag damage.
            expect(after.x, "X at return").toBe(before.x);
            expect(after.y, "Y at return").toBe(0);
            expect(after.sp, "Stack after RTS").toBe((before.sp + 2) & 0xff);
            expect(after.p & 0xc3, "N=0, V=0, Z=1, C=1 at return").toBe(0x03);
            await expectBuffers("before caller continuation");
            expect(await monitor.readMemory(INPUT, INPUT + 2), "Caller inputs at return").toEqual(
              inputs,
            );
            expect(
              await monitor.readMemory(RESULT, RESULT + 2),
              "Continuation has not run",
            ).toEqual(pending);

            // Change the source inputs only after the call. Continuation must use the earlier
            // values held across the call, not reread their originals or corrupt either buffer.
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
    },
    120_000,
  );
});
