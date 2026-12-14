import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { profileSpan, withProfileProject } from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const WIDENED_PRODUCT = "word(peek($C004)) * 320";
const SIGNED_PRODUCT = "320 * sword(peekw($C006))";
const STAGED_PRODUCT = "peekw($C008) * 320";
const SOURCE = `module Game;
function combine(first: word, second: word): word { return first ^ second; }
function main(): void {
    poke($C000, 1);
    let widened: word = ${WIDENED_PRODUCT};
    let signed: sword = ${SIGNED_PRODUCT};
    pokew($C010, widened);
    pokew($C012, word(signed));
    pokew($C014, combine(${STAGED_PRODUCT}, peekw($C00A)));
    poke($C001, 1);
}`;

it("preserves widened and signed products across later volatile operations and call staging", async () => {
  await withProfileProject(SOURCE, PROFILE, async (project) => {
    const built = await buildProject({ project });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const warnings = built.diagnostics.filter(({ code }) => code === "W10172");
    expect(warnings).toHaveLength(3);
    for (const expression of [WIDENED_PRODUCT, SIGNED_PRODUCT, STAGED_PRODUCT]) {
      expect(warnings).toContainEqual(
        expect.objectContaining({
          primarySpan: profileSpan(SOURCE, expression),
          severity: "warning",
          message: expect.stringMatching(
            /^Multiply by 320 uses a shift-and-add sequence of about [1-9]\d* cycles/u,
          ),
        }),
      );
    }

    const prg = join(built.generation.directory, built.generation.primaryArtifact);
    const runtime = await startVice(prg, 100_000_000, PROFILE);
    if ("kind" in runtime) throw new Error(runtime.reason);
    const { monitor } = runtime;
    try {
      const ready = await monitor.setStoreCheckpoint(0xc000);
      const done = await monitor.setStoreCheckpoint(0xc001);
      await Promise.all([monitor.waitForStop(), monitor.resume()]);
      expect(monitor.takeCheckpointHits()).toEqual([ready]);
      await monitor.writeMemory(
        0xc004,
        Uint8Array.of(0xff, 0xab, 0xfd, 0xff, 0x03, 0x02, 0x34, 0x12),
      );
      const reads = [];
      for (const address of [0xc004, 0xc006, 0xc007, 0xc008, 0xc009, 0xc00a, 0xc00b]) {
        reads.push(await monitor.setAccessTracepoint(address, "load"));
      }

      await Promise.all([monitor.waitForStop(), monitor.resume()]);
      expect(monitor.takeCheckpointHits()).toEqual([...reads, done]);
      const expected = [
        (0xff * 320) & 0xffff,
        (-3 * 320) & 0xffff,
        ((0x0203 * 320) & 0xffff) ^ 0x1234,
      ];
      expect(await monitor.readMemory(0xc010, 0xc015)).toEqual(
        Uint8Array.from(expected.flatMap((word) => [word & 0xff, word >>> 8])),
      );
    } finally {
      await stopVice(runtime);
    }
  });
}, 60_000);
