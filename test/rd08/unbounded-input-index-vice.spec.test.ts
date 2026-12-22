import { buildProject } from "@blend65/compiler";
import { beforeAll, expect, it } from "vitest";
import { profileSpan, readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { withLibraryVice } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
/** The two raw input bytes, low then high, that form the index. */
const INPUT = 0xc100;
const BUFFER = 0x4000;
const BUFFER_BYTES = 4096;
const TICK = 0x3000;
/** Pre-run filler; neither mask bit is set in it. */
const SENTINEL = 0x40;

/** The game loop that every build enters after its startup call. */
const MAIN = `function main(): void {
  asm_sei();
  plot(1);
  while (true) {
    plot(2);
    tick = tick + 1;
  }
}`;

/**
 * A routine called before and inside a never-returning game loop sets bits in
 * a 4,096-byte placed buffer at an index assembled from two raw input bytes.
 * Unmasked, the word index can address any byte of memory, including I/O
 * registers that a read-modify-write would read, so no cycle claim is sound.
 * Masked to the buffer's length, every access stays inside the buffer.
 * Keep this source identical to the host witness.
 */
function source(masked: boolean): string {
  const index = "word(peek($C100)) | (word(peek($C101)) << 8)";
  return `module Game;
place(at: $4000) let buffer: byte[4096];
place(at: $3000) let tick: byte;
function plot(mask: byte): void {
  let index: word = ${masked ? `(${index}) & 4095` : index};
  buffer[index] |= mask;
}
${MAIN}
`;
}

/**
 * Input words for the startup call and for the first loop iteration. Both
 * land inside the buffer; the masked program's words carry high bits that the
 * mask removes.
 */
const RUNS = {
  unmasked: { masked: false, startup: 0x0123, iteration: 0x0456 },
  masked: { masked: true, startup: 0xf123, iteration: 0x7456 },
} as const;
type ProgramName = keyof typeof RUNS;

/** Buffer contents and loop counter at one observation point. */
interface Snapshot {
  readonly buffer: Uint8Array;
  readonly tick: number;
  readonly stack: number;
}
const observations = new Map<string, { startup: Snapshot; iteration: Snapshot }>();

/** The loop-body anchor in main, resolved through assembled labels. */
function loopAnchor(labels: string, text: string): number {
  const span = profileSpan(text, MAIN);
  const prefix = `function:src/game.blend:${span.start}:${span.end}:`;
  const anchors = [...labels.matchAll(/^\s*(\S+)\s*=\s*\$([0-9a-f]+)/gimu)].flatMap((match) => {
    const suffix = /_block_\d+_([0-9a-f]+)$/u.exec(match[1]!);
    if (suffix === null) return [];
    const id = Buffer.from(suffix[1]!, "hex").toString("utf8");
    return id.startsWith(prefix) && /^b\d+:while-body$/u.test(id.slice(prefix.length))
      ? [Number.parseInt(match[2]!, 16)]
      : [];
  });
  expect(anchors, "main's loop body has one assembled anchor").toHaveLength(1);
  return anchors[0]!;
}

/** Buffer bytes the source writes: each call ORs its mask into the indexed byte. */
function expectedBuffer(writes: readonly (readonly [index: number, mask: number])[]): Uint8Array {
  const bytes = new Uint8Array(BUFFER_BYTES).fill(SENTINEL);
  for (const [index, mask] of writes) bytes[index & (BUFFER_BYTES - 1)]! |= mask;
  return bytes;
}

// Only the build balanced selects is run; each launch is serial.
beforeAll(async () => {
  for (const [name, run] of Object.entries(RUNS) as [ProgramName, (typeof RUNS)[ProgramName]][]) {
    const text = source(run.masked);
    await withProfileProject(text, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization: "balanced" });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      const anchor = loopAnchor(artifacts.labels, text);
      // The journey stops at the startup entry before this callback runs.
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        await monitor.writeMemory(BUFFER, new Uint8Array(BUFFER_BYTES).fill(SENTINEL));
        await monitor.writeMemory(TICK, Uint8Array.of(0));
        await monitor.writeMemory(INPUT, Uint8Array.of(run.startup & 0xff, run.startup >> 8));
        const snapshot = async (): Promise<Snapshot> => ({
          buffer: await monitor.readMemory(BUFFER, BUFFER + BUFFER_BYTES - 1),
          tick: (await monitor.readMemory(TICK, TICK))[0]!,
          stack: (await monitor.readCpuRegisters()).sp,
        });
        await stopAt(anchor);
        const startup = await snapshot();
        await monitor.writeMemory(INPUT, Uint8Array.of(run.iteration & 0xff, run.iteration >> 8));
        await stopAt(anchor);
        observations.set(name, { startup, iteration: await snapshot() });
      });
    });
  }
}, 300_000);

it.each(Object.keys(RUNS) as ProgramName[])(
  "should set exactly the indexed bits in the balanced %s build",
  (name) => {
    const result = observations.get(name);
    if (result === undefined) throw new Error(`Missing ${name} observation`);
    const run = RUNS[name];
    // Startup ORs 1 into the startup word's cell; one loop pass ORs 2 into the
    // iteration word's cell and advances the counter.
    expect(result.startup.buffer, "buffer at the first loop-body arrival").toEqual(
      expectedBuffer([[run.startup, 1]]),
    );
    expect(result.startup.tick, "counter before the first pass").toBe(0);
    expect(result.iteration.buffer, "buffer after one pass").toEqual(
      expectedBuffer([
        [run.startup, 1],
        [run.iteration, 2],
      ]),
    );
    expect(result.iteration.tick, "counter after one pass").toBe(1);
    expect(result.iteration.stack, "one pass leaves the stack balanced").toBe(result.startup.stack);
  },
);
