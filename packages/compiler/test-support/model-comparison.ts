import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SizeCostVector } from "../src/services/evidence.js";
import { buildProject } from "../src/services/services.js";
import { runPrg, type Mos6502Watch } from "./mos6502-model.js";

/** One public build: its bytes, listing and published records. */
export interface PublicBuild {
  readonly prg: Uint8Array;
  readonly asm: string;
  readonly debug: Record<string, unknown>;
  /** What lies where in the published memory record; an end is the first address behind it. */
  readonly intervals: readonly {
    readonly id: string;
    readonly kind: string;
    readonly addressSpaceId: string;
    readonly start: number;
    readonly end: number;
  }[];
  readonly selected: string;
  /** What the published build costs; absent when the mode compares no builds. */
  readonly cost?: SizeCostVector;
  /** Every build in the record of the choice, also the ones that were refused. */
  readonly candidates: readonly PublishedCandidate[];
  /** The whole record of the choice, as the artifact has it. */
  readonly decision: SizeEvidenceDecision;
}

/** One build in the published record of the choice. */
export interface PublishedCandidate {
  readonly id: string;
  readonly usedBytes?: number;
  readonly cost?: SizeCostVector;
  readonly feasibility: { readonly kind: string; readonly vector?: SizeCostVector };
}

/**
 * The cost a build was compared by, put together again from the record.
 * @param candidate One build of the record.
 * @returns Its cost, or undefined for a build that was refused before it had one.
 * @example const cost = comparedCost(build.candidates[0]);
 */
export function comparedCost(candidate?: PublishedCandidate): SizeCostVector | undefined {
  const vector = candidate?.cost ?? candidate?.feasibility.vector;
  if (vector === undefined || candidate?.usedBytes === undefined) return vector;
  return { ...vector, usedBytes: candidate.usedBytes };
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
      decisions: {
        id: string;
        selectedCandidateId: string | null;
        candidates: PublishedCandidate[];
      }[];
    };
    const { intervals } = JSON.parse(await text(".memory.json")) as Pick<PublicBuild, "intervals">;
    const decision = costs.decisions.find(({ id }) => id.endsWith("whole-program"));
    const candidates = decision?.candidates ?? [];
    const cost = comparedCost(candidates.find(({ id }) => id === decision?.selectedCandidateId));
    return {
      prg: await readFile(join(directory, primaryArtifact)),
      asm: await text(".asm"),
      debug: JSON.parse(await text(".debug.json")) as Record<string, unknown>,
      intervals,
      selected: (decision?.selectedCandidateId ?? "none").replace(/^.*?6581:/u, ""),
      ...(cost === undefined ? {} : { cost }),
      candidates,
      decision: decision as unknown as SizeEvidenceDecision,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * What a run does that its user can see, in program order: accesses of devices, inputs and
 * outputs, each change of an array once per pass, and `stop` when the program hangs for good.
 */
export type Trace = readonly (readonly ["read" | "write" | "memory" | "stop", number, number])[];

/** A read of this address starts one pass of the program's own loop. */
const PASS = 0xc000;
/** Arrays under test lie here. Only their contents count, not how often they are accessed. */
const ARRAYS = { start: 0xc100, end: 0xcfff };

/**
 * Run a program on scripted inputs and record everything visible at or above `$C000`.
 *
 * The program reads `$C000` once at the start of each pass. Pass number `n` finds `passes[n]` at
 * `$C000` and up. The run ends when the program returns or starts a pass past the last one.
 * Recording starts with the first pass: what the start-up code sets is not the program's result.
 * @param prg Program to run.
 * @param passes Input bytes of each pass.
 * @param indexed Sees every indexed access as well, for a check of the reads the CPU discards.
 * @returns The ordered trace.
 * @example visibleTrace(prg, [[1, 2], [3, 4]])
 */
export function visibleTrace(
  prg: Uint8Array,
  passes: readonly (readonly number[])[],
  indexed: NonNullable<Mos6502Watch["indexed"]> = () => {},
): Trace {
  const trace: ["read" | "write" | "memory" | "stop", number, number][] = [];
  const finished = new Error("All passes are done");
  const memory = new Map<number, number>();
  const changed = new Map<number, number>();
  const inArrays = (address: number) => address >= ARRAYS.start && address <= ARRAYS.end;
  /** Report what the pass left behind in the arrays. */
  const settle = () => {
    for (const [address, value] of [...changed].sort(([left], [right]) => left - right))
      if ((memory.get(address) ?? 0) !== value) trace.push(["memory", address, value]);
    for (const [address, value] of changed) memory.set(address, value);
    changed.clear();
  };
  let inputs: readonly number[] = [];
  let pass = 0;
  const read = (address: number) => {
    if (address < PASS || inArrays(address) || (pass === 0 && address !== PASS)) return undefined;
    if (address === PASS) {
      settle();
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
    if (inArrays(address)) changed.set(address, value);
    else if (address >= PASS && pass > 0) trace.push(["write", address, value]);
  };
  try {
    runPrg(prg, 0x080d, {}, 1_000_000, { read, write, indexed });
  } catch (error) {
    if (error !== finished && !String(error).includes("step limit")) throw error;
    if (error !== finished) trace.push(["stop", 0, 0]);
  }
  settle();
  return trace;
}
