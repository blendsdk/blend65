import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { withProfileProject } from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const BASIC_SYS_RETURN = 0xe147;
const LOOP_FIRST = [0xc100, 17] as const;
const LOOP_SECOND = [0xc101, 34] as const;
const AFTER_LOOP = [0xc102, 51] as const;

const cases = [
  {
    label: "repeats the closed loop without executing the call after it",
    exits: false,
    writes: [LOOP_FIRST, LOOP_SECOND, LOOP_FIRST, LOOP_SECOND, LOOP_FIRST],
  },
  {
    label: "executes the same call after a reached break and returns to BASIC",
    exits: true,
    writes: [LOOP_FIRST, LOOP_SECOND, AFTER_LOOP],
  },
] as const;

describe.sequential("Loop continuations on the C64", () => {
  it.each(cases)(
    "$label",
    async ({ exits, writes }) => {
      const source = `module Game;
function afterLoop(): void { poke($C102, 51); }
function main(): void {
  while (true) {
    poke($C100, 17);
    poke($C101, 34);
${exits ? "    break;\n" : ""}  }
  afterLoop();
}
`;
      await withProfileProject(source, PROFILE, async (project) => {
        const built = await buildProject({ project, optimization: "none" });
        if (built.kind !== "success") {
          throw new Error(`Build refused a legal program: ${JSON.stringify(built.diagnostics)}`);
        }

        const prg = join(built.generation.directory, built.generation.primaryArtifact);
        const runtime = await startVice(prg, 100_000_000, PROFILE, false, false);
        if ("kind" in runtime) throw new Error(`VICE observation is Unknown: ${runtime.reason}`);
        const { monitor } = runtime;
        try {
          const checkpoints = new Map<number, number>();
          for (const [address] of [LOOP_FIRST, LOOP_SECOND, AFTER_LOOP]) {
            checkpoints.set(address, await monitor.setStoreCheckpoint(address));
          }
          const writeIds = new Set(checkpoints.values());
          const takeWrites = () => monitor.takeCheckpointHits().filter((id) => writeIds.has(id));
          takeWrites();

          // All three stores can stop execution. Reaching the third iteration
          // in order rules out the suffix store between the first two iterations
          // and on the way into the third.
          for (const [ordinal, [address, value]] of writes.entries()) {
            const stopped = monitor.waitForStop(20_000);
            await monitor.resume();
            await stopped;
            expect(takeWrites(), `write ${ordinal + 1} at $${address.toString(16)}`).toEqual([
              checkpoints.get(address),
            ]);
            expect(await monitor.readMemory(address, address)).toEqual(Uint8Array.of(value));
          }

          if (exits) {
            // Leave all store checkpoints armed so an extra write cannot be
            // mistaken for a normal return to the BASIC caller.
            await monitor.setExecuteCheckpoint(BASIC_SYS_RETURN);
            const stopped = monitor.waitForStop(20_000);
            await monitor.resume();
            expect(await stopped).toBe(BASIC_SYS_RETURN);
            expect(takeWrites()).toEqual([]);
          }
        } finally {
          await stopVice(runtime);
        }
      });
    },
    180_000,
  );
});
