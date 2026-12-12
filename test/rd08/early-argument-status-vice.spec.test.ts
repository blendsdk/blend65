import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import {
  libraryEntry,
  libraryFunctionBytes,
  libraryStartup,
  withLibraryVice,
} from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const ENTRY_SP = 0xf6;
const STATUS_MASK = 0xcf;
const NZ_MASK = 0x82;
const LITERAL_ADDRESS = 0x01f6;

/** The receiver saves the incoming status before observing either argument. */
const SOURCE = `
module Game;

function deliver(first: byte, second: byte): void {
  asm_php();
  poke($C122, peek($01F6));
  poke($C120, first);
  poke($C121, second);
  asm_plp();
}

function adjust(value: byte): byte {
  return value + 1;
}

function main(): void {
  deliver(adjust(byte(peek($C100))), byte(peek($C102)));
}
`;

/**
 * For this call, late delivery loads the second byte last. Its N and Z oppose
 * those of the adjusted first byte. This is not a general call ABI promise.
 */
const CASES = [
  { input: 0xff, adjusted: 0x00, second: 0x80, nz: 0x80 },
  { input: 0x7f, adjusted: 0x80, second: 0x00, nz: 0x02 },
];

describe.sequential("live processor status during byte argument delivery", () => {
  it.each(["size", "speed", "balanced"] as const)(
    "%s preserves argument order, the status observed by PHP and the caller's stack",
    async (optimization) => {
      await withProfileProject(SOURCE, PROFILE, async (project) => {
        const built = await buildProject({ project, optimization });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const artifacts = await readProfileArtifacts(built);
        const main = libraryEntry(artifacts, "src/game.blend::Game.main");
        const deliverName = "src/game.blend::Game.deliver";
        const deliver = libraryEntry(artifacts, deliverName);
        const restore = libraryStartup(artifacts, "startup.restore");
        const balanced = optimization === "balanced";

        for (const { input, adjusted, second, nz } of CASES) {
          await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
            const caller = await monitor.readCpuRegisters();
            expect(caller.sp).toBe(ENTRY_SP);
            await stopAt(main);
            expect((await monitor.readCpuRegisters()).sp).toBe(ENTRY_SP);
            await monitor.writeMemory(0xc100, Uint8Array.of(input));
            await monitor.writeMemory(0xc102, Uint8Array.of(second));
            await monitor.writeMemory(0xc120, Uint8Array.of(0x55, 0xaa, 0x00));

            monitor.takeCheckpointHits();
            const accessOrder = [
              await monitor.setAccessTracepoint(0xc100, "load"),
              await monitor.setAccessTracepoint(0xc102, "load"),
              await monitor.setAccessTracepoint(0xc122, "store"),
              await monitor.setAccessTracepoint(0xc120, "store"),
              await monitor.setAccessTracepoint(0xc121, "store"),
            ];

            await stopAt(deliver);
            const beforePhp = await monitor.readCpuRegisters();
            expect(beforePhp.sp).toBe(balanced ? ENTRY_SP - 2 : ENTRY_SP);
            expect(beforePhp.p & NZ_MASK).toBe(nz);
            const represented = (beforePhp.p & STATUS_MASK & ~NZ_MASK) | nz;
            const pushed = represented | 0x30;

            // PHP is one byte and writes at the old stack pointer before decrementing it.
            const pushAddress = 0x0100 + beforePhp.sp;
            expect(await monitor.readMemory(deliver, deliver)).toEqual(Uint8Array.of(0x08));
            const probe = balanced
              ? {
                  literal: await monitor.readMemory(LITERAL_ADDRESS, LITERAL_ADDRESS),
                  push: await monitor.setAccessTracepoint(pushAddress, "store"),
                }
              : undefined;
            await stopAt(deliver + 1);
            const afterPhp = await monitor.readCpuRegisters();
            expect(afterPhp.sp).toBe(beforePhp.sp - 1);
            expect(afterPhp.p & STATUS_MASK).toBe(represented);
            expect(await monitor.readMemory(pushAddress, pushAddress)).toEqual(
              Uint8Array.of(pushed),
            );

            const hits: number[] = [];
            const statusAccesses: number[] = [];
            if (probe) {
              // The literal byte is part of the JSR return address, not the PHP slot.
              expect(await monitor.readMemory(LITERAL_ADDRESS, LITERAL_ADDRESS)).toEqual(
                probe.literal,
              );
              const read = await monitor.setAccessTracepoint(LITERAL_ADDRESS, "load");
              statusAccesses.push(probe.push, read);
              const receiver = libraryFunctionBytes(artifacts, deliverName);
              expect(receiver.slice(-2)).toEqual([0x28, 0x60]);
              // End this trace before RTS reads the same literal address as part of returning.
              await stopAt(deliver + receiver.length - 1);
              const afterPlp = await monitor.readCpuRegisters();
              expect(afterPlp.sp).toBe(beforePhp.sp);
              expect(afterPlp.p & STATUS_MASK).toBe(represented);
              hits.push(...monitor.takeCheckpointHits());
              await monitor.deleteCheckpoint(read);
              await monitor.deleteCheckpoint(probe.push);
            }

            await stopAt(restore);
            const restored = await monitor.readCpuRegisters();
            expect(restored.sp).toBe(ENTRY_SP);
            expect(restored.p & STATUS_MASK).toBe(represented);
            // Ignore execute checkpoints, but retain duplicate or reordered data accesses.
            hits.push(...monitor.takeCheckpointHits());
            const expected = [
              ...accessOrder.slice(0, 2),
              ...statusAccesses,
              ...accessOrder.slice(2),
            ];
            expect(hits.filter((id) => expected.includes(id))).toEqual(expected);
            for (const id of accessOrder) await monitor.deleteCheckpoint(id);
            expect(await monitor.readMemory(0xc120, 0xc122)).toEqual(
              Uint8Array.of(adjusted, second, ...(probe?.literal ?? [pushed])),
            );

            // Stop at the BASIC SYS return address before firmware changes the caller's state.
            await stopAt(0xe147);
            const returned = await monitor.readCpuRegisters();
            expect(returned.p & 0x0c).toBe(caller.p & 0x0c);
            expect(returned.sp).toBe(caller.sp + 2);
          });
        }
      });
    },
    180_000,
  );
});
