import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cachedBuildProject } from "../build-cache.js";
import { profileRecord, profileRecords, withProfileProject } from "../rd05/profile-fixture.js";
import { sourceLibraryProfiles } from "../rd05/source-library-fixture.js";

/**
 * A runtime-count shift leaves its result in the accumulator on every path out
 * of its loop, and the only consumer is the next whole-byte store. Staging that
 * byte in a temporary and reading it straight back is pure traffic.
 */
const leftShift = `module Game;
let seed: byte = 7;
let answer: byte = 0;
function main(): void {
  let count: byte = seed & 7;
  answer = 1 << count;
}`;

/** The same delivery with the opposite direction. */
const rightShift = `module Game;
let seed: byte = 7;
let answer: byte = 0;
function main(): void {
  let count: byte = seed & 7;
  answer = byte(128) >> count;
}`;

/** An unproved count keeps its saturation arm, which reaches the same delivery. */
const unboundedShift = `module Game;
let seed: byte = 7;
let answer: byte = 0;
function main(): void {
  answer = 1 << seed;
}`;

/** Two readers take the shifted byte, one after the other. */
const twoReaders = `module Game;
let seed: byte = 7;
let answer: byte = 0;
let other: byte = 0;
function main(): void {
  let count: byte = seed & 7;
  let shifted: byte = 1 << count;
  answer = shifted;
  other = shifted;
}`;

/**
 * A live handler is installed around the shift, so the restore sequence runs
 * next and saves the whole status register. It pulls the same byte straight
 * back, so the flags the delivered store leaves behind reach the same place
 * they would have without the pair.
 */
const installedHandler = `module Game;
import { setIRQ, restoreIRQ } from c64.system;
let seed: byte = 7;
let answer: byte = 0;
let ticks: byte = 0;
interrupt function tick(): void { ticks = ticks + 1; }
function main(): void {
  setIRQ(&tick);
  let count: byte = seed & 7;
  answer = 1 << count;
  restoreIRQ();
}`;

/** An ordinary callee's delivery ends at a return, and every caller ignores the flags. */
const calledFunction = `module Game;
let seed: byte = 7;
let answer: byte = 0;
function apply(): void {
  let count: byte = seed & 7;
  answer = 1 << count;
}
function main(): void { apply(); }`;

/**
 * The profiles whose optimized builds keep a value already held in a register
 * instead of loading it again. The other profiles keep the earlier output.
 */
const KNOWN_VALUE_PROFILES: readonly string[] = [
  "c64-pal-prg-kernal-6581",
  "c64-pal-prg-kernal-8580",
];

const READERS = ["b65_Game_answer_", "b65_Game_other_"];

/**
 * Instructions of one generated routine, without labels, origins or comments.
 * The assembler's operand-width hint is dropped and generated label identities
 * are collapsed, so nothing here depends on a chosen address or encoding.
 */
async function routine(directory: string, name: string): Promise<readonly string[]> {
  const lines = (await readFile(join(directory, ".asm"), "utf8")).split("\n");
  const body: string[] = [];
  let inside = false;
  for (const line of lines) {
    if (new RegExp(`^b65_Game_${name}_`, "u").test(line)) {
      inside = true;
      continue;
    }
    if (inside && /^b65_/u.test(line) && !line.includes(`_${name}_`)) break;
    const text = line.trim();
    if (!inside || text.length === 0 || text.startsWith(";") || text.startsWith("*")) continue;
    body.push(text.replace(/^(\w+)\+\d+/u, "$1").replace(/_[0-9a-f]{8}[0-9a-f]*/gu, "_"));
  }
  if (body.length === 0) throw new Error(`Missing generated routine Game.${name}`);
  return body;
}

/** Build one source on one profile at one goal and read the named routine. */
async function build(
  source: string,
  profile: string,
  optimization: "none" | "balanced" | "speed" | "size",
  options: { readonly routine?: string; readonly boundsCheck?: boolean } = {},
): Promise<readonly string[]> {
  return withProfileProject(source, profile, async (project) => {
    const built = await cachedBuildProject({
      project,
      optimization,
      ...(options.boundsCheck === undefined ? {} : { boundsCheck: options.boundsCheck }),
    });
    if (built.kind !== "success")
      throw new Error(`Build failed: ${JSON.stringify(built.diagnostics)}`);
    return routine(built.generation.directory, options.routine ?? "main");
  });
}

/** Main of a size build with the compiler's own storage from the published memory record. */
async function buildWithStorage(source: string, profile: string) {
  return withProfileProject(source, profile, async (project) => {
    const built = await cachedBuildProject({ project, optimization: "size" });
    if (built.kind !== "success")
      throw new Error(`Build failed: ${JSON.stringify(built.diagnostics)}`);
    const { directory } = built.generation;
    const memory = profileRecord(
      JSON.parse(await readFile(join(directory, ".memory.json"), "utf8")),
    );
    const storage = profileRecords(memory.intervals)
      .filter(
        ({ addressSpaceId, kind }) =>
          addressSpaceId === "cpu16" && ["sfa", "zeroPage", "scratch"].includes(String(kind)),
      )
      .map(({ start, size }) => ({ start: Number(start), size: Number(size) }));
    return { body: await routine(directory, "main"), storage };
  });
}

/**
 * Whether an operand is a compiler home: a numbered address in the compiler's
 * own storage, never the processor port at `$00`/`$01` or the I/O area.
 */
function compilerHome(storage: readonly { readonly start: number; readonly size: number }[]) {
  return (operand: string): boolean => {
    const hex = /^\$([0-9a-f]{2,4})$/u.exec(operand)?.[1];
    const address = hex === undefined ? -1 : Number.parseInt(hex, 16);
    if (address < 2 || (address >= 0xd000 && address <= 0xdfff)) return false;
    return storage.some(({ start, size }) => address >= start && address < start + size);
  };
}

/**
 * Why both readers would not receive the shifted byte, or `undefined` when
 * they do. The window runs from the end of the shift loop to the later reader
 * store and may hold only stores, to the readers or to at most one compiler
 * home, and reloads of that home after it was stored, with at most one store
 * of that home directly followed by its reload.
 */
function readerWindowFault(
  window: readonly string[],
  isHome: (operand: string) => boolean,
): string | undefined {
  const staged = new Set<string>();
  for (const line of window) {
    const store = /^sta (.+)$/u.exec(line)?.[1];
    const reload = /^lda (.+)$/u.exec(line)?.[1];
    if (store !== undefined && READERS.includes(store)) continue;
    if (store !== undefined && !isHome(store)) return `${line} is not a store to a compiler home`;
    if (store !== undefined) staged.add(store);
    else if (reload === undefined || !staged.has(reload)) return `${line} between the readers`;
    if (staged.size > 1) return "more than one staging home";
  }
  if (stagedPairs(window).length > 1) return "more than one staging store and reload";
  return READERS.every((reader) => window.includes(`sta ${reader}`))
    ? undefined
    : "a reader is missing";
}

/**
 * The instruction that receives the shifted byte: the shift loop is always one
 * shift, one `dex` and one backward branch, whatever follows it is the delivery.
 */
function delivery(body: readonly string[]): string {
  const shift = body.findIndex((line) => line === "asl" || line === "lsr");
  if (shift < 0) throw new Error("Missing the runtime-count shift loop");
  expect(body.slice(shift + 1, shift + 3)).toEqual(["dex", expect.stringMatching(/^bne /u)]);
  const delivered = body[shift + 3];
  if (delivered === undefined) throw new Error("Missing the instruction after the shift loop");
  return delivered;
}

/** Every adjacent store and reload of one identical operand still in the routine. */
function stagedPairs(body: readonly string[]): readonly string[] {
  const pairs: string[] = [];
  for (let at = 0; at + 1 < body.length; at += 1) {
    const [store, load] = [body[at]!, body[at + 1]!];
    const operand = /^sta (.+)$/u.exec(store)?.[1];
    if (operand !== undefined && load === `lda ${operand}`) pairs.push(operand);
  }
  return pairs;
}

describe.each(sourceLibraryProfiles)("runtime-count shift result delivery on %s", (profile) => {
  it("should store a left-shifted result straight into its destination in size mode", async () => {
    const body = await build(leftShift, profile, "size");
    expect(delivery(body)).toBe("sta b65_Game_answer_");
    expect(stagedPairs(body)).toEqual([]);
  }, 120_000);

  it.each([
    { label: "left shift", source: leftShift, options: {} },
    {
      label: "left shift with bounds checks",
      source: leftShift,
      options: { boundsCheck: true },
    },
    { label: "right shift", source: rightShift, options: {} },
    { label: "unbounded shift", source: unboundedShift, options: {} },
    { label: "shift under a handler", source: installedHandler, options: {} },
    { label: "called shift", source: calledFunction, options: { routine: "apply" } },
  ])(
    "should use the selected $label delivery in balanced mode",
    async ({ source, options }) => {
      const body = await build(source, profile, "balanced", options);
      const reference = await build(source, profile, "none", options);
      const delivered = delivery(body);
      if (source === unboundedShift) {
        expect(delivered).toBe("sta b65_Game_answer_");
        expect(stagedPairs(body)).toEqual([]);
        const staged = delivery(reference);
        expect(staged).toMatch(/^sta \$[0-9a-f]+$/u);
        expect(stagedPairs(reference)).toEqual([staged.slice(4)]);
        const shiftAt = reference.findIndex((line) => line === "asl");
        expect(shiftAt).toBeGreaterThanOrEqual(0);
        expect(reference.slice(shiftAt + 3, shiftAt + 5)).toEqual([
          staged,
          `lda ${staged.slice(4)}`,
        ]);
        expect(body).toEqual([...reference.slice(0, shiftAt + 3), ...reference.slice(shiftAt + 5)]);
        return;
      }
      expect(delivered).toMatch(/^sta \$[0-9a-f]+$/u);
      expect(stagedPairs(body)).toEqual([delivered.slice(4)]);
      expect(body).toEqual(reference);
    },
    120_000,
  );

  it("should store a right-shifted result straight into its destination in size mode", async () => {
    const body = await build(rightShift, profile, "size");
    expect(delivery(body)).toBe("sta b65_Game_answer_");
    expect(stagedPairs(body)).toEqual([]);
  }, 120_000);

  it("should deliver the same way at the speed and size goals", async () => {
    const [speed, size] = await Promise.all([
      build(leftShift, profile, "speed"),
      build(leftShift, profile, "size"),
    ]);
    expect(delivery(speed)).toBe("sta b65_Game_answer_");
    expect(delivery(size)).toBe("sta b65_Game_answer_");
  }, 120_000);

  it("should deliver the same way with bounds checks enabled in size mode", async () => {
    const body = await build(leftShift, profile, "size", { boundsCheck: true });
    expect(delivery(body)).toBe("sta b65_Game_answer_");
    expect(stagedPairs(body)).toEqual([]);
  }, 120_000);

  it("should deliver an unproved count's result directly as well in size mode", async () => {
    const body = await build(unboundedShift, profile, "size");
    expect(delivery(body)).toBe("sta b65_Game_answer_");
    expect(stagedPairs(body)).toEqual([]);
  }, 120_000);

  it("should keep the canonical reference staging the result", async () => {
    const body = await build(leftShift, profile, "none");
    const delivered = delivery(body);
    expect(delivered).toMatch(/^sta \$[0-9a-f]+$/u);
    expect(stagedPairs(body)).toEqual([delivered.slice(4)]);
  }, 120_000);

  it("should deliver the shifted byte to both readers in size mode", async () => {
    if (!KNOWN_VALUE_PROFILES.includes(profile)) {
      const body = await build(twoReaders, profile, "size");
      expect(delivery(body)).toMatch(/^sta \$[0-9a-f]+$/u);
      expect(stagedPairs(body)).toHaveLength(1);
      return;
    }
    // Here the byte may stay in A for the second reader instead of being reloaded.
    const { body, storage } = await buildWithStorage(twoReaders, profile);
    delivery(body); // Checks the loop: one shift, one `dex`, one backward branch.
    const start = body.indexOf("asl") + 3;
    const end = Math.max(...READERS.map((reader) => body.indexOf(`sta ${reader}`)));
    expect(readerWindowFault(body.slice(start, end + 1), compilerHome(storage))).toBeUndefined();
  }, 120_000);

  it("should deliver directly under an installed handler in size mode", async () => {
    const body = await build(installedHandler, profile, "size");
    expect(delivery(body)).toBe("sta b65_Game_answer_");
    expect(stagedPairs(body)).toEqual([]);
  }, 120_000);

  it("should deliver directly where the path ends at a return in size mode", async () => {
    const body = await build(calledFunction, profile, "size", { routine: "apply" });
    expect(delivery(body)).toBe("sta b65_Game_answer_");
    expect(stagedPairs(body)).toEqual([]);
  }, 120_000);
});

it("refuses a reload outside a compiler home and a second staging home", () => {
  // Even a record claiming all memory cannot make the port or I/O a home.
  const home = compilerHome([{ start: 0, size: 0x10000 }]);
  const answer = `sta ${READERS[0]}`;
  const other = `sta ${READERS[1]}`;
  expect(readerWindowFault(["sta $02", answer, "lda $02", other], home)).toBeUndefined();
  for (const wrong of [
    ["sta $d020", answer, "lda $d020", other],
    ["sta $01", answer, "lda $01", other],
    ["sta $02", "sta $03", answer, "lda $03", other],
    ["sta $02", "lda $02", "sta $02", "lda $02", answer, other],
    [answer, `lda ${READERS[0]}`, other],
  ])
    expect(readerWindowFault(wrong, home), wrong.join("; ")).toBeDefined();
});
