import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import {
  libraryBytes,
  libraryEntry,
  libraryGlobalAddress,
  libraryStartup,
  withLibraryVice,
} from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const SOURCE =
  "module Game;let data:byte[8]=[;0];let seed:byte=1;let other:byte=3;let answer:byte=0;function work():byte{for(let i:word=0;i<8;i+=1){data[i]=byte(i);}if(other==0&&seed>=5){return 0;}if(seed==0){if(other>=5){return 0;}}else if(other!=0){return 2;}if(seed>=5){return 0;}return 2;}function main():void{answer=work();}";

// Distances from the start of work, so moving the whole routine changes nothing here.
const PROVED_EDGE_OFFSET = 0x5c;
const SHARED_COMPARISON_OFFSET = 0x2c;
const CASES = [
  { seed: 0, other: 3, answer: 2 },
  { seed: 0, other: 5, answer: 0 },
  { seed: 7, other: 0, answer: 0 },
  { seed: 4, other: 0, answer: 2 },
  { seed: 7, other: 1, answer: 2 },
] as const;

/** Follow the ordinary JSR continuation without relying on a generated caller label. */
async function expectOrdinaryReturn(
  monitor: ViceMonitor,
  stopAt: (address: number) => Promise<void>,
): Promise<void> {
  const { sp } = await monitor.readCpuRegisters();
  const lowAddress = 0x0100 + ((sp + 1) & 0xff);
  const highAddress = 0x0100 + ((sp + 2) & 0xff);
  const [low] = await monitor.readMemory(lowAddress, lowAddress);
  const [high] = await monitor.readMemory(highAddress, highAddress);
  if (low === undefined || high === undefined) throw new Error("Missing stacked return address");

  // JSR saves the address one byte before the instruction where RTS resumes.
  const continuation = ((low | (high << 8)) + 1) & 0xffff;
  await stopAt(continuation);
  expect(await monitor.readCpuRegisters()).toMatchObject({ a: 2, sp: (sp + 2) & 0xff });
}

/** Run fresh machines against the same public build, one case at a time. */
async function observe(
  optimization: "none" | "balanced" | "speed" | "size",
  cases: readonly (typeof CASES)[number][],
): Promise<void> {
  await withProfileProject(SOURCE, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const artifacts = await readProfileArtifacts(built);
    const main = libraryEntry(artifacts, "src/game.blend::Game.main");
    const work = libraryEntry(artifacts, "src/game.blend::Game.work");
    const provedEdge = work + PROVED_EDGE_OFFSET;
    const sharedComparison = work + SHARED_COMPARISON_OFFSET;
    const restore = libraryStartup(artifacts, "startup.restore");
    const sourcePath = "src/game.blend";
    const data = libraryGlobalAddress(artifacts, SOURCE, "let data:byte[8]=[;0];", 8, sourcePath);
    const seedAddress = libraryGlobalAddress(artifacts, SOURCE, "let seed:byte=1;", 1, sourcePath);
    const otherAddress = libraryGlobalAddress(
      artifacts,
      SOURCE,
      "let other:byte=3;",
      1,
      sourcePath,
    );
    const answerAddress = libraryGlobalAddress(
      artifacts,
      SOURCE,
      "let answer:byte=0;",
      1,
      sourcePath,
    );

    if (optimization === "size") {
      // Decode the placed window before setting its checkpoint. The original
      // absolute JMP and the direct return must both pass the behavior test.
      const edge = libraryBytes(artifacts, provedEdge, 3);
      if (edge[0] !== 0x4c) expect(edge).toEqual([0xa9, 0x02, 0x60]);
    }

    for (const { seed, other, answer } of cases) {
      const context = `${optimization}: seed=${seed}, other=${other}`;
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        await stopAt(main);
        await monitor.writeMemory(seedAddress, Uint8Array.of(seed));
        await monitor.writeMemory(otherAddress, Uint8Array.of(other));
        // A non-result marker makes even an expected zero prove main stored the return.
        await monitor.writeMemory(answerAddress, Uint8Array.of(0xff));

        const placed = optimization === "size";
        const qualifies = seed === 0 && other < 5;
        // If another path enters the proved edge, the next expected stop fails.
        const forbiddenEdge =
          placed && !qualifies ? await monitor.setExecuteCheckpoint(provedEdge) : undefined;
        try {
          if (placed && qualifies) {
            await stopAt(provedEdge);
            await expectOrdinaryReturn(monitor, stopAt);
          }
          if (placed && seed === 4 && other === 0) await stopAt(sharedComparison);

          await stopAt(restore);
          const ordinals = await monitor.readMemory(data, data + 7);
          const storedAnswer = await monitor.readMemory(answerAddress, answerAddress);
          expect([...ordinals], context).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
          expect([...storedAnswer], context).toEqual([answer]);
        } finally {
          if (forbiddenEdge !== undefined) await monitor.deleteCheckpoint(forbiddenEdge);
        }
      });
    }
  });
}

describe.sequential("predicate-proved byte return on PAL/6581", () => {
  it("preserves the loop and all return paths, including the shared comparison", async () => {
    await observe("size", CASES);
  }, 180_000);

  it.each(["none", "balanced", "speed"] as const)(
    "preserves the same caller-visible result in %s without assuming the size layout",
    async (optimization) => {
      await observe(optimization, [CASES[0]]);
    },
    90_000,
  );
});
