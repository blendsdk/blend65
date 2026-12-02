import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { profileRecords, readProfileArtifacts, withProfileProject } from "./profile-fixture.js";
import { libraryBytes, libraryStartup, withLibraryVice } from "./source-library-fixture.js";
import type { LibraryArtifacts } from "./source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const RAW_DESTINATION = 0xc000;
const SPRITE_POINTER = 0x07f8;
const INCOMING_POINTER = 0x35;
const POINTER_BEFORE_RESTORE = 0x6a;

const SOURCE = `module Game;
let pad: byte[2400];
let buffer: byte[9000];

function record(block: byte): void {
  poke($C000, bcd_sub(block, byte(0)));
}

function main(): void {
  pad[0] = 1;
  record(lo(&buffer / 64));
}
`;

/** Locate the instruction immediately after the epilogue's store to the first sprite pointer. */
function afterSpritePointerRestore(artifacts: LibraryArtifacts, restore: number): number {
  const range = profileRecords(artifacts.memory.intervals).find(
    ({ addressSpaceId, kind, start, end }) =>
      addressSpaceId === "cpu16" &&
      kind === "code" &&
      typeof start === "number" &&
      typeof end === "number" &&
      start <= restore &&
      restore < end,
  );
  if (typeof range?.end !== "number") {
    throw new Error("Missing the public startup restore code range");
  }

  const bytes = Buffer.from(libraryBytes(artifacts, restore, range.end - restore));
  // The absolute STA operand is little-endian. Its source address need not stay fixed.
  const store = Buffer.from([0x8d, SPRITE_POINTER & 0xff, SPRITE_POINTER >> 8]);
  const offset = bytes.indexOf(store);
  expect(offset, "sprite-pointer store in the restore code").toBeGreaterThanOrEqual(0);
  expect(bytes.indexOf(store, offset + 1), "second sprite-pointer store").toBe(-1);
  const next = restore + offset + store.length;
  expect(next).toBeLessThan(range.end);
  return next;
}

/** Resolve the caller's next instruction from the return word on the 6510 stack. */
function callerResumeAddress(stackPage: Uint8Array, stackPointer: number): number {
  const low = stackPage[(stackPointer + 1) & 0xff];
  const high = stackPage[(stackPointer + 2) & 0xff];
  if (low === undefined || high === undefined) {
    throw new Error("Missing the caller's hardware-stack return word");
  }
  // RTS advances the pulled little-endian address before executing the caller's next instruction.
  return ((low | (high << 8)) + 1) & 0xffff;
}

describe.sequential("startup sprite-pointer restoration in PAL 6581 VICE", () => {
  it("stores the decimal helper result once and restores the incoming sprite pointer on return", async () => {
    await withProfileProject(SOURCE, PROFILE, async (project) => {
      const built = await buildProject({ project });
      if (built.kind !== "success") {
        throw new Error(
          `The disjoint control failed to build: ${JSON.stringify(built.diagnostics)}`,
        );
      }
      const artifacts = await readProfileArtifacts(built);
      const restore = libraryStartup(artifacts, "startup.restore");
      const afterStore = afterSpritePointerRestore(artifacts, restore);

      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        // Startup has not executed yet, so the seed is the value the compiler must capture.
        const { sp } = await monitor.readCpuRegisters();
        const caller = callerResumeAddress(await monitor.readMemory(0x0100, 0x01ff), sp);
        const readPointer = async () =>
          (await monitor.readMemory(SPRITE_POINTER, SPRITE_POINTER))[0];
        await monitor.writeMemory(SPRITE_POINTER, Uint8Array.of(INCOMING_POINTER));
        expect(await readPointer()).toBe(INCOMING_POINTER);

        const rawStore = await monitor.setAccessTracepoint(RAW_DESTINATION, "store");
        try {
          monitor.takeCheckpointHits();

          await stopAt(restore);
          const hits = [...monitor.takeCheckpointHits()];
          expect(hits).toContain(rawStore);

          // Change the live byte after capture so leaving it alone cannot pass the test.
          await monitor.writeMemory(SPRITE_POINTER, Uint8Array.of(POINTER_BEFORE_RESTORE));
          expect(await readPointer()).toBe(POINTER_BEFORE_RESTORE);

          // Read only once the store has executed, not at a breakpoint on the store itself.
          await stopAt(afterStore);
          hits.push(...monitor.takeCheckpointHits());
          expect(await readPointer()).toBe(INCOMING_POINTER);

          await stopAt(caller);
          hits.push(...monitor.takeCheckpointHits());
          expect(hits.filter((id) => id === rawStore)).toEqual([rawStore]);
          expect((await monitor.readCpuRegisters()).sp).toBe((sp + 2) & 0xff);
          expect(await readPointer()).toBe(INCOMING_POINTER);
        } finally {
          await monitor.deleteCheckpoint(rawStore);
        }
      });
    });
  }, 180_000);
});
