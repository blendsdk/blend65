import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";

import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import {
  libraryEntry,
  libraryGlobalAddress,
  withLibraryVice,
} from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const BASIC_SYS_RETURN = 0xe147;
const NZCV_FLAGS = 0xc3;
const DECIMAL_FLAG = 0x08;
const DECIMAL_AND_INTERRUPT_FLAGS = 0x0c;

/** Each update lists the hand-computed byte and the binary addition's N, Z, C and V bits. */
const CASES = [
  {
    initial: 0,
    bound: 4,
    updates: [
      [0, 0x02],
      [1, 0],
      [3, 0],
      [6, 0],
    ],
  },
  {
    initial: 127,
    bound: 2,
    updates: [
      [127, 0],
      [128, 0xc0],
    ],
  },
  {
    initial: 250,
    bound: 8,
    updates: [
      [250, 0x80],
      [251, 0x80],
      [253, 0x80],
      [0, 0x03],
      [4, 0],
      [9, 0],
      [15, 0],
      [22, 0],
    ],
  },
] as const;

describe.sequential("Register-held counter addition on the C64", () => {
  it.each(CASES)(
    "updates answer from $initial for $bound iterations and returns to BASIC",
    async ({ initial, bound, updates }) => {
      const declaration = `let answer: byte = ${initial};`;
      const source = `module Game;
${declaration}
function work(): void {
  for (let i: word = 0; i < ${bound}; i += 1) {
    answer += byte(i);
  }
}
function main(): void { work(); }
`;
      await withProfileProject(source, PROFILE, async (project) => {
        const built = await buildProject({ project, optimization: "size" });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const artifacts = await readProfileArtifacts(built);
        const answer = libraryGlobalAddress(artifacts, source, declaration, 1, "src/game.blend");
        const main = libraryEntry(artifacts, "src/game.blend::Game.main");

        await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
          const caller = await monitor.readCpuRegisters();
          await stopAt(main);
          expect(await monitor.readMemory(answer, answer)).toEqual(Uint8Array.of(initial));

          const load = await monitor.setAccessTracepoint(answer, "load");
          const store = await monitor.setStoreCheckpoint(answer);
          const answerAccesses = () =>
            monitor.takeCheckpointHits().filter((id) => id === load || id === store);
          try {
            monitor.takeCheckpointHits();
            for (const [ordinal, [value, flags]] of updates.entries()) {
              const stopped = monitor.waitForStop(20_000);
              await monitor.resume();
              await stopped;
              expect(answerAccesses(), `answer accesses at ordinal ${ordinal}`).toEqual([
                load,
                store,
              ]);
              const cpu = await monitor.readCpuRegisters();
              expect(cpu.p & (NZCV_FLAGS | DECIMAL_FLAG), `status at ordinal ${ordinal}`).toBe(
                flags,
              );
              expect(await monitor.readMemory(answer, answer)).toEqual(Uint8Array.of(value));
            }

            // Leave the store checkpoint armed: an extra update must stop before BASIC does.
            await stopAt(BASIC_SYS_RETURN);
            expect(answerAccesses()).toEqual([]);
            const returned = await monitor.readCpuRegisters();
            expect(returned.p & DECIMAL_AND_INTERRUPT_FLAGS).toBe(
              caller.p & DECIMAL_AND_INTERRUPT_FLAGS,
            );
            // The SYS return consumed its two-byte return address, but no other stack space.
            expect(returned.sp).toBe((caller.sp + 2) & 0xff);
          } finally {
            await monitor.deleteCheckpoint(store);
            await monitor.deleteCheckpoint(load);
          }
        });
      });
    },
    180_000,
  );
});
