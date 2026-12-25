import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProject } from "../src/services/services.js";

/** Fields read from the published cost evidence. */
interface Evidence {
  readonly totals: {
    readonly programBytes: number;
    readonly resources: readonly { readonly id: string; readonly value: number }[];
    readonly pathCycles: readonly {
      readonly cycles: { readonly value?: number; readonly maximum?: number };
    }[];
  };
  readonly decisions: readonly {
    readonly id: string;
    readonly selectedCandidateId: string | null;
    readonly candidates: readonly {
      readonly id: string;
      readonly feasibility: {
        readonly kind: string;
        readonly reasons?: readonly { readonly kind: string; readonly detail: string }[];
      };
    }[];
  }[];
}

/** What one published build costs, and how the compiler came to it. */
export interface BuildCost {
  /** Loaded bytes. */
  readonly bytes: number;
  readonly ram: number;
  /** Most cycles of the first path, when they are known. */
  readonly cycles: number | undefined;
  /** Recipe of the published build, without the source and target it was made for. */
  readonly selected: string;
  /** Kind and text of every refusal, by recipe. */
  readonly refused: ReadonlyMap<string, readonly string[]>;
}

/**
 * Build one program as a user would, without optional checks, and read what it costs.
 * @param source Complete source of module `Game`.
 * @param optimization Optimization mode.
 * @returns Totals and the decision from the published evidence.
 * @throws {Error} If the program does not build.
 * @example const { bytes } = await buildCost(source, "size");
 */
export async function buildCost(
  source: string,
  optimization: "size" | "speed" | "balanced",
): Promise<BuildCost> {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "build-cost-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), source);
    const project = join(root, "blend65.json");
    const manifest = {
      schemaVersion: 1,
      name: "build-cost",
      sourceRoot: "src",
      entry: "Game",
      target: "c64-pal-prg-kernal-6581",
      outDir: "out",
      optimization,
      boundsCheck: false,
      divisionZeroCheck: false,
    };
    await writeFile(project, JSON.stringify(manifest));
    const result = await buildProject({ project });
    if (result.kind !== "success") throw new Error(JSON.stringify(result.diagnostics));
    const file = join(result.generation.directory, ".costs.json");
    const { totals, decisions } = JSON.parse(await readFile(file, "utf8")) as Evidence;
    const decision = decisions.find(({ id }) => id.endsWith("whole-program"))!;
    const recipe = (id: string | null) => (id ?? "").replace(/^.*?6581:/u, "");
    const { value, maximum } = totals.pathCycles[0]!.cycles;
    return {
      bytes: totals.programBytes,
      ram: totals.resources.find(({ id }) => id === "residentRam")!.value,
      cycles: maximum ?? value,
      selected: recipe(decision.selectedCandidateId),
      refused: new Map(
        decision.candidates.flatMap(({ id, feasibility: { reasons } }) =>
          reasons === undefined
            ? []
            : [[recipe(id), reasons.map(({ kind, detail }) => `${kind}: ${detail}`)]],
        ),
      ),
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
