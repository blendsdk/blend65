import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { withProfileProject } from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const BASES = [0x4801, 0x4a03] as const;
const LENGTH = 300;
const SELECTOR = 0xc000;
const READY = 0xc001;
const DONE = 0xc002;
const SETTLED = 0xc003;
const TAKEN_BRANCH = 0xc004;

const SOURCE = `module Game;
place(at: $4801) let left: byte[300];
place(at: $4A03) let right: byte[300];

function clear(values: byte[300]): void {
  for (let index: word = 0; index < 300; index += 1) {
    values[index] = 0;
  }
}

function main(): void {
  poke($C001, 1);
  if (peek($C000) == 0) {
    clear(left);
    poke($C004, 1);
  } else {
    clear(right);
    poke($C004, 2);
  }
  poke($C002, 1);
  while (peek($C000) != 2) {}
  poke($C003, 1);
}`;

/** Stop on a specific fixture milestone, not on an unrelated monitor stop. */
async function runToStore(monitor: ViceMonitor, address: number): Promise<void> {
  const checkpoint = await monitor.setStoreCheckpoint(address);
  try {
    await Promise.all([monitor.waitForStop(), monitor.resume()]);
    expect(monitor.takeCheckpointHits(), `Store at $${address.toString(16)}`).toEqual([checkpoint]);
  } finally {
    await monitor.deleteCheckpoint(checkpoint);
  }
}

it("clears only the live-selected caller buffer across the full word-index range", async () => {
  await withProfileProject(SOURCE, PROFILE, async (project) => {
    const built = await buildProject({
      project,
      optimization: "none",
      boundsCheck: false,
      divisionZeroCheck: false,
    });
    if (built.kind !== "success") {
      throw new Error(`Public ACME build failed: ${JSON.stringify(built.diagnostics)}`);
    }
    const prg = join(built.generation.directory, built.generation.primaryArtifact);
    // Launch one machine at a time; each branch starts with its own untouched buffers.
    for (const selection of [0, 1]) {
      const started = await startVice(prg, 100_000_000, PROFILE);
      if ("kind" in started) throw new Error(`VICE qualification is Unknown: ${started.reason}`);
      const { monitor } = started;
      try {
        await runToStore(monitor, READY);
        const buffers = BASES.map((base, side) => {
          const seeded = new Uint8Array(LENGTH + 2);
          seeded[0] = 0xa1 + side;
          seeded[LENGTH + 1] = 0xb1 + side;
          for (let i = 0; i < LENGTH; i++) seeded[i + 1] = 1 + ((i * 13 + side * 71) % 255);
          const expected = seeded.slice();
          if (selection === side) expected.fill(0, 1, LENGTH + 1);
          return { base, seeded, expected };
        });
        for (const { base, seeded } of buffers) await monitor.writeMemory(base - 1, seeded);
        await monitor.writeMemory(TAKEN_BRANCH, Uint8Array.of(0));
        await monitor.writeMemory(SELECTOR, Uint8Array.of(selection));
        await runToStore(monitor, DONE);

        /** Check all ordinals, including 256–299, and both adjacent bytes on each buffer. */
        async function expectBuffers(phase: string): Promise<void> {
          expect(await monitor.readMemory(TAKEN_BRANCH, TAKEN_BRANCH), phase).toEqual(
            Uint8Array.of(selection + 1),
          );
          for (const { base, expected } of buffers) {
            expect(
              await monitor.readMemory(base - 1, base + LENGTH),
              `${phase}: selection ${selection}, buffer $${base.toString(16)} with sentinels`,
            ).toEqual(expected);
          }
        }

        await expectBuffers("after clear returns");
        // Release the wait after the first observation, then check the same memory again.
        await monitor.writeMemory(SELECTOR, Uint8Array.of(2));
        await runToStore(monitor, SETTLED);
        await expectBuffers("after the caller resumes");
      } finally {
        await stopVice(started);
      }
    }
  });
}, 120_000);
