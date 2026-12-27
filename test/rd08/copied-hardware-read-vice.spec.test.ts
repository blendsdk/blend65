import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

/**
 * A value read once from a hardware register and copied into a second
 * variable is still one read. Every `peek` is one volatile access, so the
 * copy and every later use must give the value that single read received,
 * in every optimization mode.
 *
 * The programs read sprite 2's horizontal position register, `$D004`,
 * which reads back what was last written to it. The test writes it before
 * `main` starts and writes a different value right after each read, so a
 * second read would receive a value the first one did not. The results go
 * by `poke` to ordinary RAM from `$C010` on, and each program finishes with
 * one write of `$E0` to `$C0FF`.
 *
 * The run is watched from the start of `main` until `main` hands control
 * back to start-up: reads of the register and stores to the results stop
 * the emulator and are recorded in order, reads with the value the load
 * instruction received and stores with the value read back. Stores to the
 * guard ranges on both sides of the results are counted until the return
 * to BASIC. The final write must be the last watched store, and no watched
 * store may follow the hand-back. Only values the program writes out are
 * checked, never a variable nothing reads any more. A passing run is
 * evidence from VICE only, not from real hardware.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["none", "size", "speed", "balanced"] as const;
type Mode = (typeof MODES)[number];

/** The BASIC stub's `SYS 2061` enters generated start-up here. */
const PROGRAM_ENTRY = 0x080d;
/** BASIC's SYS handler continues here, at the first instruction after the program returns. */
const BASIC_SYS_RETURN = 0xe147;
/** KERNAL entries for IRQ and NMI, where an interrupt taken right after an access stops. */
const INTERRUPT_ENTRIES = [0xff48, 0xfe43];
const INTERRUPT_DISABLE = 0x04;
const BREAK = 0x10;
/** Every program ends by writing `$E0` here. */
const FINISHED = 0xc0ff;
const FINISHED_VALUE = 0xe0;
/** Sprite 2's horizontal position: it reads back the value last written. */
const POSITION = 0xd004;
/** The results start here; the bytes before and after them are guards. */
const RESULTS = 0xc010;

type Range = readonly [start: number, end: number];
type Bytes = readonly (readonly [address: number, bytes: readonly number[]])[];

/** Where the build put the program. */
interface Layout {
  readonly main: number;
  /** Code of the program and its helpers, as start and end-exclusive address pairs. */
  readonly code: readonly Range[];
  /** Code of platform start-up, as start and end-exclusive address pairs. */
  readonly startUp: readonly Range[];
}

/** What to watch while a program runs from `main` until it returns to BASIC. */
interface Plan {
  /** The register's value when `main` starts. */
  readonly first: number;
  /** The value written to the register right after each of its reads, in order. */
  readonly afterReads: readonly number[];
  /** How many results the program writes from `$C010` on. */
  readonly results: number;
}

interface Observation {
  /** Watched accesses while `main` runs, as `store $c010=$21` or `load $d004=$21`. */
  readonly trace: readonly string[];
  /** Watched stores from `main`'s hand-back until the return to BASIC. */
  readonly afterMain: readonly string[];
  /** Start of each guard range that received a store, in order. */
  readonly guardStores: readonly number[];
}

interface Witness {
  readonly name: string;
  readonly source: string;
  readonly plan: Plan;
  /** The watched accesses while `main` runs, final write excluded, in order. */
  readonly expected: readonly string[];
}

const hex = (value: number, digits: number) => `$${value.toString(16).padStart(digits, "0")}`;
const store = (address: number, value: number) => `store ${hex(address, 4)}=${hex(value, 2)}`;
/** A recorded load; a value the observation could not establish shows as `??`. */
const load = (address: number, value: number | null) =>
  `load ${hex(address, 4)}=${value === null ? "??" : hex(value, 2)}`;

function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`Missing ${what}`);
  return value;
}

/** The trace while `main` runs, without the final write, which has its own check. */
const trace = (observation: Observation) =>
  observation.trace.filter((entry) => entry !== store(FINISHED, FINISHED_VALUE));

const read = (value: number) => load(POSITION, value);
const result = (index: number, value: number) => store(RESULTS + index, value);

// The read is copied into a second variable and both are written out. The
// register holds $21 at the read and $9C right after it.
const COPIED: Witness = {
  name: "a hardware read copied into a second variable",
  source: `module Game;
function main(): void {
  let first: byte = peek($D004);
  let second: byte = first;
  poke($C010, first);
  poke($C011, second);
  poke($C0FF, $E0);
}`,
  plan: { first: 0x21, afterReads: [0x9c], results: 2 },
  expected: [read(0x21), result(0, 0x21), result(1, 0x21)],
};

// The same read used three times through its two variables.
const THREE_USES: Witness = {
  name: "a hardware read used three times through two variables",
  source: `module Game;
function main(): void {
  let first: byte = peek($D004);
  let second: byte = first;
  poke($C010, first);
  poke($C011, second);
  poke($C012, first);
  poke($C0FF, $E0);
}`,
  plan: { first: 0x21, afterReads: [0x9c], results: 3 },
  expected: [read(0x21), result(0, 0x21), result(1, 0x21), result(2, 0x21)],
};

// A function reads the register, copies the value and writes both out with
// its parameter. It is called twice with different arguments; the register
// holds $21 at the first call's read, $9C at the second's and $47 after it,
// so each call must write the value its own read received.
const IN_A_FUNCTION: Witness = {
  name: "a hardware read copied inside a function called twice",
  source: `module Game;
function show(shade: byte): void {
  let first: byte = peek($D004);
  let second: byte = first;
  poke($C010, first);
  poke($C011, second);
  poke($C012, shade);
}

function main(): void {
  show(5);
  show(9);
  poke($C0FF, $E0);
}`,
  plan: { first: 0x21, afterReads: [0x9c, 0x47], results: 3 },
  expected: [
    read(0x21),
    result(0, 0x21),
    result(1, 0x21),
    result(2, 0x05),
    read(0x9c),
    result(0, 0x9c),
    result(1, 0x9c),
    result(2, 0x09),
  ],
};

const WITNESSES = [COPIED, THREE_USES, IN_A_FUNCTION] as const;

/** Read `main`'s entry and the code blocks from the public build output. */
function readLayout(artifacts: Awaited<ReturnType<typeof readProfileArtifacts>>): Layout {
  const { debug, memory } = artifacts;
  const locations = profileRecords(debug.locations);
  let main: number | undefined;
  for (const symbol of profileRecords(debug.symbols)) {
    if (symbol.kind !== "function" || symbol.qualifiedName !== "src/game.blend::Game.main")
      continue;
    if (!Array.isArray(symbol.locationIndexes) || symbol.locationIndexes.length !== 1) break;
    const location = required(locations[symbol.locationIndexes[0] as number], "main's location");
    const availability = profileRecord(location.availability);
    const bytes = availability.bytesHex;
    if (
      availability.kind !== "constant" ||
      typeof bytes !== "string" ||
      !/^[0-9a-f]{4}$/u.test(bytes)
    )
      break;
    main = Number.parseInt(bytes.slice(0, 2), 16) | (Number.parseInt(bytes.slice(2), 16) << 8);
  }
  const codeOf = (owned: (owner: Record<string, unknown>) => boolean): Range[] =>
    profileRecords(memory.intervals)
      .filter(
        (interval) =>
          interval.addressSpaceId === "cpu16" &&
          interval.kind === "code" &&
          owned(profileRecord(interval.owner)),
      )
      .map((interval) => [interval.start as number, interval.end as number] as const);
  const startUpOwner = (owner: Record<string, unknown>) =>
    owner.kind === "platform" && owner.id === "startup";
  const stubOwner = (owner: Record<string, unknown>) =>
    owner.kind === "compiler" && owner.id === "basic.stub";
  const code = codeOf((owner) => !startUpOwner(owner) && !stubOwner(owner));
  const startUp = codeOf(startUpOwner);
  if (code.length === 0) throw new Error("The build reports no code for the program");
  if (startUp.length === 0) throw new Error("The build reports no start-up code");
  return { main: required(main, "main's constant entry address"), code, startUp };
}

/** True when the address lies in one of the code blocks. */
const inCode = (blocks: readonly Range[], address: number) =>
  blocks.some(([start, end]) => address >= start && address < end);

/**
 * Resume and wait for the next stop, which must bring the expected
 * checkpoint hits; return its address and every hit taken.
 */
async function resumeToHit(
  monitor: ViceMonitor,
  expected: (hits: readonly number[]) => boolean,
): Promise<{ readonly stop: number; readonly hits: readonly number[] }> {
  const stopped = monitor.waitForStop(30_000);
  await monitor.resume();
  const stop = await stopped;
  const hits = monitor.takeCheckpointHits();
  if (!expected(hits))
    throw new Error(
      `Stopped at ${hex(stop, 4)} without the expected checkpoint: ${hits.join(", ")}`,
    );
  return { stop, hits };
}

/** Stop before a named instruction; arm the listener before allowing execution. */
async function stopAt(monitor: ViceMonitor, address: number): Promise<void> {
  const checkpoint = await monitor.setExecuteCheckpoint(address);
  try {
    await resumeToHit(monitor, (hits) => hits.includes(checkpoint));
  } finally {
    await monitor.deleteCheckpoint(checkpoint);
  }
}

const isIo = (address: number) => address >= 0xd000 && address <= 0xdfff;

/** Read one byte back; I/O through the side-effect-free device view. */
async function byteAt(monitor: ViceMonitor, address: number): Promise<number> {
  const bytes = isIo(address)
    ? await monitor.readIo(address, address)
    : await monitor.readMemory(address, address);
  return required(bytes[0], `byte at ${hex(address, 4)}`);
}

/** Write memory, or a device register through the device view. */
async function write(monitor: ViceMonitor, bytes: Bytes): Promise<void> {
  for (const [address, values] of bytes)
    if (isIo(address)) await monitor.writeIo(address, Uint8Array.from(values));
    else await monitor.writeMemory(address, Uint8Array.from(values));
}

/** The register each absolute load instruction fills. */
const ABSOLUTE_LOADS = new Map<number, "a" | "x" | "y">([
  [0xad, "a"],
  [0xae, "x"],
  [0xac, "y"],
]);

/**
 * The value a load just received, read from the register its instruction
 * filled. The emulator stops once the instruction has finished, so in the
 * program's code the instruction ends at the stop address. An interrupt
 * taken right after the load stops at the KERNAL's entry instead, with
 * interrupts masked and the address after the load on the stack, pushed
 * with the break bit clear; entering an interrupt changes no data register.
 * Any other stop, or an instruction that is not an absolute load of the
 * address, gives no value, which fails every check that needs one.
 */
async function loadedValue(
  monitor: ViceMonitor,
  stop: number,
  target: number,
  code: readonly Range[],
): Promise<number | null> {
  const cpu = await monitor.readCpuRegisters();
  let after = stop;
  if (!inCode(code, stop - 1)) {
    if (!INTERRUPT_ENTRIES.includes(stop) || (cpu.p & INTERRUPT_DISABLE) === 0) return null;
    const status = await byteAt(monitor, 0x100 | ((cpu.sp + 1) & 0xff));
    const low = await byteAt(monitor, 0x100 | ((cpu.sp + 2) & 0xff));
    const high = await byteAt(monitor, 0x100 | ((cpu.sp + 3) & 0xff));
    if ((status & BREAK) !== 0) return null;
    after = low | (high << 8);
    if (!inCode(code, after - 1)) return null;
  }
  const [opcode, operandLow, operandHigh] = await monitor.readMemory(after - 3, after - 1);
  const register = ABSOLUTE_LOADS.get(required(opcode, "opcode"));
  const operand = required(operandLow, "operand") | (required(operandHigh, "operand") << 8);
  return register === undefined || operand !== target ? null : cpu[register];
}

/**
 * Run a program from `main` until it returns to BASIC and record what the
 * plan asks for. Start-up may call `main` or jump to it, and `main` may
 * return or run on into start-up's restore, so no single address marks the
 * hand-back. Every byte of start-up code gets an execute checkpoint while
 * `main` runs; `main` has handed back at the first start-up instruction that
 * runs with the stack no deeper than when `main` started. If no start-up
 * code runs first, `main` returned straight to BASIC.
 */
async function observe(monitor: ViceMonitor, layout: Layout, plan: Plan): Promise<Observation> {
  await stopAt(monitor, PROGRAM_ENTRY);
  await stopAt(monitor, layout.main);
  const { sp: stack } = await monitor.readCpuRegisters();
  await write(monitor, [
    [RESULTS, Array.from({ length: plan.results }, () => 0xff)],
    [POSITION, [plan.first]],
  ]);

  const guards = new Map<number, number>();
  for (const [start, end] of [
    [RESULTS - 16, RESULTS - 1],
    [RESULTS + plan.results, FINISHED - 1],
  ] as const)
    guards.set(await monitor.setAccessTracepointRange(start, end, "store"), start);
  const stores = new Map<number, number>();
  for (const address of [
    ...Array.from({ length: plan.results }, (_, index) => RESULTS + index),
    FINISHED,
  ])
    stores.set(await monitor.setStoreCheckpoint(address), address);
  const reads = new Set([await monitor.setLoadCheckpoint(POSITION)]);
  const handBack = new Set<number>();
  for (const [start, end] of layout.startUp)
    for (let address = start; address < end; address += 1)
      handBack.add(await monitor.setExecuteCheckpoint(address));
  const basicReturn = await monitor.setExecuteCheckpoint(BASIC_SYS_RETURN);
  monitor.takeCheckpointHits();

  const recorded: string[] = [];
  const afterMain: string[] = [];
  const guardStores: number[] = [];
  let readCount = 0;
  let inMain = true;
  let returned = false;
  // Read and hand-back checkpoints are removed at the hand-back, and no
  // checkpoint is added afterwards, so no number is reused for another one.
  const endMain = async () => {
    inMain = false;
    for (const id of [...handBack, ...reads]) await monitor.deleteCheckpoint(id);
    handBack.clear();
    reads.clear();
  };
  // An execute checkpoint stops before its instruction. A store reported next at the
  // same address was made by the instruction before it, which still belongs to `main`.
  let handedBackAt: number | undefined;
  while (!returned) {
    const { stop, hits } = await resumeToHit(monitor, (taken) =>
      taken.some(
        (hit) => stores.has(hit) || reads.has(hit) || handBack.has(hit) || hit === basicReturn,
      ),
    );
    const lastOfMain = stop === handedBackAt;
    handedBackAt = undefined;
    for (const hit of hits) {
      const guard = guards.get(hit);
      if (guard !== undefined) guardStores.push(guard);
      const stored = stores.get(hit);
      if (stored !== undefined)
        (inMain || lastOfMain ? recorded : afterMain).push(
          store(stored, await byteAt(monitor, stored)),
        );
      if (reads.has(hit)) {
        recorded.push(load(POSITION, await loadedValue(monitor, stop, POSITION, layout.code)));
        const next = plan.afterReads[readCount];
        readCount += 1;
        if (next !== undefined) await write(monitor, [[POSITION, [next]]]);
      }
      if (handBack.has(hit) && (await monitor.readCpuRegisters()).sp >= stack) {
        await endMain();
        handedBackAt = stop;
      }
      if (hit === basicReturn) {
        if (inMain) await endMain();
        returned = true;
      }
    }
  }
  return { trace: recorded, afterMain, guardStores };
}

/** Build one witness in one mode, run it once in the emulator and keep what it showed. */
async function launch(witness: Witness, mode: Mode): Promise<Observation> {
  return withProfileProject(witness.source, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization: mode });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const layout = readLayout(await readProfileArtifacts(built));
    const runtime = await startVice(
      join(built.generation.directory, built.generation.primaryArtifact),
      100_000_000,
      PROFILE,
      false,
      false,
    );
    if ("kind" in runtime) throw new Error(`VICE observation is Unknown: ${runtime.reason}`);
    try {
      return await observe(runtime.monitor, layout, witness.plan);
    } finally {
      await stopVice(runtime);
    }
  });
}

describe.sequential("a copied hardware read in VICE", () => {
  for (const witness of WITNESSES)
    describe.each(MODES)(`${witness.name} in %s`, (mode) => {
      let run: Observation | undefined;
      beforeAll(async () => {
        run = await launch(witness, mode);
      }, 240_000);
      const observed = () => required(run, "the run");

      it("should read the register exactly once for each call that reads it", () => {
        const reads = trace(observed()).filter((entry) => entry.startsWith("load "));
        expect(reads).toHaveLength(witness.plan.afterReads.length);
      });

      it("should write every result from the value its own read received", () => {
        expect(trace(observed())).toEqual(witness.expected);
      });

      it("should write the final marker once, as its last watched store", () => {
        const finals = observed().trace.filter((entry) => entry.startsWith("store $c0ff"));
        expect(finals).toEqual([store(FINISHED, FINISHED_VALUE)]);
        const stores = observed().trace.filter((entry) => entry.startsWith("store "));
        expect(stores.at(-1)).toBe(store(FINISHED, FINISHED_VALUE));
      });

      it("should store nothing watched after main hands back", () => {
        expect(observed().afterMain).toEqual([]);
      });

      it("should store nothing to the guards on either side of the results", () => {
        expect(observed().guardStores.map((address) => hex(address, 4))).toEqual([]);
      });
    });
});
