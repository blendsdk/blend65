import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { labelAddresses } from "./emitted-routine-support.js";

/**
 * Loops that store into consecutive elements must leave exactly the source's
 * values: every element in the range written, nothing before or after it
 * touched, whatever the length, start, bound or exit. A loop that also reads
 * the array, stores a value that changes per trip, or calls a function that
 * looks at the array must see each element change exactly when the source
 * says. Writes to hardware registers, and to an array an interrupt handler
 * also writes, keep their exact order and count.
 *
 * Every array sits at a fixed address with a gap on each side, and the whole
 * area starts as $EE, so any stray store shows up as a changed byte.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["none", "size", "speed", "balanced"] as const;

/** `RUN` executes the program's `SYS 2061`, so its first instruction is at `$080D`. */
const PROGRAM_ENTRY = 0x080d;
/** BASIC's SYS handler continues here, at the first instruction after the program returns. */
const BASIC_SYS_RETURN = 0xe147;

/** The watched area: every array below, with gaps between them. */
const AREA_START = 0x5ff8;
const AREA_END = 0x8750;
const UNTOUCHED = 0xee;

/** Inputs read at run time. */
const RUN_LENGTH = 270;
const STOP_AT = 37;

/** Arrays, their fixed addresses and sizes. */
const ARRAYS = {
  e0: [0x6000, 4],
  one: [0x6008, 3],
  r255: [0x6010, 257],
  r256: [0x6118, 258],
  r257: [0x6228, 259],
  mid: [0x6338, 40],
  rt: [0x6368, 300],
  rz: [0x6498, 8],
  br: [0x64a8, 100],
  cnt: [0x6510, 60],
  rd: [0x6550, 64],
  out: [0x6598, 64],
  vr: [0x65e0, 50],
  cl: [0x6618, 41],
  obs: [0x6648, 40],
  shared: [0x6678, 32],
  results: [0x66a0, 4],
  big: [0x6800, 8002],
} as const satisfies Record<string, readonly [number, number]>;
type ArrayName = keyof typeof ARRAYS;

const hex4 = (value: number) => `$${value.toString(16).toUpperCase().padStart(4, "0")}`;
const placed = Object.entries(ARRAYS)
  .map(([name, [address, size]]) => `place(at: ${hex4(address)}) let ${name}: byte[${size}];`)
  .join("\n");

const SOURCE = `module Game;
import { setIRQ, restoreIRQ } from c64.system;
${placed}
interrupt function tick(): void { shared[31] = shared[31] + 1; }
function none(): void { for (let i: byte = 0; i < 0; i += 1) { e0[i] = $10; } }
function single(): void { for (let i: byte = 0; i < 1; i += 1) { one[i] = $11; } }
function bytes255(): void { for (let i: byte = 0; i < 255; i += 1) { r255[i] = $22; } }
function bytes256(): void { for (let i: word = 0; i < 256; i += 1) { r256[i] = $33; } }
function bytes257(): void { for (let i: word = 0; i < 257; i += 1) { r257[i] = $44; } }
function bytes8000(): void { for (let i: word = 0; i < 8000; i += 1) { big[i] = $55; } }
function fromMiddle(): void { for (let i: byte = 5; i < 30; i += 1) { mid[i] = $66; } }
function runLength(t: byte[], n: word): void { for (let i: word = 0; i < n; i += 1) { t[i] = $77; } }
function stopped(): void {
  let stop: byte = peek($C004);
  for (let i: byte = 0; i < 100; i += 1) {
    if (i == stop) { break; }
    br[i] = $88;
  }
}
function counted(): void {
  let k: byte = 0;
  for (k = 0; k < 50; k += 1) { cnt[k] = $99; }
  results[0] = k;
}
function readsBack(): void {
  for (let i: byte = 0; i < 64; i += 1) {
    rd[i] = $AA;
    out[i] = rd[63 - i];
  }
}
function varying(): void { for (let i: byte = 0; i < 50; i += 1) { vr[i] = i + $40; } }
function look(i: byte): void { obs[i] = cl[i + 1] + 1; }
function calling(): void {
  for (let i: byte = 0; i < 40; i += 1) {
    cl[i] = $BB;
    look(i);
  }
}
function sound(): void { for (let i: byte = 0; i < 25; i += 1) { poke($D400 + i, 0); } }
function interrupted(): void {
  setIRQ(&tick);
  for (let i: byte = 0; i < 24; i += 1) { shared[i] = $CC; }
  restoreIRQ();
}
function main(): void {
  none();
  single();
  bytes255();
  bytes256();
  bytes257();
  bytes8000();
  fromMiddle();
  runLength(rz, peekw($C002));
  runLength(rt, peekw($C000));
  stopped();
  counted();
  readsBack();
  varying();
  calling();
  sound();
  interrupted();
}`;

/** Seed placed in `rd` before the program runs, distinct from every value stored. */
const seed = (index: number) => (index * 3 + 1) & 0xff;

/** Expected bytes of one array after the program, from the source's own rules. */
const EXPECTED: Readonly<Record<ArrayName, (index: number) => number>> = {
  e0: () => UNTOUCHED,
  one: (i) => (i < 1 ? 0x11 : UNTOUCHED),
  r255: (i) => (i < 255 ? 0x22 : UNTOUCHED),
  r256: (i) => (i < 256 ? 0x33 : UNTOUCHED),
  r257: (i) => (i < 257 ? 0x44 : UNTOUCHED),
  big: (i) => (i < 8000 ? 0x55 : UNTOUCHED),
  mid: (i) => (i >= 5 && i < 30 ? 0x66 : UNTOUCHED),
  rt: (i) => (i < RUN_LENGTH ? 0x77 : UNTOUCHED),
  rz: () => UNTOUCHED,
  br: (i) => (i < STOP_AT ? 0x88 : UNTOUCHED),
  cnt: (i) => (i < 50 ? 0x99 : UNTOUCHED),
  rd: () => 0xaa,
  // Element 63 - i is still the seed while it lies ahead of i.
  out: (i) => (63 - i > i ? seed(63 - i) : 0xaa),
  vr: (i) => (i + 0x40) & 0xff,
  cl: (i) => (i < 40 ? 0xbb : UNTOUCHED),
  // `look(i)` reads the element after the one just stored, which no trip has
  // reached yet, and stores one more; the last trip reads the array's spare
  // element. A fill stored ahead of the calls gives $BC, a dropped call $EE.
  obs: () => UNTOUCHED + 1,
  // Element 31 is the handler's counter and is not compared.
  shared: (i) => (i < 24 ? 0xcc : UNTOUCHED),
  results: (i) => (i === 0 ? 50 : UNTOUCHED),
};

/** Cases as the source states them: what each one shows, and the arrays it owns. */
const CASES: readonly { name: string; arrays: readonly ArrayName[] }[] = [
  { name: "a loop of length 0", arrays: ["e0"] },
  { name: "a loop of length 1", arrays: ["one"] },
  { name: "a loop of length 255", arrays: ["r255"] },
  { name: "a loop of length 256", arrays: ["r256"] },
  { name: "a loop of length 257", arrays: ["r257"] },
  { name: "a loop of length 8,000", arrays: ["big"] },
  { name: "a loop from a nonzero start", arrays: ["mid"] },
  { name: "loops with run-time lengths 270 and 0", arrays: ["rt", "rz"] },
  { name: "a loop left by break", arrays: ["br"] },
  { name: "a counter used after the loop", arrays: ["cnt", "results"] },
  { name: "a loop that also reads the array", arrays: ["rd", "out"] },
  { name: "a value that changes per trip", arrays: ["vr"] },
  { name: "a call in the body that reads the array", arrays: ["cl", "obs"] },
  { name: "an array an interrupt handler also writes", arrays: ["shared"] },
];

/** What one run left behind. */
interface Observation {
  /** The watched area, from its first byte. */
  readonly area: Uint8Array;
  /** Stored addresses among the watched registers and shared elements, in store order. */
  readonly stores: readonly number[];
  /** Labels of the build that fall inside the watched area. */
  readonly labelsInArea: readonly string[];
}

/** Write a little-endian word as two bytes. */
function word(value: number): number[] {
  return [value & 0xff, value >>> 8];
}

/** Stop before a named instruction; arm the listener before allowing execution. */
async function stopAt(monitor: ViceMonitor, address: number): Promise<void> {
  const checkpoint = await monitor.setExecuteCheckpoint(address);
  try {
    const stopped = monitor.waitForStop(30_000);
    await monitor.resume();
    expect(await stopped).toBe(address);
  } finally {
    await monitor.deleteCheckpoint(checkpoint);
  }
}

const SOUND = Array.from({ length: 25 }, (_, index) => 0xd400 + index);
const SHARED = Array.from({ length: 24 }, (_, index) => ARRAYS.shared[0] + index);

/** Build the program, run it once in VICE, and return what it left behind. */
async function runProgram(mode: (typeof MODES)[number]): Promise<Observation> {
  return withProfileProject(SOURCE, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization: mode });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const artifacts = await readProfileArtifacts(built);
    const ours = new Set(Object.values(ARRAYS).map(([address]) => address));
    const labelsInArea = [...labelAddresses(artifacts.labels)]
      .filter(([, address]) => address >= AREA_START && address < AREA_END && !ours.has(address))
      .map(([label, address]) => `${label} = ${hex4(address)}`);
    const runtime = await startVice(
      join(built.generation.directory, built.generation.primaryArtifact),
      100_000_000,
      PROFILE,
      false,
      false,
    );
    if ("kind" in runtime) throw new Error(`VICE observation is Unknown: ${runtime.reason}`);
    const { monitor } = runtime;
    try {
      await stopAt(monitor, PROGRAM_ENTRY);
      await monitor.writeMemory(
        0xc000,
        Uint8Array.from([...word(RUN_LENGTH), ...word(0), STOP_AT]),
      );
      await monitor.writeMemory(AREA_START, new Uint8Array(AREA_END - AREA_START).fill(UNTOUCHED));
      await monitor.writeMemory(
        ARRAYS.rd[0],
        Uint8Array.from({ length: ARRAYS.rd[1] }, (_, index) => seed(index)),
      );
      monitor.takeCheckpointHits();
      const watched = new Map<number, number>();
      for (const address of [...SOUND, ...SHARED])
        watched.set(await monitor.setAccessTracepoint(address, "store"), address);
      await stopAt(monitor, BASIC_SYS_RETURN);
      const stores = monitor
        .takeCheckpointHits()
        .flatMap((hit) => (watched.has(hit) ? [watched.get(hit)!] : []));
      const area = await monitor.readMemory(AREA_START, AREA_END - 1);
      return { area, stores, labelsInArea };
    } finally {
      await stopVice(runtime);
    }
  });
}

/** The bytes of one array plus one byte on each side, read from the area. */
function slice(area: Uint8Array, name: ArrayName): number[] {
  const [address, size] = ARRAYS[name];
  return [...area.subarray(address - 1 - AREA_START, address + size + 1 - AREA_START)];
}

/** The same span as expected. */
function expected(name: ArrayName): number[] {
  const [, size] = ARRAYS[name];
  return [
    UNTOUCHED,
    ...Array.from({ length: size }, (_, index) => EXPECTED[name](index)),
    UNTOUCHED,
  ];
}

/** Show a span of bytes compactly in a failure message. */
function show(bytes: readonly number[]): string {
  return bytes.map((byte) => byte.toString(16).padStart(2, "0")).join(" ");
}

describe.sequential("fill loop values in PAL 6581 VICE", () => {
  describe.each(MODES)("%s", (mode) => {
    let observed: Observation = { area: new Uint8Array(), stores: [], labelsInArea: [] };
    beforeAll(async () => {
      observed = await runProgram(mode);
    }, 180_000);

    it("should keep the gaps between the arrays free of other storage", () => {
      expect(observed.labelsInArea).toEqual([]);
    });

    it("should change no byte outside the arrays", () => {
      const inside = new Set<number>();
      for (const [address, size] of Object.values(ARRAYS))
        for (let offset = 0; offset < size; offset += 1) inside.add(address + offset);
      const changed = [...observed.area.entries()]
        .filter(([offset, byte]) => !inside.has(AREA_START + offset) && byte !== UNTOUCHED)
        .map(([offset, byte]) => `${hex4(AREA_START + offset)}=${byte.toString(16)}`);
      expect(changed).toEqual([]);
    });

    for (const { name, arrays } of CASES) {
      it(`should store exactly the source's values for ${name}`, () => {
        for (const array of arrays) {
          let actual = slice(observed.area, array);
          let wanted = expected(array);
          if (array === "shared") {
            // The handler's own counter, the array's last element, varies with timing.
            actual = actual.slice(0, -2).concat(actual.at(-1)!);
            wanted = wanted.slice(0, -2).concat(wanted.at(-1)!);
          }
          expect(show(actual), array).toBe(show(wanted));
        }
      });
    }

    it("should write the sound registers once each, in ascending order", () => {
      expect(observed.stores.filter((address) => address >= 0xd400).map(hex4)).toEqual(
        SOUND.map(hex4),
      );
    });

    it("should write the interrupt-shared elements once each, in ascending order", () => {
      expect(observed.stores.filter((address) => address < 0xd400).map(hex4)).toEqual(
        SHARED.map(hex4),
      );
    });
  });
});
