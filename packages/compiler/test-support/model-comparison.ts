import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProject } from "../src/services/services.js";
import { runPrg } from "./mos6502-model.js";

/** One public build: its bytes, listing and published records. */
export interface PublicBuild {
  readonly prg: Uint8Array;
  readonly asm: string;
  readonly debug: Record<string, unknown>;
  readonly selected: string;
}

/**
 * Build module `Game` the way a user does.
 * @param source Complete source.
 * @param optimization Mode to build.
 * @param boundsCheck Whether run-time bounds checks were requested.
 * @returns The published artifact.
 * @throws {Error} With the diagnostics when the program does not build.
 * @example const { prg } = await publicBuild(source, "size");
 */
export async function publicBuild(
  source: string,
  optimization: "none" | "balanced" | "size" | "speed",
  boundsCheck = false,
): Promise<PublicBuild> {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "model-comparison-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), source);
    const project = join(root, "blend65.json");
    const manifest = {
      schemaVersion: 1,
      name: "comparison",
      sourceRoot: "src",
      entry: "Game",
      target: "c64-pal-prg-kernal-6581",
      outDir: "out",
      optimization,
      boundsCheck,
      divisionZeroCheck: false,
    };
    await writeFile(project, JSON.stringify(manifest));
    const built = await buildProject({ project });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const { directory, primaryArtifact } = built.generation;
    const text = (name: string) => readFile(join(directory, name), "utf8");
    const costs = JSON.parse(await text(".costs.json")) as {
      decisions: { id: string; selectedCandidateId: string | null }[];
    };
    const decision = costs.decisions.find(({ id }) => id.endsWith("whole-program"));
    return {
      prg: await readFile(join(directory, primaryArtifact)),
      asm: await text(".asm"),
      debug: JSON.parse(await text(".debug.json")) as Record<string, unknown>,
      selected: (decision?.selectedCandidateId ?? "none").replace(/^.*?6581:/u, ""),
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Reads and writes outside the memory the compiler manages, in program order. */
export type Trace = readonly (readonly ["read" | "write", number, number])[];

/** First address a program under test uses for its visible inputs and results. */
const VISIBLE = 0xc000;
/** A read of this address starts one pass of the program's own loop. */
const PASS = 0xc000;

/**
 * Run a program on scripted inputs and record every access at or above `$C000`.
 *
 * The program reads `$C000` once at the start of each pass. Pass number `n` finds `passes[n]` at
 * `$C000` and up. The run ends when the program returns or starts a pass past the last one.
 * Recording starts with the first pass: what the start-up code sets is not the program's result.
 * @param prg Program to run.
 * @param passes Input bytes of each pass.
 * @returns The ordered accesses.
 * @example visibleTrace(prg, [[1, 2], [3, 4]])
 */
export function visibleTrace(prg: Uint8Array, passes: readonly (readonly number[])[]): Trace {
  const trace: ["read" | "write", number, number][] = [];
  const finished = new Error("All passes are done");
  let inputs: readonly number[] = passes[0] ?? [];
  let pass = 0;
  const read = (address: number) => {
    if (address < VISIBLE || (pass === 0 && address !== PASS)) return undefined;
    if (address === PASS) {
      const next = passes[pass];
      if (next === undefined) throw finished;
      inputs = next;
      pass += 1;
    }
    const value = inputs[address - PASS];
    trace.push(["read", address, value ?? -1]);
    return value;
  };
  const write = (address: number, value: number) => {
    if (address >= VISIBLE && pass > 0) trace.push(["write", address, value]);
  };
  try {
    runPrg(prg, 0x080d, {}, 5_000_000, { read, write });
  } catch (error) {
    if (error !== finished) throw error;
  }
  return trace;
}
