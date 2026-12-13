import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { profileRecord, profileRecords, withProfileProject } from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const BASE = 0x4801;
const LOG = 0x4c00;
const READY = 0xc001;
const DONE = 0xc002;
const INPUT = 0xc006;
const RESULT = 0xc008;
const CONTROLS = [
  { title: "returns after the last byte of one full page", length: 256, limit: 256, kind: "fill" },
  { title: "returns after a full page and a 44-byte tail", length: 300, limit: 300, kind: "fill" },
  { title: "traps before the first out-of-bounds store", length: 300, limit: 301, kind: "stop" },
  {
    title: "keeps the indexed volatile effect after each fill store",
    length: 300,
    limit: 300,
    kind: "effect",
  },
] as const;

/** Find the C64 safety stop and return its JMP address, after interrupts have been disabled. */
function safetyLoop(prg: Buffer): number {
  const load = prg.readUInt16LE(0);
  const matches: number[] = [];
  for (let offset = 2; offset + 3 < prg.length; offset++) {
    const jump = load + offset - 1;
    const target = prg.readUInt16LE(offset + 2);
    if (
      prg[offset] === 0x78 && // SEI
      prg[offset + 1] === 0x4c && // JMP
      (target === jump - 1 || target === jump)
    ) {
      matches.push(jump);
    }
  }
  expect(matches, "Linked SEI and tight jump loop for the single unsafe access").toHaveLength(1);
  return matches[0]!;
}

/** Resolve the linked function entry so the normal return can be observed before caller code. */
function clearEntry(debug: Record<string, unknown>): number {
  const functions = profileRecords(debug.functions).filter(
    ({ qualifiedName }) => qualifiedName === "src/game.blend::Game.clear",
  );
  expect(functions, "Published Game.clear function").toHaveLength(1);
  const { rangeIndexes } = functions[0]!;
  const { ranges } = debug;
  if (!Array.isArray(rangeIndexes) || rangeIndexes.length === 0 || !Array.isArray(ranges)) {
    throw new Error("Missing published code ranges for Game.clear");
  }
  return Math.min(
    ...rangeIndexes.map((index: unknown) => {
      if (typeof index !== "number" || !Number.isInteger(index)) {
        throw new Error("Invalid code range index for Game.clear");
      }
      const { start } = profileRecord(profileRecord(ranges[index]).machine);
      if (typeof start !== "number" || !Number.isInteger(start)) {
        throw new Error("Invalid linked entry address for Game.clear");
      }
      return start;
    }),
  );
}

/** Resume to a specific stop and check every intervening trace hit in order. */
async function observe(
  monitor: ViceMonitor,
  checkpoint: number,
  trace: readonly number[] = [],
): Promise<number> {
  const [pc] = await Promise.all([monitor.waitForStop(), monitor.resume()]);
  expect(monitor.takeCheckpointHits(), "Ordered stores followed by the expected stop").toEqual([
    ...trace,
    checkpoint,
  ]);
  return pc;
}

/** A 6502 JSR stacks the address one byte before the next caller instruction. */
async function continuationAt(monitor: ViceMonitor, sp: number): Promise<number> {
  const low = 0x100 + ((sp + 1) & 0xff);
  const high = 0x100 + ((sp + 2) & 0xff);
  const [lo] = await monitor.readMemory(low, low);
  const [hi] = await monitor.readMemory(high, high);
  return (((hi! << 8) | lo!) + 1) & 0xffff;
}

describe.sequential("checked borrowed fill controls on C64", () => {
  it.each(CONTROLS)(
    "$title",
    async ({ length, limit, kind }) => {
      const effect = kind === "effect" ? "\n    poke($4C00 + i, peek($4801 + i) | lo(i));" : "";
      const source = `module Game;
place(at: $4801) let buffer: byte[${length}];

function clear(data: byte[${length}]): void {
  for (let i: word = 0; i < ${limit}; i += 1) {
    data[i] = 0;${effect}
  }
}

function main(): void {
  poke($C001, 1);
  let saved: word = peekw($C006);
  clear(buffer);
  pokew($C008, saved);
  poke($C002, 1);
}`;

      await withProfileProject(source, PROFILE, async (project) => {
        const built = await buildProject({
          project,
          optimization: "none",
          boundsCheck: true,
          divisionZeroCheck: false,
        });
        if (built.kind !== "success") {
          throw new Error(`Checked public ACME build failed: ${JSON.stringify(built.diagnostics)}`);
        }
        const { directory, primaryArtifact } = built.generation;
        const prg = join(directory, primaryArtifact);
        const trap = kind === "stop" ? safetyLoop(await readFile(prg)) : undefined;
        const entry =
          kind === "fill"
            ? clearEntry(
                profileRecord(JSON.parse(await readFile(join(directory, ".debug.json"), "utf8"))),
              )
            : undefined;
        const started = await startVice(prg, 100_000_000, PROFILE);
        if ("kind" in started) throw new Error(`VICE qualification is Unknown: ${started.reason}`);
        const { monitor } = started;
        try {
          // All checkpoint IDs belong to this machine; stopping it also discards its watches.
          const ready = await monitor.setStoreCheckpoint(READY);
          await observe(monitor, ready);
          await monitor.deleteCheckpoint(ready);
          const seed = new Uint8Array(length + 2).fill(0xff);
          seed[0] = 0xa5;
          seed[length + 1] = 0x6b;
          const expected = seed.slice();
          expected.fill(0, 1, length + 1);
          const held = Uint8Array.of(0x35, 0x97);
          const untouched = Uint8Array.of(0xcc, 0xdd);
          await monitor.writeMemory(BASE - 1, seed);
          await monitor.writeMemory(INPUT, held);
          await monitor.writeMemory(RESULT, untouched);
          await monitor.writeMemory(DONE, Uint8Array.of(0));
          const done = await monitor.setStoreCheckpoint(DONE);
          await monitor.setAccessTracepoint(BASE - 1, "store");
          await monitor.setAccessTracepoint(BASE + length, "store");

          if (entry !== undefined) {
            // Both in-bounds loops visit every ordinal in order, either returning after 255
            // or continuing into the tail. Neither may write the trailing guard.
            const stores: number[] = [];
            for (let i = 0; i < length; i++) {
              stores.push(await monitor.setAccessTracepoint(BASE + i, "store"));
            }
            const start = await monitor.setExecuteCheckpoint(entry);
            expect(await observe(monitor, start)).toBe(entry);
            await monitor.deleteCheckpoint(start);
            const before = await monitor.readCpuRegisters();
            const continuation = await continuationAt(monitor, before.sp);
            const returned = await monitor.setExecuteCheckpoint(continuation);
            expect(await observe(monitor, returned, stores)).toBe(continuation);
            await monitor.deleteCheckpoint(returned);
            const after = await monitor.readCpuRegisters();
            expect(after.x, "X at return").toBe(before.x);
            expect(after.y, "Y at return").toBe(0);
            expect(after.sp, "Stack after RTS").toBe((before.sp + 2) & 0xff);
            expect(after.p & 0x0c, "I and D at return").toBe(before.p & 0x0c);
            // The tail ends with an exact final comparison. A full page can instead
            // finish on an index wrap, without producing those comparison flags.
            if (length === 300) {
              expect(after.p & 0xc3, "N=0, V=0, Z=1, C=1 at return").toBe(0x03);
            }
            expect(await monitor.readMemory(BASE - 1, BASE + length)).toEqual(expected);
            expect(await monitor.readMemory(RESULT, RESULT + 1)).toEqual(untouched);
            await monitor.writeMemory(INPUT, Uint8Array.of(0, 0));
            await observe(monitor, done);
          } else {
            const stored = await monitor.setAccessTracepointRange(BASE, BASE + length - 1, "store");
            if (trap !== undefined) {
              // The first 300 stores succeed. The next index must enter the safety stop
              // without writing the guard byte or reaching the caller's completion store.
              const stopped = await monitor.setExecuteCheckpoint(trap);
              const stores = Array.from({ length }, () => stored);
              expect(await observe(monitor, stopped, stores)).toBe(trap);
              expect((await monitor.readCpuRegisters()).p & 0x04, "SEI executed").toBe(0x04);
              // Resume once more: the jump must lead back here without any further store.
              expect(await observe(monitor, stopped)).toBe(trap);
              expect(await monitor.readMemory(DONE, DONE)).toEqual(Uint8Array.of(0));
              expect(await monitor.readMemory(RESULT, RESULT + 1)).toEqual(untouched);
            } else {
              // Each effect reads the newly cleared byte and logs the current index.
              // Observe the fill store followed by the exact log slot once per iteration.
              const indices = Uint8Array.from({ length }, (_, i) => i & 0xff);
              await monitor.writeMemory(
                LOG,
                indices.map((byte) => byte ^ 0xff),
              );
              const trace: number[] = [];
              for (let i = 0; i < length; i++) {
                trace.push(stored, await monitor.setAccessTracepoint(LOG + i, "store"));
              }
              await observe(monitor, done, trace);
              expect(await monitor.readMemory(LOG, LOG + length - 1)).toEqual(indices);
            }
          }

          expect(await monitor.readMemory(BASE - 1, BASE + length), "Buffer and guards").toEqual(
            expected,
          );
          if (trap === undefined) {
            expect(
              await monitor.readMemory(RESULT, RESULT + 1),
              "Caller value held across clear",
            ).toEqual(held);
          }
        } finally {
          await stopVice(started);
        }
      });
    },
    120_000,
  );
});
