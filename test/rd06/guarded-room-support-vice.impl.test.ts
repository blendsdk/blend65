import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { labels } from "../rd05/boing-ball-fixture.js";
import { profileRecords, readProfileArtifacts } from "../rd05/profile-fixture.js";

/** Continue to the next owned execution checkpoint and report every hit. */
async function advance(monitor: ViceMonitor) {
  monitor.takeCheckpointHits();
  const stopped = monitor.waitForStop();
  await monitor.resume();
  await stopped;
  return monitor.takeCheckpointHits();
}

it("guards support on fresh fire without changing which column supports the jump", async () => {
  const example = new URL("../../examples/ledge-room/", import.meta.url);
  const scratch = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "guarded-support-"));
  try {
    await mkdir(join(scratch, "src"));
    const project = join(scratch, "blend65.json");
    await copyFile(new URL("blend65.json", example), project);
    await copyFile(new URL("src/room.blend", example), join(scratch, "src", "room.blend"));
    const build = await buildProject({ project, optimization: "size" });
    if (build.kind !== "success") throw new Error(JSON.stringify(build.diagnostics));
    const artifacts = await readProfileArtifacts(build);
    expect(profileRecords(artifacts.costs.decisions)[0]?.selectedCandidateId).toMatch(
      /:private-byte-arguments:guarded-support:sprite-between-bodies(?::known-values)?$/u,
    );
    const symbols = labels(artifacts.labels);
    const address = (name: string) => {
      const bare = new RegExp(`^b65_Room_${name}_[0-9a-f]+$`, "u");
      const hits = [...symbols].filter(([key]) => bare.test(key));
      expect(hits, name).toHaveLength(1);
      return hits[0]![1];
    };

    const started = await startVice(
      join(build.generation.directory, build.generation.primaryArtifact),
    );
    if ("kind" in started) throw new Error(started.reason);
    try {
      const { monitor } = started;
      const fields = ["playerColumn", "feet", "jumpSteps", "previousFire"].map(address);
      const frame = await monitor.setExecuteCheckpoint(address("playFrame"));
      expect(await advance(monitor)).toContain(frame);
      const floor = await monitor.setExecuteCheckpoint(address("floorAt"));
      const publication = await monitor.setExecuteCheckpoint(address("publishActors"));
      // The four seeded bytes and resulting bytes are column, feet, jump
      // steps and previous fire. Input encodes pulled-low joystick lines.
      for (const [caseName, before, input, after, floors] of [
        ["off the ledge with fresh fire", [11, 17, 0, 0], 0x0b, [10, 16, 3, 1], 1],
        ["onto the ledge with fresh fire", [10, 17, 0, 0], 0x07, [11, 17, 0, 1], 2],
        ["held fire", [11, 17, 0, 1], 0x0f, [11, 17, 0, 1], 1],
        ["already rising", [11, 17, 2, 0], 0x0f, [11, 16, 1, 1], 0],
        ["fire released", [11, 17, 0, 1], 0x1f, [11, 17, 0, 0], 1],
      ] as const) {
        for (const [index, at] of fields.entries())
          await monitor.writeMemory(at, Uint8Array.of(before[index]!));
        await monitor.setJoystick2(input);
        let calls = 0;
        let finished = false;
        for (let stop = 0; stop < 3; stop += 1) {
          const hits = await advance(monitor);
          if (hits.includes(publication)) {
            finished = true;
            break;
          }
          expect(hits, caseName).toContain(floor);
          calls += 1;
        }
        expect(finished, caseName).toBe(true);
        expect(calls, caseName).toBe(floors);
        const state = [];
        for (const at of fields) state.push((await monitor.readMemory(at, at))[0]);
        expect(state, caseName).toEqual(after);
        expect(await advance(monitor), caseName).toContain(frame);
      }
    } finally {
      await stopVice(started);
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 180_000);
