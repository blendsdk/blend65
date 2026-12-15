import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildProject } from "./services.js";
import * as observers from "./size-observers.js";

/** Two independent routines whose fill loops give the size build a real improvement. */
const source = `module Game;
place(at: $C100) let left: byte[8];
place(at: $C110) let right: byte[8];
export function clean(): void {
  for (let i: word = 0; i < 8; i += 1) { left[i] = 7; }
}
export function other(): void {
  for (let j: word = 0; j < 8; j += 1) { right[j] = 9; }
}
function main(): void {
  clean(); other(); clean(); other(); poke($C2FF, 1);
}`;

/** Write a size-mode project in its own scratch directory. */
async function sizeProject(root: string): Promise<string> {
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src", "game.blend"), source);
  const project = join(root, "blend65.json");
  await writeFile(
    project,
    JSON.stringify({
      schemaVersion: 1,
      name: "refusal-split",
      sourceRoot: "src",
      entry: "Game",
      target: "c64-pal-prg-kernal-6581",
      assetPaths: [],
      outDir: "out",
      optimization: "size",
    }),
  );
  return project;
}

/** The whole-program selection recorded in a published generation's cost evidence. */
async function selectedCandidate(directory: string): Promise<string> {
  const costs = JSON.parse(await readFile(join(directory, ".costs.json"), "utf8")) as {
    readonly decisions: readonly { readonly selectedCandidateId?: string }[];
  };
  const selected = costs.decisions[0]?.selectedCandidateId;
  if (selected === undefined) throw new Error("Expected a whole-program size decision");
  return selected;
}

// An ordinary proof refusal only switches that choice off; an internal invariant
// failure stops the build and publishes nothing.
describe("observer refusal versus internal failure", () => {
  it("should fail the build and publish nothing when an observer reports an internal invariant", async () => {
    const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "refusal-split-"));
    try {
      const project = await sizeProject(root);
      const first = await buildProject({ project });
      if (first.kind !== "success") throw new Error(JSON.stringify(first.diagnostics));
      expect(await selectedCandidate(first.generation.directory)).not.toContain("canonical");
      const generations = dirname(first.generation.directory);
      const entries = (await readdir(generations)).sort();
      const primary = join(first.generation.directory, first.generation.primaryArtifact);
      const originalBytes = await readFile(primary);
      const validate = observers.validateSizeObservers;
      // Only a real candidate reports the invariant; the canonical self-check stays genuine,
      // so the failure can come only from the candidate path.
      const inject = vi.spyOn(observers, "validateSizeObservers").mockImplementation((input) =>
        input.candidate.shared === input.reference.shared
          ? validate(input)
          : {
              kind: "error",
              reason: "Injected observer invariant",
              source: null,
              objectId: null,
            },
      );
      try {
        const second = await buildProject({ project });
        expect(inject).toHaveBeenCalled();
        expect(second).toMatchObject({
          kind: "failure",
          category: "compiler",
          diagnostics: [expect.objectContaining({ code: "COMPILER_INCOMPLETE" })],
        });
        expect((await readdir(generations)).sort()).toEqual(entries);
        expect(await readFile(primary)).toEqual(originalBytes);
      } finally {
        inject.mockRestore();
      }
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }, 60_000);

  it("should publish the canonical build when an observer refuses every candidate", async () => {
    const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "refusal-split-"));
    const validate = observers.validateSizeObservers;
    // The published canonical build is checked against itself and must stay
    // provable, so only real candidates are refused.
    const inject = vi
      .spyOn(observers, "validateSizeObservers")
      .mockImplementation((input) =>
        input.candidate.shared === input.reference.shared
          ? validate(input)
          : { kind: "rejected", reason: "Injected ordinary refusal", source: null, objectId: null },
      );
    try {
      const project = await sizeProject(root);
      const built = await buildProject({ project });
      expect(inject).toHaveBeenCalled();
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      expect(await selectedCandidate(built.generation.directory)).toContain("canonical");
    } finally {
      inject.mockRestore();
      await rm(root, { force: true, recursive: true });
    }
  }, 60_000);
});
