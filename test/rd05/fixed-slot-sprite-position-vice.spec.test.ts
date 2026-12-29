import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { readProfileArtifacts, withProfileProject } from "./profile-fixture.js";

const profile = "c64-pal-prg-kernal-6581";

/** Force both ninth-bit outcomes through one statically known sprite slot. */
const source = (slot: number, xPort: string, yPort: string) => `module Game;
function main(): void {
  poke($D010, $A5);
  pokew($C100, $0134);
  poke($C102, $56);
  poke($C103, 42);
  if (peek($C103) >= 42) {
    c64.vic.setSpritePosition(${slot}, peekw($C100), peek($C102));
  }
  poke($C300, peek($${xPort}));
  poke($C301, peek($${yPort}));
  poke($C302, peek($D010));
  pokew($C100, $0078);
  poke($C102, $9A);
  c64.vic.setSpritePosition(${slot}, peekw($C100), peek($C102));
  poke($C303, peek($${xPort}));
  poke($C304, peek($${yPort}));
  poke($C305, peek($D010));
}`;

describe.sequential("fixed sprite slot with live C64 coordinates", () => {
  it.each([
    { slot: 0, xPort: "d000", yPort: "d001", set: 0xa5, clear: 0xa4 },
    { slot: 1, xPort: "d002", yPort: "d003", set: 0xa7, clear: 0xa5 },
    { slot: 7, xPort: "d00e", yPort: "d00f", set: 0xa5, clear: 0x25 },
  ])("uses direct stores and replaces only ninth X bit for slot $slot", async (row) => {
    await withProfileProject(source(row.slot, row.xPort, row.yPort), profile, async (project) => {
      const build = await buildProject({ project, optimization: "size" });
      if (build.kind !== "success") throw new Error(JSON.stringify(build.diagnostics));
      const { assembly } = await readProfileArtifacts(build);
      const main = assembly.split('; routine "Game.main"')[1]!.split("\nb65_startup_block")[0]!;
      // Each coordinate goes straight to its register, from A, X or Y.
      expect(
        main.match(new RegExp(`^\\s+st[axy](?:\\+\\d+)? \\$${row.xPort}\\s*$`, "gimu")),
      ).toHaveLength(2);
      expect(
        main.match(new RegExp(`^\\s+st[axy](?:\\+\\d+)? \\$${row.yPort}\\s*$`, "gimu")),
      ).toHaveLength(2);
      expect(main).not.toMatch(/^\s+sta(?:\+\d+)? \$d00[01],x\s*$/imu);
      expect(main.match(/^\s+lda(?:\+\d+)? \$d010\s*$/gimu)).toHaveLength(4);
      expect(main.match(/^\s+sta(?:\+\d+)? \$d010\s*$/gimu)).toHaveLength(3);
      expect(assembly).not.toContain("b65_compiler_c64_sprite_bit_selection");
      expect(assembly).not.toContain("b65_compiler_c64_sprite_bit_clear");

      const prg = join(build.generation.directory, build.generation.primaryArtifact);
      const started = await startVice(prg, 100_000_000, profile);
      if ("kind" in started) throw new Error(started.reason);
      try {
        const { monitor } = started;
        const basicReturn = 0xe147;
        await monitor.setExecuteCheckpoint(basicReturn);
        const statusPoint = await monitor.setStoreCheckpoint(0xc300);
        let stopped = monitor.waitForStop(30_000);
        await monitor.resume();
        await stopped;
        // The preceding comparison can set carry; the sprite update clears it.
        expect(monitor.takeCheckpointHits()).toContain(statusPoint);
        expect((await monitor.readCpuRegisters()).p & 1).toBe(0);
        await monitor.deleteCheckpoint(statusPoint);
        stopped = monitor.waitForStop(30_000);
        await monitor.resume();
        expect(await stopped).toBe(basicReturn);
        expect(await monitor.readMemory(0xc300, 0xc305)).toEqual(
          Uint8Array.of(0x34, 0x56, row.set, 0x78, 0x9a, row.clear),
        );
      } finally {
        await stopVice(started);
      }
    });
  });
});
