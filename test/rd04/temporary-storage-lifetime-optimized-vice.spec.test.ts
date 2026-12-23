import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { withLibraryVice } from "../rd05/source-library-fixture.js";

/**
 * Repeated steps that reuse private storage must still compute each step's
 * value, make each call, and touch each input and output exactly once, in
 * source order. Every shape runs with two and with eight repetitions in
 * every mode, and each step is checked before the next one can overwrite it.
 */

const PROFILE = "c64-pal-prg-kernal-8580";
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
const MODES = ["none", "size", "speed", "balanced"] as const;
const COUNTS = [2, 8] as const;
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
 * Seed every case and observe every result before a later step can overwrite it.
 * Range tracepoints count both word lanes without imposing an unspecified lane order.
 */
async function expectExecution(monitor: ViceMonitor, shape: Shape, count: 2 | 8): Promise<void> {
  const byteWidth = width(shape);
  for (let index = 0; index < count; index += 1) {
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
  for (let index = 0; index < count; index += 1) {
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
  for (let index = 0; index < count; index += 1) {
    const label = `${shape}, repetition ${index + 1} of ${count}`;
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
  expect(await observe(monitor, done), "No extra volatile accesses after the last step").toEqual(
    [],
  );
  expect(await monitor.readMemory(DONE, DONE), "The repeated function returns to main").toEqual(
    Uint8Array.of(1),
  );
}

describe.sequential("repeated step values in PAL 8580 VICE", () => {
  for (const shape of SHAPES)
    for (const count of COUNTS)
      it.sequential.each(MODES)(
        `should compute every ${shape} step of ${count} repetitions in %s`,
        async (optimization) => {
          await withProfileProject(source(shape, count), PROFILE, async (project) => {
            const built = await buildProject({ project, optimization });
            if (built.kind !== "success")
              throw new Error(`Public build setup failed: ${JSON.stringify(built.diagnostics)}`);
            const artifacts = await readProfileArtifacts(built);
            await withLibraryVice(built, artifacts, PROFILE, async (monitor) => {
              await expectExecution(monitor, shape, count);
            });
          });
        },
        120_000,
      );
});
