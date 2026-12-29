import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runPrg } from "../../packages/compiler/test-support/mos6502-model.js";
import { cachedBuildProject } from "../build-cache.js";
import { withProfileProject } from "../rd05/profile-fixture.js";
import { sourceLibraryProfiles } from "../rd05/source-library-fixture.js";

/**
 * One module byte is read, stored somewhere else, and read again. A store writes
 * neither the accumulator nor any flag, so the second read fetches a byte the
 * processor already holds, with N and Z already describing it.
 */
const twoPlainReads = `module Game;
let seed: byte = 7;
let first: byte = 0;
let second: byte = 0;
function main(): void {
  first = seed;
  second = seed;
}`;

/** The repeated read feeds arithmetic rather than another bare store. */
const maskedSecondRead = `module Game;
let seed: byte = 7;
let value: byte = 0;
let masked: byte = 0;
function main(): void {
  value = seed;
  masked = seed & 7;
}`;

/** The shape as reported: a shifted operand and its masked count share one source. */
const shiftedOperand = `module Game;
let seed: byte = 7;
let answer: byte = 0;
function main(): void {
  let value: byte = seed;
  let count: byte = seed & 7;
  answer = value << count;
}`;

/** The intervening store writes the very byte the second read names. */
const storeToSource = `module Game;
let seed: byte = 7;
let answer: byte = 0;
function main(): void {
  let value: byte = seed;
  seed = 3;
  answer = seed & 7;
  answer = answer + value;
}`;

/** A callee stands between the reads and may write anything it can reach. */
const callBetween = `module Game;
let seed: byte = 7;
let answer: byte = 0;
let other: byte = 0;
function bump(): void { other = other + 1; }
function main(): void {
  let value: byte = seed;
  bump();
  let count: byte = seed & 7;
  answer = value << count;
}`;

/** A live handler can run between the two reads and write the source. */
const installedHandler = `module Game;
import { setIRQ, restoreIRQ } from c64.system;
let seed: byte = 7;
let answer: byte = 0;
let ticks: byte = 0;
interrupt function tick(): void { ticks = ticks + 1; }
function main(): void {
  setIRQ(&tick);
  let value: byte = seed;
  let count: byte = seed & 7;
  answer = value << count;
  restoreIRQ();
}`;

/** A hardware register read is two bus accesses by contract, not one value twice. */
const volatileSource = `module Game;
let first: byte = 0;
let second: byte = 0;
function main(): void {
  first = peek($d012);
  second = peek($d012);
}`;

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
  options: { readonly boundsCheck?: boolean } = {},
): Promise<readonly string[]> {
  return withProfileProject(source, profile, async (project) => {
    const built = await cachedBuildProject({
      project,
      optimization,
      ...(options.boundsCheck === undefined ? {} : { boundsCheck: options.boundsCheck }),
    });
    if (built.kind !== "success")
      throw new Error(`Build failed: ${JSON.stringify(built.diagnostics)}`);
    return routine(built.generation.directory, "main");
  });
}

/**
 * The profiles whose optimized builds keep a value already held in a register
 * instead of loading it again. The other profiles keep the earlier output.
 */
const KNOWN_VALUE_PROFILES: readonly string[] = [
  "c64-pal-prg-kernal-6581",
  "c64-pal-prg-kernal-8580",
];

/** Loads of the source allowed there after a store to it: the earlier two, or one fewer. */
const LOADS_AFTER_STORE = [1, 2];

/** The same source ending in an endless loop, so a model run can stop after a fixed time. */
function stopping(source: string): string {
  return source.replace(/\}$/u, "  while (true) {}\n}");
}

/** The address of the one generated label `b65_<name>_<identity>`, if there is one. */
function labelAddress(labels: string, name: string): number | undefined {
  const pattern = new RegExp(`^\\s*b65_${name}_[0-9a-f]+\\s*=\\s*\\$([0-9a-f]+)`, "gimu");
  const found = [...labels.matchAll(pattern)];
  if (found.length > 1) throw new Error(`More than one label for ${name}`);
  return found[0] === undefined ? undefined : Number.parseInt(found[0][1]!, 16);
}

/**
 * Build one source, run `main` from its label on a plain 6502 model and
 * return the final value of each named module byte and the reads per address.
 * The run starts at `main`, not at startup, so each module byte's declared
 * initial value is written first (`initial`), with any other memory the source
 * reads (`preset`). `main` may end by returning, or by jumping or falling into
 * startup's closing block; an endless loop written over that block stops it there.
 */
async function modelRun(
  source: string,
  profile: string,
  optimization: "balanced" | "size",
  names: readonly string[],
  initial: Readonly<Record<string, number>>,
  preset: Readonly<Record<number, number>> = {},
): Promise<{ readonly values: number[]; readonly reads: ReadonlyMap<number, number> }> {
  return withProfileProject(source, profile, async (project) => {
    const built = await cachedBuildProject({ project, optimization });
    if (built.kind !== "success")
      throw new Error(`Build failed: ${JSON.stringify(built.diagnostics)}`);
    const { directory, primaryArtifact } = built.generation;
    const labels = await readFile(join(directory, ".labels"), "utf8");
    const address = (name: string): number => {
      const found = labelAddress(labels, `Game_${name}`);
      if (found === undefined) throw new Error(`Missing label for Game.${name}`);
      return found;
    };
    const memory: Record<number, number> = { ...preset };
    for (const [name, value] of Object.entries(initial)) memory[address(name)] = value;
    const closing = labelAddress(labels, "startup_block_1");
    if (closing !== undefined)
      Object.assign(memory, {
        [closing]: 0x4c,
        [closing + 1]: closing & 0xff,
        [closing + 2]: closing >> 8,
      });
    const prg = await readFile(join(directory, primaryArtifact));
    const run = runPrg(prg, address("main"), memory, 2_000_000, { until: 20_000 });
    return { values: names.map((name) => run.memory[address(name)]!), reads: run.reads };
  });
}

/** How many times one operand is loaded into A, X or Y in a routine. */
function reads(body: readonly string[], operand: string): number {
  return body.filter((line) => /^ld[axy] /u.test(line) && line.slice(4) === operand).length;
}

const SEED = "b65_Game_seed_";

describe.each(sourceLibraryProfiles)("repeated source read on %s", (profile) => {
  it("should read a source once and store it to both destinations", async () => {
    const body = await build(twoPlainReads, profile, "size");
    expect(reads(body, SEED)).toBe(1);
    expect(body.slice(0, 3)).toEqual([
      `lda ${SEED}`,
      "sta b65_Game_first_",
      "sta b65_Game_second_",
    ]);
  }, 120_000);

  it("should mask the byte it already holds instead of fetching it again", async () => {
    const body = await build(maskedSecondRead, profile, "size");
    expect(reads(body, SEED)).toBe(1);
    expect(body.slice(0, 4)).toEqual([
      `lda ${SEED}`,
      "sta b65_Game_value_",
      "and #$07",
      "sta b65_Game_masked_",
    ]);
  }, 120_000);

  it("should read one source once when an operand and its count share it", async () => {
    const body = await build(shiftedOperand, profile, "size");
    expect(reads(body, SEED)).toBe(1);
  }, 120_000);

  it("should read the source once in speed mode", async () => {
    const body = await build(twoPlainReads, profile, "speed");
    expect(reads(body, SEED)).toBe(1);
  }, 120_000);

  it("should read the source once with bounds checks enabled", async () => {
    const body = await build(twoPlainReads, profile, "size", { boundsCheck: true });
    expect(reads(body, SEED)).toBe(1);
  }, 120_000);

  it.each([
    ["two plain reads", twoPlainReads, {}],
    ["a masked second read", maskedSecondRead, {}],
    ["a shared operand and shift count", shiftedOperand, {}],
    ["bounds checks enabled", twoPlainReads, { boundsCheck: true }],
  ] as const)(
    "should select a no-regression source read sequence in balanced mode for %s",
    async (_case, source, options) => {
      const [canonical, balanced] = await Promise.all([
        build(source, profile, "none", options),
        build(source, profile, "balanced", options),
      ]);
      expect(reads(canonical, SEED)).toBe(2);
      if (source === shiftedOperand) {
        // This shift's register/storage tradeoff still requires the direct form.
        expect(reads(balanced, SEED)).toBe(2);
        const end = canonical.lastIndexOf(`lda ${SEED}`) + 1;
        expect(balanced.slice(0, end)).toEqual(canonical.slice(0, end));
        return;
      }
      expect(reads(balanced, SEED)).toBe(1);
      const prefix =
        source === maskedSecondRead
          ? [`lda ${SEED}`, "sta b65_Game_value_", "and #$07", "sta b65_Game_masked_"]
          : [`lda ${SEED}`, "sta b65_Game_first_", "sta b65_Game_second_"];
      expect(balanced.slice(0, prefix.length)).toEqual(prefix);
    },
    120_000,
  );

  describe.each(["balanced", "size"] as const)("with %s optimization", (goal) => {
    it("should use the stored value, not the earlier one, after a store to that same source", async () => {
      const body = await build(storeToSource, profile, goal);
      if (!KNOWN_VALUE_PROFILES.includes(profile)) {
        expect(reads(body, SEED)).toBe(2);
      } else {
        // The store leaves the new byte in a register, so one load fewer is allowed.
        expect(LOADS_AFTER_STORE).toContain(reads(body, SEED));
      }
      // What must never arrive is the byte read before the store: with the old 7
      // the answer would be 14 instead of 10.
      const names = ["seed", "answer"];
      const initial = { seed: 7, answer: 0 };
      for (const source of [storeToSource, stopping(storeToSource)]) {
        const { values } = await modelRun(source, profile, goal, names, initial);
        expect(values).toEqual([3, 10]);
      }
      // The same with a stored byte known only at run time: $0D & 7 = 5, plus 7.
      const unknownStore = stopping(storeToSource.replace("seed = 3;", "seed = peek($C010);"));
      const run = await modelRun(unknownStore, profile, goal, names, initial, { 0xc010: 0x0d });
      expect(run.values).toEqual([0x0d, 12]);
      expect(run.reads.get(0xc010), "reads of $C010").toBe(1);
    }, 120_000);

    it("should read the source again after a call", async () => {
      const body = await build(callBetween, profile, goal);
      expect(reads(body, SEED)).toBe(2);
    }, 120_000);

    it("should read the source again when a handler is installed", async () => {
      const body = await build(installedHandler, profile, goal);
      expect(reads(body, SEED)).toBe(2);
    }, 120_000);

    it("should keep both accesses to a volatile hardware source", async () => {
      const body = await build(volatileSource, profile, goal);
      expect(reads(body, "$d012")).toBe(2);
    }, 120_000);
  });
});

it("refuses an extra load and a stale byte after a store to the source", () => {
  const body = [`lda ${SEED}`, "sta b65_Game_value_", `lda ${SEED}`, `lda ${SEED}`];
  expect(LOADS_AFTER_STORE).not.toContain(reads(body, SEED));
  // seed at $C100, answer at $C101, value at $C102: value = seed; seed = 3;
  // answer = (A & 7) + value, where A is the stale copy or the stored 3.
  const prefix = [0xad, 0x00, 0xc1, 0x8d, 0x02, 0xc1, 0xa9, 0x03, 0x8d, 0x00, 0xc1];
  const tail = [0x29, 0x07, 0x18, 0x6d, 0x02, 0xc1, 0x8d, 0x01, 0xc1, 0x60];
  const answer = (code: number[]) =>
    runPrg(Uint8Array.of(0x00, 0xc0, ...code), 0xc000, { 0xc100: 7 }).memory[0xc101];
  expect(answer([...prefix, ...tail])).toBe(10);
  expect(answer([...prefix, 0xad, 0x02, 0xc1, ...tail]), "stale copy reloaded").toBe(14);
});
