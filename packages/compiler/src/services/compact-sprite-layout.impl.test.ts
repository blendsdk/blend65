import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import * as layout from "../layout/c64-layout.js";
import { C64_STARTUP_STATE_ID } from "../layout/startup.js";
import { projectDiagnostic } from "../project/diagnostics.js";
import { buildProject } from "./services.js";
import * as observers from "./size-observers.js";
import * as selection from "./size-selection.js";
import type { ServiceFailure } from "./types.js";

/** Force the ordinary layout to put the sprite above the character-ROM window. */
const source = `module Game;
const SPRITES: byte[256] = [; $5A];
function prepare(): void {
${"asm_nop();\n".repeat(1_650)}
}
function main(): void {
  prepare();
  c64.vic.setSpritePointer(0, c64.vic.vicSpriteBlock(&SPRITES));
}`;

describe("optional packed sprite layout", () => {
  it("falls back to the ordinary closed layout when a final observer rejects packing", () => {
    const { checked } = effectFixture(source, "size", false);
    const storage = selection.closeCanonicalStorage(checked);
    if (storage.kind !== "complete") throw new Error("Expected a complete storage closure");

    const inspected: number[] = [];
    const result = selection.closeCanonicalReference(storage.value, true, (packed) => {
      inspected.push(packed.layout.loadRange.end);
      return false;
    });

    expect(inspected).toHaveLength(1);
    expect(inspected[0]).toBeLessThan(0x2000);
    expect(result.kind).toBe("feasible");
    if (result.kind !== "feasible") throw new Error("The ordinary layout must remain feasible");
    expect(result.shared.layout.loadRange.end).toBe(0x20ff);
  });

  it("preserves a terminal packed-only fault even when the ordinary layout is feasible", () => {
    const { checked } = effectFixture(source, "size", false);
    const storage = selection.closeCanonicalStorage(checked);
    if (storage.kind !== "complete") throw new Error("Expected a complete storage closure");

    const fault: ServiceFailure = {
      kind: "failure",
      category: "compiler",
      diagnostics: [
        projectDiagnostic("COMPILER_INCOMPLETE", "Injected packed layout invariant", null),
      ],
    };
    const outcome = selection.closeCanonicalReference(storage.value, true, (packed) => {
      expect(packed.layout.loadRange.end).toBeLessThan(0x2000);
      return { kind: "terminal", failure: fault };
    });

    expect(outcome).toEqual({ kind: "failure", failure: fault });
  });

  it("publishes no new generation after a packed-only observer invariant", async () => {
    const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "packed-invariant-"));
    try {
      await mkdir(join(root, "src"));
      await writeFile(join(root, "src", "game.blend"), source);
      const project = join(root, "blend65.json");
      await writeFile(
        project,
        JSON.stringify({
          schemaVersion: 1,
          name: "packed-invariant",
          sourceRoot: "src",
          entry: "Game",
          target: "c64-pal-prg-kernal-6581",
          assetPaths: [],
          outDir: "out",
          optimization: "size",
        }),
      );
      const first = await buildProject({ project });
      if (first.kind !== "success") throw new Error(JSON.stringify(first.diagnostics));
      const generations = dirname(first.generation.directory);
      const entries = (await readdir(generations)).sort();
      const primary = join(first.generation.directory, first.generation.primaryArtifact);
      const originalBytes = await readFile(primary);
      const validate = observers.validateSizeObservers;
      const inject = vi.spyOn(observers, "validateSizeObservers").mockImplementation((input) =>
        input.candidate.shared.layout.loadRange.end <= input.checked.profile.machine.characterRomEnd
          ? {
              kind: "error",
              reason: "Injected packed observer invariant",
              source: null,
              objectId: null,
            }
          : validate(input),
      );
      try {
        const second = await buildProject({ project });
        expect(second).toMatchObject({
          kind: "failure",
          category: "compiler",
          diagnostics: [expect.objectContaining({ code: "COMPILER_INCOMPLETE" })],
        });
        expect(inject).toHaveBeenCalled();
        expect((await readdir(generations)).sort()).toEqual(entries);
        expect(await readFile(primary)).toEqual(originalBytes);
      } finally {
        inject.mockRestore();
      }
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }, 30_000);

  it("keeps loaded restore code in the feasible earlier sprite candidate", async () => {
    const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "sprite-incumbent-"));
    // Observe the actual candidate returned after layout and observer validation.
    // The public build still runs normal selection and publishes its own winner.
    const trial = vi.spyOn(selection, "tryEarlierSpriteCandidate");
    try {
      const example = new URL("../../../../examples/ledge-room/", import.meta.url);
      await mkdir(join(root, "src"));
      await copyFile(new URL("src/room.blend", example), join(root, "src", "room.blend"));
      const project = join(root, "blend65.json");
      await copyFile(new URL("blend65.json", example), project);
      const built = await buildProject({ project, optimization: "size" });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));

      const candidates = trial.mock.results.flatMap((result) =>
        result.type === "return" && result.value?.kind === "complete" ? [result.value.value] : [],
      );
      expect(candidates).toHaveLength(1);
      const incumbent = candidates[0]!;
      const { program, loadRange } = incumbent.shared.layout;
      const restore = program.startup.blocks.find(({ label }) => label === "startup.restore");
      if (restore?.origin === undefined)
        throw new Error("The feasible candidate did not place restore code");

      const restoreBytes = restore.instructions.reduce((bytes, { cost }) => bytes + cost.bytes, 0);
      expect(restoreBytes).toBeGreaterThan(0);
      expect(restore.origin).toBeGreaterThanOrEqual(loadRange.start);
      expect(restore.origin + restoreBytes - 1).toBeLessThanOrEqual(loadRange.end);
      expect(incumbent.cost.programBytes).toBe(loadRange.end - loadRange.start + 1);
    } finally {
      trial.mockRestore();
      await rm(root, { force: true, recursive: true });
    }
  }, 120_000);

  it.each([
    {
      fault: "an earlier-placement startup invariant",
      matches: (input: layout.C64LayoutInput, earlier: number) =>
        input.spriteReservation?.start === earlier,
    },
    {
      fault: "a dead-restore trial startup invariant",
      matches: (input: layout.C64LayoutInput) =>
        input.program.c64Startup?.restoreRequired === false,
    },
  ])(
    "publishes no new generation after $fault",
    async ({ matches }) => {
      const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "sprite-startup-"));
      try {
        const example = new URL("../../../../examples/ledge-room/", import.meta.url);
        await mkdir(join(root, "src"));
        await copyFile(new URL("src/room.blend", example), join(root, "src", "room.blend"));
        const project = join(root, "blend65.json");
        await copyFile(new URL("blend65.json", example), project);
        const close = layout.layoutC64Program;
        // The size of the program decides which address the earlier placement tries: the lowest
        // one a layout with the full restore is asked for.
        const tried: number[] = [];
        const observe = vi.spyOn(layout, "layoutC64Program").mockImplementation((input) => {
          if (input.spriteReservation && input.program.c64Startup?.restoreRequired !== false)
            tried.push(input.spriteReservation.start);
          return close(input);
        });
        const first = await buildProject({ project, optimization: "size" });
        observe.mockRestore();
        if (first.kind !== "success") throw new Error(JSON.stringify(first.diagnostics));
        expect(new Set(tried).size).toBeGreaterThan(1);
        const earlier = Math.min(...tried);
        const generations = dirname(first.generation.directory);
        const entries = (await readdir(generations)).sort();
        const primary = join(first.generation.directory, first.generation.primaryArtifact);
        const originalBytes = await readFile(primary);
        let faultInjected = false;
        const inject = vi.spyOn(layout, "layoutC64Program").mockImplementation((input) => {
          // The ordinary full-restore layouts still pass. Only the matching
          // optional trial reports an invalid generated startup save object.
          if (!matches(input, earlier)) return close(input);
          faultInjected = true;
          return { kind: "error", reason: "invalid-data", objectId: C64_STARTUP_STATE_ID };
        });
        try {
          const second = await buildProject({ project, optimization: "size" });
          expect(faultInjected).toBe(true);
          expect(second).toMatchObject({
            kind: "failure",
            category: "compiler",
            diagnostics: [expect.objectContaining({ code: "COMPILER_LAYOUT" })],
          });
          expect((await readdir(generations)).sort()).toEqual(entries);
          expect(await readFile(primary)).toEqual(originalBytes);
        } finally {
          inject.mockRestore();
        }
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    },
    120_000,
  );
});
