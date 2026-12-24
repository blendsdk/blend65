import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { buildProject } from "./services.js";

/**
 * A nested counter that starts from the outer one, `j = i + 1`, is computed
 * into a temporary and then copied into `j`. Computing it straight into `j`
 * would save the copy, but the loop proofs find `j`'s first value by the store
 * the source wrote: hiding that store refused every loop rewrite of the
 * program and left the whole build on the canonical reference, ten bytes
 * larger. The counter keeps its store, and the loop rewrites stay available.
 */
const SOURCE = `module Game;
let data: byte[8] = [;0];
function main(): void {
  for (let i: word = 0; i < 8; i += 1) {
    for (let j: word = i + 1; j < 8; j += 1) {
      data[j] = byte(i);
    }
  }
}`;

/** One candidate of the size decision: its identity and refusal details, if any. */
interface Candidate {
  readonly id: string;
  readonly feasibility: {
    readonly kind: string;
    readonly vector?: { readonly programBytes: number };
    readonly reasons?: readonly { readonly detail: string }[];
  };
}

let selected = "";
let candidates: readonly Candidate[] = [];
let bytes = 0;

beforeAll(async () => {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "loop-counter-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), SOURCE);
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "loop-counter",
        sourceRoot: "src",
        entry: "Game",
        target: "c64-pal-prg-kernal-6581",
        assetPaths: [],
        outDir: "out",
        optimization: "none",
      }),
    );
    const built = await buildProject({ project, optimization: "size" });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const directory = built.generation.directory;
    const costs = JSON.parse(await readFile(join(directory, ".costs.json"), "utf8")) as {
      readonly decisions: readonly {
        readonly selectedCandidateId: string;
        readonly candidates: readonly Candidate[];
      }[];
    };
    selected = costs.decisions[0]!.selectedCandidateId;
    candidates = costs.decisions[0]!.candidates;
    bytes = (await readFile(join(directory, built.generation.primaryArtifact))).length - 2;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 300_000);

describe("a nested counter that starts from the outer counter", () => {
  it("should leave no loop rewrite refused for a hidden counter store", () => {
    const refused = candidates.flatMap(({ id, feasibility }) =>
      (feasibility.reasons ?? [])
        .filter(({ detail }) => detail.includes("can change the Original counter"))
        .map(() => id),
    );
    expect(refused).toEqual([]);
  });

  it("should select a loop rewrite over the canonical reference", () => {
    expect(selected).toMatch(/:original:/u);
    // The canonical reference takes 256 bytes; the unrolled rewrite takes 246.
    expect(bytes).toBeLessThanOrEqual(246);
  });
});
