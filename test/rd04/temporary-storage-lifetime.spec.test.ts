import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import {
  buildProfileSource,
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import type { LibraryArtifacts } from "../rd05/source-library-fixture.js";
import { withLibraryVice } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const ROUTINE = "src/game.blend::Game.exercise";
const LEFT = 0xc000;
const RIGHT = 0xc040;
const OUTPUT = 0xc100;
const STEP = 0xc1fd;
const DONE = 0xc1fe;
const COUNTER = 0xc1ff;
const WORD_INPUTS = [0x00ff, 0xffff, 0x8001, 0x1234, 0, 1, 0x1fff, 0xabcd];
const WORD_ADDENDS = [1, 1, 0x8000, 0xedcc, 0xffff, 0x00ff, 1, 0x5432];
const BYTE_INPUTS = [0xff, 0, 0x7f, 0x80, 0xfe, 1, 0x55, 0xaa];
const SHAPES = ["word-sum", "byte-across-call", "word-shift-across-call"] as const;
type Shape = (typeof SHAPES)[number];

/** Render fixed addresses so each repetition reads a different, externally seeded input. */
function address(value: number): string {
  return `$${value.toString(16).toUpperCase()}`;
}

/** Return the width of the intermediate whose lifetime is under test. */
function width(shape: Shape): number {
  return shape === "byte-across-call" ? 1 : 2;
}

/**
 * Keep helper bodies identical between builds; only the number of independent steps changes.
 * The marker follows the complete result store, so observation assumes no word-lane order.
 */
function source(shape: Shape, count: 2 | 8): string {
  const statements = Array.from({ length: count }, (_, index) => {
    const input = address(LEFT + width(shape) * index);
    const output = address(OUTPUT + width(shape) * index);
    if (shape === "word-sum")
      return `  sink(peekw(${input}) + peekw(${address(RIGHT + 2 * index)}));`;
    const declaration =
      shape === "byte-across-call"
        ? `let t${index}: byte = peek(${input}) + 1;`
        : `let t${index}: word = peekw(${input}) << 3;`;
    const store = shape === "byte-across-call" ? "poke" : "pokew";
    return `  ${declaration}
  note();
  ${store}(${output}, t${index});
  poke(${address(STEP)}, 1);`;
  }).join("\n");
  const helper =
    shape === "word-sum"
      ? `function sink(v: word): void {
  pokew(${address(OUTPUT)}, v);
  poke(${address(STEP)}, 1);
}`
      : `function note(): void {
  poke(${address(COUNTER)}, peek(${address(COUNTER)}) + 1);
}`;
  return `module Game;
${helper}

function exercise(): void {
${statements}
}

function main(): void {
  exercise();
  poke(${address(DONE)}, 1);
}`;
}

/**
 * Recognize direct function ownership and the public JSON-encoded overlay membership.
 * Malformed overlay evidence is a setup failure, never an empty storage measurement.
 */
function ownsExercise(value: unknown): boolean {
  const owner = profileRecord(value);
  if (owner.kind !== "function") return false;
  if (typeof owner.id !== "string") throw new TypeError("Missing function storage identity");
  if (owner.id === ROUTINE) return true;
  if (!owner.id.startsWith("overlay:")) return false;
  const members: unknown = JSON.parse(owner.id.slice("overlay:".length));
  if (!Array.isArray(members) || !members.every((member) => typeof member === "string"))
    throw new TypeError("Overlay membership must be a JSON array of function identities");
  return members.includes(ROUTINE);
}

/** Sum physical private homes, not compiler reservations or duplicate VIC projections. */
function privateStorage(artifacts: LibraryArtifacts): { bytes: number; zeroPageBytes: number } {
  expect(artifacts.memory).toMatchObject({ profileId: PROFILE, acmeReconciled: true });
  const intervals = profileRecords(artifacts.memory.intervals);
  expect(intervals.some((interval) => interval.addressSpaceId === "cpu16")).toBe(true);
  let bytes = 0;
  let zeroPageBytes = 0;
  for (const interval of intervals) {
    if (
      interval.addressSpaceId !== "cpu16" ||
      interval.mutability !== "mutable" ||
      (interval.kind !== "sfa" && interval.kind !== "zeroPage") ||
      !ownsExercise(interval.owner)
    )
      continue;
    const { size, start, end } = interval;
    if (
      typeof size !== "number" ||
      !Number.isInteger(size) ||
      size <= 0 ||
      typeof start !== "number" ||
      !Number.isInteger(start) ||
      typeof end !== "number" ||
      !Number.isInteger(end) ||
      end - start !== size
    )
      throw new TypeError("Private storage requires a positive integral physical interval");
    bytes += size;
    if (interval.kind === "zeroPage") zeroPageBytes += size;
  }
  return { bytes, zeroPageBytes };
}

/** Encode the independent arithmetic oracle in little-endian bytes. */
function encoded(value: number, byteWidth: number): Uint8Array {
  return byteWidth === 1
    ? Uint8Array.of(value & 0xff)
    : Uint8Array.of(value & 0xff, (value >>> 8) & 0xff);
}

/** Resume to one marker and retain all non-stopping accesses in their observed order. */
async function observe(monitor: ViceMonitor, checkpoint: number): Promise<readonly number[]> {
  await Promise.all([monitor.waitForStop(), monitor.resume()]);
  const hits = monitor.takeCheckpointHits();
  expect(hits.at(-1), "Execution reaches the expected completion marker").toBe(checkpoint);
  return hits.slice(0, -1);
}

/**
 * Seed eight distinct cases and observe every result before a later step can overwrite it.
 * Range tracepoints count both word lanes without imposing an unspecified lane order.
 */
async function expectExecution(monitor: ViceMonitor, shape: Shape): Promise<void> {
  const byteWidth = width(shape);
  for (let index = 0; index < 8; index += 1) {
    await monitor.writeMemory(
      LEFT + byteWidth * index,
      encoded(shape === "byte-across-call" ? BYTE_INPUTS[index]! : WORD_INPUTS[index]!, byteWidth),
    );
    if (shape === "word-sum")
      await monitor.writeMemory(RIGHT + 2 * index, encoded(WORD_ADDENDS[index]!, 2));
  }
  await monitor.writeMemory(OUTPUT, new Uint8Array(16).fill(0xa5));
  await monitor.writeMemory(COUNTER, Uint8Array.of(0));
  const step = await monitor.setStoreCheckpoint(STEP);
  const done = await monitor.setStoreCheckpoint(DONE);
  const counterRead = await monitor.setAccessTracepoint(COUNTER, "load");
  const counterWrite = await monitor.setAccessTracepoint(COUNTER, "store");
  const sharedOutput =
    shape === "word-sum"
      ? await monitor.setAccessTracepointRange(OUTPUT, OUTPUT + 1, "store")
      : undefined;
  const traces: number[][] = [];
  for (let index = 0; index < 8; index += 1) {
    const input = LEFT + byteWidth * index;
    const read = await monitor.setAccessTracepointRange(input, input + byteWidth - 1, "load");
    const expected = new Array<number>(byteWidth).fill(read);
    if (shape === "word-sum") {
      const right = RIGHT + 2 * index;
      const secondRead = await monitor.setAccessTracepointRange(right, right + 1, "load");
      if (sharedOutput === undefined) throw new Error("Missing shared word output tracepoint");
      expected.push(secondRead, secondRead, sharedOutput, sharedOutput);
    } else {
      const output = OUTPUT + byteWidth * index;
      const write = await monitor.setAccessTracepointRange(output, output + byteWidth - 1, "store");
      expected.push(counterRead, counterWrite, ...new Array<number>(byteWidth).fill(write));
    }
    traces.push(expected);
  }
  monitor.takeCheckpointHits();
  for (let index = 0; index < 8; index += 1) {
    const label = `${shape}, repetition ${index + 1}`;
    expect(await observe(monitor, step), `${label}: exact volatile access order and count`).toEqual(
      traces[index],
    );
    const value =
      shape === "word-sum"
        ? WORD_INPUTS[index]! + WORD_ADDENDS[index]!
        : shape === "byte-across-call"
          ? BYTE_INPUTS[index]! + 1
          : WORD_INPUTS[index]! * 8;
    const output = shape === "word-sum" ? OUTPUT : OUTPUT + byteWidth * index;
    expect(await monitor.readMemory(output, output + byteWidth - 1), `${label}: value`).toEqual(
      encoded(value, byteWidth),
    );
    expect(await monitor.readMemory(COUNTER, COUNTER), `${label}: call effects`).toEqual(
      Uint8Array.of(shape === "word-sum" ? 0 : index + 1),
    );
  }
  expect(await observe(monitor, done), "No extra volatile accesses after the eighth step").toEqual(
    [],
  );
  expect(await monitor.readMemory(DONE, DONE), "The repeated function returns to main").toEqual(
    Uint8Array.of(1),
  );
}

for (const shape of SHAPES) {
  // Sequential intermediates reuse private storage without changing values or effect order.
  it.sequential.each(["none", "size"] as const)(
    `${shape} reuses private storage from two to eight repetitions with %s optimization`,
    async (optimization) => {
      const small = privateStorage(
        await buildProfileSource(source(shape, 2), PROFILE, optimization),
      );
      await withProfileProject(source(shape, 8), PROFILE, async (project) => {
        const built = await buildProject({ project, optimization });
        if (built.kind !== "success")
          throw new Error(`Public build setup failed: ${JSON.stringify(built.diagnostics)}`);
        const artifacts = await readProfileArtifacts(built);
        const large = privateStorage(artifacts);
        expect.soft(large, `${shape}: private RAM and zero-page use must not grow`).toEqual(small);
        // Soft storage assertions keep the independent runtime oracle active even on a storage failure.
        await withLibraryVice(built, artifacts, PROFILE, async (monitor) => {
          await expectExecution(monitor, shape);
        });
      });
    },
    120_000,
  );
}
