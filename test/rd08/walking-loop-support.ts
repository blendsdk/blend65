import { buildProject } from "@blend65/compiler";
import { expect } from "vitest";
import { runPrg } from "../../packages/compiler/test-support/mos6502-model.js";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

/**
 * Build a small program in one mode, run its published PRG from `main` on
 * a plain 6502 model, and record its volatile reads and visible stores in
 * order. Shared by the tests for loops that walk memory.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
/** Every optimization mode, the unoptimized one first. */
export const MODES = ["none", "size", "speed", "balanced"] as const;
type Mode = (typeof MODES)[number];

const MAIN = "src/game.blend::Game.main";
const IO_FIRST = 0xd000;
const IO_LAST = 0xdfff;
const CLOCK_BUDGET = 200_000;

type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;
type Range = readonly [number, number];

interface Run {
  readonly label: string;
  /** Memory contents written before the run, as address and bytes. */
  readonly memory: readonly (readonly [number, readonly number[]])[];
  /** Values returned by successive volatile reads of each address the source reads. */
  readonly inputs: Readonly<Record<number, readonly number[]>>;
  /** The source's ordered reads (`read $c010`) and watched stores (`$c102=11`). */
  readonly trace: readonly string[];
}

/** One test program with the behaviour its source prescribes. */
export interface Program {
  /** What the program shows; used in test names and messages. */
  readonly name: string;
  /** Complete Blend65 source of `src/game.blend`. */
  readonly source: string;
  /** Inclusive address ranges whose stores are traced besides the I/O area. */
  readonly watched: readonly Range[];
  /** The starting states to run, each with its expected trace. */
  readonly runs: readonly Run[];
}

/**
 * One store as it appears in a trace.
 * @example store(0xc102, 11) // "$c102=11"
 */
export function store(address: number, value: number): string {
  return `$${address.toString(16)}=${value & 0xff}`;
}

/**
 * One volatile read as it appears in a trace.
 * @example read(0xc010) // "read $c010"
 */
export function read(address: number): string {
  return `read $${address.toString(16)}`;
}

/** Records of `fields` bytes each, from one list per field. */
export function records(...fields: readonly (readonly number[])[]): number[] {
  const count = fields[0]?.length ?? 0;
  return Array.from({ length: count }, (_, index) =>
    fields.map((field) => field[index] ?? 0),
  ).flat();
}

const builds = new Map<string, Promise<Artifacts>>();

/** Build a program once per mode and require the build to be for the requested machine. */
export function build(program: Program, mode: Mode): Promise<Artifacts> {
  const key = `${mode}\n${program.source}`;
  let pending = builds.get(key);
  if (pending === undefined) {
    pending = withProfileProject(program.source, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization: mode });
      if (built.kind !== "success")
        throw new Error(`${program.name} in ${mode}: ${JSON.stringify(built.diagnostics)}`);
      const artifacts = await readProfileArtifacts(built);
      expect(artifacts.memory.profileId, `${program.name} in ${mode}`).toBe(PROFILE);
      return artifacts;
    });
    builds.set(key, pending);
  }
  return pending;
}

/** The entry address of `main` in module `Game`, from the published debug symbols. */
export function mainEntry({ debug }: Artifacts): number {
  const locations = profileRecords(debug.locations);
  for (const symbol of profileRecords(debug.symbols)) {
    if (symbol.kind !== "function" || symbol.qualifiedName !== MAIN) continue;
    const indexes: unknown = symbol.locationIndexes;
    if (!Array.isArray(indexes) || indexes.length !== 1) break;
    const location = locations[Number(indexes[0])];
    if (location === undefined) break;
    const availability = profileRecord(location.availability);
    const bytes = availability.bytesHex;
    if (availability.kind !== "constant" || typeof bytes !== "string") break;
    if (!/^[0-9a-f]{4}$/u.test(bytes)) break;
    return Number.parseInt(bytes.slice(0, 2), 16) | (Number.parseInt(bytes.slice(2), 16) << 8);
  }
  throw new TypeError("main has no constant entry address");
}

interface Traced {
  readonly events: readonly string[];
  /** Clocks from the entry up to and including the last traced store. */
  readonly lastStore: number;
  /** Whether `main` came back to its caller; a program that ends in an endless loop never does. */
  readonly returned: boolean;
}

/**
 * Run a PRG from `entry` with the run's memory written first, for the fixed
 * clock budget. Each input address returns its listed values one read at a
 * time; a further read, or a read of any other I/O register, is refused.
 */
export function trace(prg: Uint8Array, entry: number, watched: readonly Range[], run: Run): Traced {
  const events: string[] = [];
  const preset: Record<number, number> = {};
  for (const [address, bytes] of run.memory)
    bytes.forEach((value, index) => {
      preset[address + index] = value;
    });
  const pending = new Map(
    Object.entries(run.inputs).map(([address, values]) => [Number(address), [...values]]),
  );
  let lastStore = 0;
  const { clocks = 0 } = runPrg(prg, entry, preset, 2_000_000, {
    until: CLOCK_BUDGET,
    read: (address) => {
      const values = pending.get(address);
      if (values !== undefined) {
        const value = values.shift();
        if (value === undefined) throw new Error(`$${address.toString(16)} was read too often`);
        events.push(read(address));
        return value;
      }
      if (address >= IO_FIRST && address <= IO_LAST)
        throw new Error(`I/O register $${address.toString(16)} was read`);
      return undefined;
    },
    write: (address, value, clock) => {
      const io = address >= IO_FIRST && address <= IO_LAST;
      if (io || watched.some(([first, last]) => address >= first && address <= last)) {
        events.push(store(address, value));
        lastStore = clock;
      }
    },
  });
  return { events, lastStore, returned: clocks < CLOCK_BUDGET };
}

/** Build, run every case, compare each trace with the source and require the endless end. */
export async function expectTraces(program: Program, mode: Mode): Promise<Traced[]> {
  const artifacts = await build(program, mode);
  const entry = mainEntry(artifacts);
  return program.runs.map((run) => {
    const traced = trace(artifacts.prg, entry, program.watched, run);
    expect(traced.events, `${program.name} in ${mode}, ${run.label}`).toEqual(run.trace);
    expect(traced.returned, `${program.name} in ${mode}, ${run.label}: returned`).toBe(false);
    return traced;
  });
}
