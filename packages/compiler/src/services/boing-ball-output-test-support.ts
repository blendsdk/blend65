/**
 * Shared build and decoding helpers for the tests that publish an optimized
 * construction on purpose and check it against the expert Boing Ball and raw-read
 * output contracts. Kept free of vitest so it compiles with the package.
 */
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  OptimizationCandidate,
  OptimizationSelection,
  selectOptimizationCandidate,
} from "../machine/optimization-cost.js";
import { buildProject } from "./services.js";

/** The committed Boing Ball example. */
export const BOING_BALL_DIR = fileURLToPath(
  new URL("../../../../examples/boing-ball/", import.meta.url),
);

/** The PAL/6581 profile every Boing Ball contract uses. */
export const BOING_BALL_PROFILE = "c64-pal-prg-kernal-6581";

/** The published files a contract reads. */
export interface PublishedArtifacts {
  /** The complete primary PRG, including its two-byte load address. */
  readonly prg: Buffer;
  /** The parsed costs evidence: totals, entries and selection decisions. */
  readonly costs: Record<string, unknown>;
  /** The parsed memory evidence: linked intervals and stack domains. */
  readonly memory: Record<string, unknown>;
  /** The parsed debug evidence: profile, optimization mode and source ranges. */
  readonly debug: Record<string, unknown>;
}

/** Narrow one evidence record. */
export function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Expected an evidence record");
  return value as Record<string, unknown>;
}

/** Narrow one evidence list of records. */
export function records(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new TypeError("Expected an evidence list");
  return value.map(record);
}

/**
 * A selection rule that publishes the canonical candidate whenever it is offered,
 * and otherwise defers to the real rule. Wrapping the real rule with it makes the
 * ordinary pipeline close, assemble and publish the optimized construction.
 *
 * @param select The real selection rule.
 * @returns A replacement with the same signature.
 * @example vi.spyOn(costs, "selectOptimizationCandidate").mockImplementation(canonicalSelection(real));
 */
export function canonicalSelection(
  select: typeof selectOptimizationCandidate,
): typeof selectOptimizationCandidate {
  return (mode, baseline, candidates, proveRoutes): OptimizationSelection => {
    const all: readonly OptimizationCandidate[] = [baseline, ...candidates];
    const canonical = all.find(({ id }) => id.endsWith(":canonical"));
    return canonical === undefined
      ? select(mode, baseline, candidates, proveRoutes)
      : {
          kind: "selected",
          candidateId: canonical.id,
          tieBreak: "none",
          incomparableComponents: [],
        };
  };
}

/** IDs of the unoptimized build and of any rebuild made from it. */
const UNOPTIMIZED_ID = /:none(?::known-y|:predicate-return)?$/u;

/**
 * A selection rule that ranks every entrant except the unoptimized build and its
 * rebuilds, and otherwise defers to the real rule. Wrapping the real rule with it
 * publishes the optimized construction the mode prefers, even where the
 * unoptimized build is better, so its emitted code can be checked.
 *
 * @param select The real selection rule.
 * @returns A replacement with the same signature.
 * @example vi.spyOn(costs, "selectOptimizationCandidate").mockImplementation(optimizedSelection(real));
 */
export function optimizedSelection(
  select: typeof selectOptimizationCandidate,
): typeof selectOptimizationCandidate {
  return (mode, baseline, candidates, proveRoutes): OptimizationSelection =>
    select(
      mode,
      baseline,
      candidates.filter(({ id }) => !UNOPTIMIZED_ID.test(id)),
      proveRoutes,
    );
}

/** Read the published files of one successful build. */
async function readPublished(
  built: Extract<Awaited<ReturnType<typeof buildProject>>, { kind: "success" }>,
): Promise<PublishedArtifacts> {
  const directory = built.generation.directory;
  const json = async (name: string) =>
    record(JSON.parse(await readFile(join(directory, name), "utf8")));
  return {
    prg: await readFile(join(directory, built.generation.primaryArtifact)),
    costs: await json(".costs.json"),
    memory: await json(".memory.json"),
    debug: await json(".debug.json"),
  };
}

/** The statement of Boing Ball's `main` that `movedBoingBall` repeats. */
const REPEATED = "  poke($D01C, 15);\n";

/**
 * Boing Ball with everything behind its set-up further along in memory: one
 * sprite register gets the value it already has a few times more, before the
 * loop starts. The loop itself is unchanged.
 *
 * @param extra How many more times the register is written.
 * @returns The change to pass to `buildBoingBall`.
 * @example await buildBoingBall("size", false, movedBoingBall(3));
 */
export function movedBoingBall(extra: number): (source: string) => string {
  return (source) => {
    if (source.split(REPEATED).length !== 2) throw new Error("Boing Ball changed");
    return source.replace(REPEATED, REPEATED.repeat(extra + 1));
  };
}

/** Build a private copy of Boing Ball with the committed manifest and inputs. */
export async function buildBoingBall(
  optimization: "none" | "speed" | "size",
  boundsCheck?: boolean,
  edit?: (source: string) => string,
  target: string = BOING_BALL_PROFILE,
): Promise<PublishedArtifacts & { readonly ball: Buffer }> {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "boing-forced-"));
  try {
    await mkdir(join(root, "src"));
    await mkdir(join(root, "assets"));
    for (const path of ["blend65.json", "src/main.blend", "assets/ball.bin"])
      await copyFile(join(BOING_BALL_DIR, path), join(root, path));
    if (edit !== undefined) {
      const main = join(root, "src/main.blend");
      await writeFile(main, edit(await readFile(main, "utf8")));
    }
    const built = await buildProject({
      project: join(root, "blend65.json"),
      target,
      optimization,
      ...(boundsCheck === undefined ? {} : { boundsCheck }),
    });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    return { ...(await readPublished(built)), ball: await readFile(join(root, "assets/ball.bin")) };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * Put one-byte `asm_nop()` calls at the start of a room's `main`. They only move
 * the end of the code, which decides whether a few saved bytes pull the sprite
 * sheet back by a whole 64-byte block.
 *
 * @param room Source of the Ledge Room example.
 * @param nops How many calls to add.
 * @returns The padded source.
 * @example const padded = paddedRoom(await readFile("src/room.blend", "utf8"), 56);
 */
export function paddedRoom(room: string, nops: number): string {
  const main = "function main(): void {\n";
  if (room.split(main).length !== 2) throw new Error("Ledge Room changed");
  return room.replace(main, main + "  asm_nop();\n".repeat(nops));
}

/** Build one single-file source project with the default manifest settings. */
export async function buildSource(
  source: string,
  target: string,
  optimization: "none" | "balanced" | "speed" | "size",
): Promise<PublishedArtifacts> {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "source-forced-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), source);
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "profile-build",
        sourceRoot: "src",
        entry: "Game",
        target,
        assetPaths: [],
        outDir: "out",
        optimization: "none",
      }),
    );
    const built = await buildProject({ project, optimization });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    return await readPublished(built);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** The one whole-program decision of a mode; anything else is malformed evidence. */
export function wholeProgramDecision(
  costs: Record<string, unknown>,
  mode: "balanced" | "speed" | "size",
): Record<string, unknown> {
  const decisions = records(costs.decisions).filter(
    ({ id, mode: owner }) => id === `${mode}.whole-program` && owner === mode,
  );
  if (decisions.length !== 1) throw new Error(`Expected one ${mode} whole-program decision`);
  return decisions[0]!;
}

/** Translate a CPU address into a checked slice of the PRG payload. */
export function at(prg: Buffer, address: number, length: number): Buffer {
  const offset = address - prg.readUInt16LE(0) + 2;
  if (offset < 2 || offset + length > prg.length)
    throw new RangeError(`PRG does not cover $${address.toString(16)} for ${length} bytes`);
  return prg.subarray(offset, offset + length);
}

/** Published instruction starts of `main`, so an operand byte cannot impersonate an opcode. */
export function instructionStarts(debug: Record<string, unknown>): readonly number[] {
  const main = records(debug.functions).find(
    ({ qualifiedName }) => qualifiedName === "src/main.blend::Main.main",
  );
  const [entry] = records(main?.entryVariants ?? []);
  const indexes = entry?.rangeIndexes;
  if (!Array.isArray(indexes)) throw new Error("Missing main's machine ranges");
  const ranges = records(debug.ranges);
  return indexes.map((index: number) => Number(record(ranges[index]?.machine).start));
}

/** Seven-byte polls of raster line 251: `lda $d012; eor/cmp #$fb; bne *-5`. */
export function rasterPolls(prg: Buffer, starts: readonly number[]): readonly number[] {
  return starts.filter((pc) => {
    const bytes = at(prg, pc, 7);
    return (
      bytes.subarray(0, 3).equals(Buffer.of(0xad, 0x12, 0xd0)) &&
      (bytes[3] === 0x49 || bytes[3] === 0xc9) &&
      bytes.subarray(4).equals(Buffer.of(0xfb, 0xd0, 0xf9))
    );
  });
}

/** Tick updates by one, after the poll, followed by an unsigned comparison with two. */
export function tickCompares(
  prg: Buffer,
  starts: readonly number[],
  poll: number,
): readonly { readonly tick: number; readonly compare: number }[] {
  return starts.flatMap((pc) => {
    if (pc <= poll) return [];
    const [load, tick, clear, add, one, store, destination] = at(prg, pc, 7);
    if (
      load !== 0xa5 ||
      clear !== 0x18 ||
      add !== 0x69 ||
      one !== 1 ||
      store !== 0x85 ||
      tick !== destination
    )
      return [];
    const next = at(prg, pc + 7, 2);
    const compare = pc + (next[0] === 0xa5 && next[1] === tick ? 9 : 7);
    return at(prg, compare, 2).equals(Buffer.of(0xc9, 2)) ? [{ tick: tick!, compare }] : [];
  });
}

/** The VIC sprite-colour registers the rotation palette writes, in order. */
export const PALETTE = [0xd025, 0xd027, 0xd028, 0xd029, 0xd02a];

/** NMOS 6502 instruction widths, indexed by the high and low opcode nibbles. Zero is unofficial. */
const WIDTHS = [
  [1, 2, 0, 0, 0, 2, 2, 0, 1, 2, 1, 0, 0, 3, 3, 0],
  [2, 2, 0, 0, 0, 2, 2, 0, 1, 3, 0, 0, 0, 3, 3, 0],
  [3, 2, 0, 0, 2, 2, 2, 0, 1, 2, 1, 0, 3, 3, 3, 0],
  [2, 2, 0, 0, 0, 2, 2, 0, 1, 3, 0, 0, 0, 3, 3, 0],
  [1, 2, 0, 0, 0, 2, 2, 0, 1, 2, 1, 0, 3, 3, 3, 0],
  [2, 2, 0, 0, 0, 2, 2, 0, 1, 3, 0, 0, 0, 3, 3, 0],
  [1, 2, 0, 0, 0, 2, 2, 0, 1, 2, 1, 0, 3, 3, 3, 0],
  [2, 2, 0, 0, 0, 2, 2, 0, 1, 3, 0, 0, 0, 3, 3, 0],
  [0, 2, 0, 0, 2, 2, 2, 0, 1, 0, 1, 0, 3, 3, 3, 0],
  [2, 2, 0, 0, 2, 2, 2, 0, 1, 3, 1, 0, 0, 3, 0, 0],
  [2, 2, 2, 0, 2, 2, 2, 0, 1, 2, 1, 0, 3, 3, 3, 0],
  [2, 2, 0, 0, 2, 2, 2, 0, 1, 3, 1, 0, 3, 3, 3, 0],
  [2, 2, 0, 0, 2, 2, 2, 0, 1, 2, 1, 0, 3, 3, 3, 0],
  [2, 2, 0, 0, 0, 2, 2, 0, 1, 3, 0, 0, 0, 3, 3, 0],
  [2, 2, 0, 0, 2, 2, 2, 0, 1, 2, 1, 0, 3, 3, 3, 0],
  [2, 2, 0, 0, 0, 2, 2, 0, 1, 3, 0, 0, 0, 3, 3, 0],
];

/** A nonempty half-open linked CPU code range. */
export interface CodeRange {
  /** First CPU address of the range. */
  readonly start: number;
  /** CPU address just past the range's last byte. */
  readonly end: number;
}

/** One decoded instruction: its static successors and any direct palette store. */
export interface DecodedInstruction {
  /** Addresses control can reach next: the fall-through and any static branch or jump target. */
  readonly successors: readonly number[];
  /** The VIC palette register written by a direct store, when the instruction is one. */
  readonly paletteStore?: number;
}

/** Require a nonempty half-open CPU address range before using it as linked code. */
export function codeRange({ start, end }: Record<string, unknown>): CodeRange {
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    start >= end ||
    end > 0x10000
  )
    throw new TypeError("Expected a nonempty CPU code range");
  return { start, end };
}

/**
 * Walk linked instruction boundaries so an operand byte cannot look like a store
 * opcode. Only local control flow and direct palette-register writes are kept.
 */
export function decodeMain(
  prg: Buffer,
  ranges: readonly CodeRange[],
): Map<number, DecodedInstruction> {
  const loadAddress = prg.readUInt16LE(0);
  const instructions = new Map<number, DecodedInstruction>();
  for (const { start, end } of ranges) {
    if (start < loadAddress || end > loadAddress + prg.length - 2)
      throw new RangeError("Linked code outside the PRG payload");
    for (let pc = start; pc < end; ) {
      const offset = pc - loadAddress + 2;
      const opcode = prg.readUInt8(offset);
      const width = WIDTHS[opcode >> 4]?.[opcode & 0x0f];
      if (!width || pc + width > end)
        throw new Error(`Invalid linked instruction at $${pc.toString(16)}`);
      const next = pc + width;
      let instruction: DecodedInstruction = { successors: [next] };
      if ((opcode & 0x1f) === 0x10) {
        instruction = { successors: [next, next + prg.readInt8(offset + 1)] };
      } else if (opcode === 0x4c) {
        instruction = { successors: [prg.readUInt16LE(offset + 1)] };
      } else if ([0x00, 0x40, 0x60, 0x6c].includes(opcode)) {
        instruction = { successors: [] };
      } else if ([0x8c, 0x8d, 0x8e].includes(opcode)) {
        const address = prg.readUInt16LE(offset + 1);
        if (PALETTE.includes(address)) instruction = { successors: [next], paletteStore: address };
      }
      if (instructions.has(pc)) throw new Error(`Overlapping code at $${pc.toString(16)}`);
      instructions.set(pc, instruction);
      pc = next;
    }
  }
  return instructions;
}

/** Follow linked successors, optionally ending each path at its first palette write. */
export function* following(
  instructions: ReadonlyMap<number, DecodedInstruction>,
  site: number,
  stopAtPalette = false,
): Generator<[number, DecodedInstruction]> {
  const pending = [...(instructions.get(site)?.successors ?? [])];
  const seen = new Set<number>();
  while (pending.length > 0) {
    const pc = pending.pop()!;
    if (seen.has(pc)) continue;
    seen.add(pc);
    const instruction = instructions.get(pc);
    if (instruction === undefined) continue;
    yield [pc, instruction];
    if (!stopAtPalette || instruction.paletteStore === undefined)
      pending.push(...instruction.successors);
  }
}
