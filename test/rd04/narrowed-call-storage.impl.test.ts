import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { withLibraryVice } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const INPUT = 0xc000;
const OUTPUT = 0xc100;
const DONE = 0xc1fe;
const SEEDS = Uint8Array.of(0x5a, 0x33, 0x81, 0x0f);

/**
 * Values that die at a call still occupy their homes while that call runs.
 * An argument temporary is read while later arguments are being marshalled
 * into the callee's parameters, and a caller-owned aggregate result is written
 * by the callee through a pointer. Either home overlaying the callee's frame
 * would deliver the wrong bytes, so each case reads distinct seeded inputs.
 */
const SOURCE = `module Game;
struct Pair { x: byte; y: byte; }

function makePair(): Pair {
  let t: byte = peek($C002) + 1;
  let u: byte = peek($C003) + 2;
  return { x: t, y: u };
}

function consume(p: Pair): void {
  poke($C104, p.x);
  poke($C105, p.y);
}

function sink(a: byte, b: byte): void {
  poke($C100, a);
  poke($C101, b);
}

function both(a: byte, b: byte): void {
  poke($C102, a);
  poke($C103, b);
}

function main(): void {
  sink(17, peek($C000));
  both(peek($C000) + 1, peek($C001) + 2);
  consume(makePair());
  poke($C1FE, 1);
}`;

it.sequential.each(["none", "size"] as const)(
  "keeps argument and aggregate-result homes apart from the callee frame with %s optimization",
  async (optimization) => {
    await withProfileProject(SOURCE, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      await withLibraryVice(built, artifacts, PROFILE, async (monitor) => {
        await monitor.writeMemory(INPUT, SEEDS);
        await monitor.writeMemory(OUTPUT, new Uint8Array(6).fill(0xa5));
        await monitor.writeMemory(DONE, Uint8Array.of(0));
        const done = await monitor.setStoreCheckpoint(DONE);
        await Promise.all([monitor.waitForStop(), monitor.resume()]);
        expect(monitor.takeCheckpointHits().at(-1)).toBe(done);
        expect([...(await monitor.readMemory(OUTPUT, OUTPUT + 5))]).toEqual([
          17,
          SEEDS[0]!,
          (SEEDS[0]! + 1) & 255,
          (SEEDS[1]! + 2) & 255,
          (SEEDS[2]! + 1) & 255,
          (SEEDS[3]! + 2) & 255,
        ]);
      });
    });
  },
  120_000,
);
