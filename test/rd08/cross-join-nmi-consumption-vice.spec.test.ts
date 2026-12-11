import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import {
  libraryEntry,
  libraryFunctionBytes,
  libraryStartup,
  sourceLibraryProfiles,
  withLibraryVice,
} from "../rd05/source-library-fixture.js";

const MODES = ["none", "size", "balanced", "speed"] as const;
const NMINV = 0x0318;
const KERNAL_NMI = 0xfe43;
const STOCK_NMINV = 0xfe47;
const CIA2_ICR = 0xdd0d;
const FLAG = 0xc000;
const OUT = 0xc001;
const SCREEN = 0x0410;
const READY_NOPS = 40;
const TIMER_A_SAMPLE = 0x81;
const REAL_STATUS_BITS = 0xcf; // P's break and unused bits are not live processor flags.

// The NOPs leave enough time to interrupt main twice without changing its live
// register image. The handler itself is unchanged.
const SOURCE = `
module Game;
import { setNMIExclusive, restoreNMI } from c64.system;
import { readAndClearPendingSources } from c64.cia2;
place(at: $C000) let flag: boolean = false;
place(at: $C001) let out: byte = 0;
interrupt function handler(): void {
  let sample: byte = readAndClearPendingSources();
  if (flag) { out = sample; } else { out = 0; }
  poke($0410, sample);
}
function ready(): void {
${"  asm_nop();\n".repeat(READY_NOPS)}}
function main(): void {
  setNMIExclusive(&handler);
  ready();
  restoreNMI();
}
`;

/** Resume under an already installed execution checkpoint. */
async function resumeTo(monitor: ViceMonitor, address: number) {
  const stopped = monitor.waitForStop(20_000);
  await monitor.resume();
  expect(await stopped, `CPU checkpoint at $${address.toString(16)}`).toBe(address);
}

async function readByte(monitor: ViceMonitor, address: number) {
  return (await monitor.readMemory(address, address))[0]!;
}

async function readNminv(monitor: ViceMonitor) {
  const [lo, hi] = await monitor.readMemory(NMINV, NMINV + 1);
  return lo! | (hi! << 8);
}

/** Use the CIA, not a synthetic CPU entry, to raise one Timer A NMI. */
async function armTimerA(monitor: ViceMonitor) {
  await monitor.writeIo(CIA2_ICR, Uint8Array.of(0x7f));
  await monitor.writeIo(0xdd0e, Uint8Array.of(0));
  await monitor.writeIo(0xdd0f, Uint8Array.of(0));
  await monitor.writeIo(0xdd04, Uint8Array.of(12, 0));
  await monitor.writeIo(CIA2_ICR, Uint8Array.of(TIMER_A_SAMPLE));
  await monitor.writeIo(0xdd0e, Uint8Array.of(0x19)); // Force-load, one-shot, start.
}

/** Read P, PCL, and PCH above the hardware's post-NMI stack pointer, with page-one wrap. */
async function readNmiFrame(monitor: ViceMonitor, sp: number) {
  const stackByte = (offset: number) => readByte(monitor, 0x100 | ((sp + offset) & 0xff));
  const status = await stackByte(1);
  const lo = await stackByte(2);
  const hi = await stackByte(3);
  return { status, pc: lo | (hi << 8) };
}

describe.sequential("CIA2 read across an NMI branch join in VICE", () => {
  for (const profile of sourceLibraryProfiles) {
    it.each(MODES)(
      `${profile} / %s delivers both arms through the installed NMI and restores the caller`,
      async (optimization) => {
        await withProfileProject(SOURCE, profile, async (project) => {
          const built = await buildProject({ project, optimization });
          if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
          const artifacts = await readProfileArtifacts(built);
          expect(artifacts.memory).toMatchObject({ profileId: profile, acmeReconciled: true });
          const handler = libraryEntry(artifacts, "src/game.blend::Game.handler");
          const readyName = "src/game.blend::Game.ready";
          const readyEntry = libraryEntry(artifacts, readyName);
          const readyBytes = Buffer.from(libraryFunctionBytes(artifacts, readyName));
          const markerOffset = readyBytes.indexOf(Buffer.alloc(READY_NOPS, 0xea));
          expect(markerOffset, "linked NOP marker in ready").toBeGreaterThanOrEqual(0);
          const marker = readyEntry + markerOffset;

          await withLibraryVice(built, artifacts, profile, async (monitor, stopAt) => {
            const predecessor = await readNminv(monitor);
            expect(predecessor).toBe(STOCK_NMINV);
            await stopAt(marker);
            expect(await readNminv(monitor), "exclusive handler installed in NMINV").toBe(handler);

            // Mask the ordinary CIA1 timer IRQ so it cannot interrupt the NOP marker.
            await monitor.writeIo(0xdc0d, Uint8Array.of(0x7f));
            await monitor.setExecuteCheckpoint(KERNAL_NMI);
            await monitor.setExecuteCheckpoint(handler);
            const effects = [
              await monitor.setAccessTracepoint(CIA2_ICR, "load"),
              await monitor.setAccessTracepoint(OUT, "store"),
              await monitor.setAccessTracepoint(SCREEN, "store"),
            ];
            const takeEffects = () =>
              monitor.takeCheckpointHits().filter((checkpoint) => effects.includes(checkpoint));
            let interruptedFrom = marker;

            for (const flag of [0, 1] as const) {
              await monitor.writeMemory(FLAG, Uint8Array.of(flag, 0x5a));
              await monitor.writeMemory(SCREEN, Uint8Array.of(0xa5));
              const before = await monitor.readCpuRegisters();
              await armTimerA(monitor);
              await resumeTo(monitor, KERNAL_NMI);

              const entry = await monitor.readCpuRegisters();
              expect(entry.sp, "three bytes pushed by hardware").toBe((before.sp - 3) & 0xff);
              const frame = await readNmiFrame(monitor, entry.sp);
              expect(frame.status, "hardware pushes P with B clear and bit 5 set").toBe(
                (before.p & REAL_STATUS_BITS) | 0x20,
              );
              expect(
                frame.pc,
                "interrupted program counter advanced into the marker",
              ).toBeGreaterThan(interruptedFrom);
              expect(frame.pc).toBeLessThan(marker + READY_NOPS);

              await resumeTo(monitor, handler);
              expect(await monitor.readCpuRegisters()).toMatchObject({
                a: before.a,
                x: before.x,
                y: before.y,
                sp: entry.sp,
              });
              await stopAt(frame.pc);
              const after = await monitor.readCpuRegisters();
              expect({ ...after, p: after.p & REAL_STATUS_BITS }).toEqual({
                ...before,
                p: before.p & REAL_STATUS_BITS,
              });

              expect(takeEffects(), `flag=${flag}: one consuming read, then both stores`).toEqual(
                effects,
              );
              expect(await readByte(monitor, OUT), `flag=${flag}: branch output`).toBe(
                flag === 1 ? TIMER_A_SAMPLE : 0,
              );
              expect(await readByte(monitor, SCREEN), `flag=${flag}: sample survives the join`).toBe(
                TIMER_A_SAMPLE,
              );
              interruptedFrom = frame.pc;
            }

            await stopAt(libraryStartup(artifacts, "startup.restore"));
            expect(await readNminv(monitor), "restoreNMI reinstates the stock predecessor").toBe(
              predecessor,
            );
            expect(takeEffects(), "no extra read or store before main returns").toEqual([]);
          });
        });
      },
      120_000,
    );
  }
});
