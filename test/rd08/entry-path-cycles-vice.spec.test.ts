import { createHash } from "node:crypto";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import {
  libraryEntry,
  libraryGlobalAddress,
  withLibraryVice,
} from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const ROWS = "let rows: byte[8] = [;0];";
const SOURCE = [
  "module Game;",
  "",
  ROWS,
  "function work(): void {",
  "  for (let i: word = 0; i < 8; i += 1) { rows[i] = 7; }",
  "}",
  "function main(): void { work(); }",
].join("\n");

it.each(["none", "size", "balanced", "speed"] as const)(
  "stores each row once in order and balances the SYS return in %s",
  async (optimization) => {
    await withProfileProject(SOURCE, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization });
      if (built.kind !== "success")
        throw new Error(`Counted program did not build in ${optimization}`);
      const artifacts = await readProfileArtifacts(built);
      const original = optimization === "none" || optimization === "balanced";
      expect(artifacts.prg.length).toBe(original ? 200 : 121);
      expect(createHash("sha256").update(artifacts.prg).digest("hex")).toBe(
        original
          ? "8ea30defbde5eb37b348ac60fc973115a7337f828e87bed5474eedff0c7728e8"
          : "b999e23164591e3f09d9a5f63225ac8fc77755bc6e8e45ffaefabb588e31d1c3",
      );
      const rows = libraryGlobalAddress(artifacts, SOURCE, ROWS, 8, "src/game.blend");
      const work = libraryEntry(artifacts, "src/game.blend::Game.work");
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        const entry = await monitor.readCpuRegisters();
        await stopAt(work);
        expect([...(await monitor.readMemory(rows, rows + 7))]).toEqual(Array(8).fill(0));
        // Begin after initialization. Keep watching through the return so a late duplicate fails too.
        const stores: number[] = [];
        for (let i = 0; i < 8; i++)
          stores.push(await monitor.setAccessTracepoint(rows + i, "store"));
        monitor.takeCheckpointHits();
        await stopAt(0xe147);
        const hits = monitor.takeCheckpointHits().filter((id) => stores.includes(id));
        expect(hits).toEqual(stores);
        // With exactly one store per address the final bytes also prove every stored value.
        expect([...(await monitor.readMemory(rows, rows + 7))]).toEqual(Array(8).fill(7));
        expect((await monitor.readCpuRegisters()).sp).toBe((entry.sp + 2) & 0xff);
      });
    });
  },
  60_000,
);
