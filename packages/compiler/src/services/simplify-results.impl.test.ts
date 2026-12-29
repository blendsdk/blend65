import { afterEach, describe, expect, it, vi } from "vitest";
import { publicBuild, visibleTrace } from "../../test-support/model-comparison.js";
import type { SemanticBlock } from "../semantic/operations.js";
import type * as Constants from "../semantic/constant-results.js";
import type * as Repeated from "../semantic/repeated-values.js";
import type * as Split from "../semantic/split-indexes.js";
import { machineInstruction } from "../machine/lower-control.js";
import { instructionAccessEnvelope } from "../machine/nmos6510-access.js";
import { C64_RESIDENT_PROFILES } from "../profile/c64-kernal.js";
import { selectTargetProfile } from "../target/profile.js";
import * as registerValues from "./register-values-candidate.js";

/** One mistake to make on purpose, to see that the comparison notices it. */
const planted = vi.hoisted(() => ({ fault: "none" }));

vi.mock("../semantic/constant-results.js", async (original) => {
  const real = await original<typeof Constants>();
  return {
    ...real,
    // The address of a pinned variable is one too high.
    constantResults: ((blocks, pinned, checked) =>
      real.constantResults(
        blocks,
        planted.fault === "address"
          ? new Map([...pinned].map(([name, at]) => [name, at + 1]))
          : pinned,
        checked,
      )) satisfies typeof real.constantResults,
  };
});
vi.mock("../semantic/repeated-values.js", async (original) => {
  const real = await original<typeof Repeated>();
  return {
    ...real,
    // A module variable counts as one that nothing outside the function can change.
    repeatedValues: ((blocks, globals) =>
      real.repeatedValues(
        blocks,
        planted.fault === "call" ? new Set() : globals,
      )) satisfies typeof real.repeatedValues,
  };
});
vi.mock("../semantic/split-indexes.js", async (original) => {
  const real = await original<typeof Split>();
  const widen = (blocks: readonly SemanticBlock[]) =>
    blocks.map((block) => ({
      ...block,
      operations: block.operations.map((one) =>
        one.kind === "binary" && one.integer !== null
          ? { ...one, integer: { ...one.integer, width: 16 as const } }
          : one,
      ),
    }));
  return {
    ...real,
    // An 8-bit sum counts as one that wraps where an address wraps.
    splitIndexes: ((blocks) =>
      real.splitIndexes(
        planted.fault === "narrow" ? widen(blocks) : blocks,
      )) satisfies typeof real.splitIndexes,
  };
});
afterEach(() => {
  planted.fault = "none";
  vi.restoreAllMocks();
});

/** Fixed places keep an access outside an array visible and equal in every build. */
const tables = `place(at: $C400) let bytes: byte[400];
place(at: $C800) let short: byte[16];
place(at: $CA00) let rows: word[40];
place(at: $CC00) let left: byte[16];
place(at: $CC10) let right: byte[300];
place(at: $CE00) let other: byte[300];`;

const read = `let a: byte = peek($C000); let b: byte = peek($C001);
  let i: word = peekw($C002); let w: word = peekw($C004);`;
const program = (body: string, helpers = "") => `module Game;
${tables}
let g: word = 0;
${helpers}
function main(): void { while (true) { ${read}
${body}
} }`;

const constants = program(`
  pokew($C010, word(&bytes[0]) + 40 + w); pokew($C012, w - (word(&rows[3]) - 6));
  pokew($C014, (word(&short[1]) << 1) ^ w); pokew($C016, lo(word(&bytes[0]) + a) * 2);
  pokew($C018, (w + 0) - (0 | i)); pokew($C01A, (w << 0) ^ (1 * i)); poke($C01C, (a / 1) + (b >> 0));
  pokew($C01E, word((sword(w) >> 0) + (sword(i) * 1))); poke($C020, byte(sbyte(a) - 0));`);

const repeated = program(
  `
  g = w; pokew($D400, g * 5 + 1); step(); pokew($D402, g * 5 + 2);
  g = i; pokew($D404, g * 40 + a); g = g + 1; pokew($D406, g * 40 + b);
  pokew($D408, (i ^ w) + a); pokew($D40A, (w ^ i) - b); pokew($D40C, (i - w) + (w - i));
  poke($D40E, (a + 3) * 5 + b); poke($D40F, (a + 3) * 5 - b);
  pokew($D410, word(sword(i) >> 1) + (i >> 1)); pokew($D412, (i >> 1) + a);
  let first: word = i * 3; i = w; pokew($D414, first + i * 3);
  pokew($D416, g * 7); short[a] = b; pokew($D418, g * 7);
  if (w * 5 > 900) { pokew($D41A, w * 5); } else { pokew($D41A, w * 5 + 1); }`,
  "function step(): void { g = g + 3; }",
);

/** Indexes leave the arrays on both sides and wrap, but stay in the memory the model compares. */
const indexes = program(`
  i = i & $01FF; if (b > 127) { i = 0 - (i & $00FF); }
  bytes[i + 5] = a; poke($C010, bytes[i + 5]); poke($C011, bytes[a + 300]); bytes[a + 9] += b;
  poke($C012, bytes[i + 299] + bytes[i + 1]); pokew($C014, rows[a + 7]); rows[i + 3] = w;
  poke($C016, short[a + 5]); poke($C017, short[byte(a + 5)]); short[byte(b + 15)] = 7;
  let s: sword = sword(i); poke($C018, bytes[s + 6]); let t: sbyte = sbyte(a); bytes[t + 8] = 1;`);

/** One address serves the read and the write of an element, also with a byte index or far away. */
const records = `module Game;
struct Pair { x: byte; y: word; }
place(at: $C400) let recs: Pair[200];
place(at: $C800) let big: word[310];
function main(): void { while (true) { ${read}
  i = i & 63;
  recs[b & 63].x = a; recs[(b & 63) + 1].y += w; recs[(b & 63) + 1].x ^= a; b += 1;
  recs[(b & 63) + 1].y += i; recs[i + 130].x += a; recs[i + 130].y ^= w; recs[i + 85].y -= w;
  big[i + 127] += w; big[i + 128] ^= w; big[i + 240] = i; big[i + 240] += w;
  poke($C010, recs[i + 130].x); pokew($C012, recs[(b & 63) + 1].y); pokew($C014, big[i + 128]);
} }`;

const borrowed = program(
  `
  i = i & $01FF; if (b > 127) { i = 0 - (i & $00FF); }
  poke($C010, far(bytes, i) + far(right, i)); poke($C011, near(left, a) + near(short, b));
  change(bytes, i, a); change(right, w & 63, b);`,
  `function far(list: const byte[], at: word): byte { return list[at + 5] + list[at + 290]; }
function near(list: const byte[16], at: byte): byte { return list[at + 3] ^ list[byte(at + 3)]; }
function change(list: byte[], at: word, value: byte): void { list[at + 260] = value; list[at + 260] += 2; }`,
);

/** Something runs between two equal calculations, or between an index and its access. */
const between = program(
  `
  i = i & 63;
  pokew($D400, i * 5 + 1); step(); pokew($D402, i * 5 + 2); step(); pokew($D404, i * 5 + a);
  bytes[i + 5] = byte(w / (b | 1)); bytes[i + 6] += byte(w % (a | 1)); rows[(i & 31) + 3] = w * i;
  copy(right, other, i & 31); again(b & 31); pokew($D406, g);`,
  `function step(): void { g = g * 7 + 3; }
function copy(one: byte[300], two: const byte[300], at: word): void {
  one[at + 5] = two[at + 5]; one[at + 261] += two[at + 261]; one[at + 5] ^= two[at + 261]; }
function again(at: word): void { copy(right, other, at); copy(other, right, at + 1); }`,
);

const edges = [0, 1, 2, 3, 5, 9, 15, 16, 63, 64, 127, 128, 129, 200, 250, 251, 252, 253, 254, 255];
/** Every edge value meets different neighbours in the other input bytes. */
const passes = Array.from({ length: 160 }, (_, pass) =>
  [1, 3, 7, 11, 13, 17].map((step, at) =>
    pass < 120
      ? edges[(pass * step + at * 5 + ((pass / 20) | 0)) % edges.length]!
      : (pass * 73 * step + at * 41) & 255,
  ),
);

/** Facts of one target. */
function selectedProfile(id: string) {
  const selected = selectTargetProfile(id);
  if (selected.kind !== "complete") throw new Error(`No profile '${id}'`);
  return selected.profile;
}

const trace = async (source: string, mode: "none" | "size" | "speed") =>
  visibleTrace((await publicBuild(source, mode)).prg, passes);

describe("simplified programs in the 6502 model", () => {
  it.each([
    ["known results", constants],
    ["repeated values", repeated],
    ["indexes with a constant", indexes],
    ["indexes into a borrowed array", borrowed],
    ["records that are read and written", records],
    ["calls and divisions in between", between],
  ])("should do exactly the same as the plain build with %s", async (_name, source) => {
    const plain = await trace(source, "none");
    // Every pass ran to its end.
    expect(plain.filter(([kind, at]) => kind === "read" && at === 0xc000).length).toBe(160);
    expect(await trace(source, "size")).toEqual(plain);
    expect(await trace(source, "speed")).toEqual(plain);
  });

  it.each([
    ["address", constants],
    ["call", repeated],
    ["narrow", indexes],
  ])("should be told apart from the plain build after the mistake '%s'", async (fault, source) => {
    const plain = await trace(source, "none");
    planted.fault = fault;
    expect(await trace(source, "size")).not.toEqual(plain);
  });

  it.each([
    ["a store", "bytes[g + 5] = bump();", 0],
    ["a read and a store", "bytes[g + 5] += bump();", 1],
  ])("should use the index from before a call that changes its variable in %s", async (...row) => {
    const [, body, kept] = row;
    const source = program(
      `g = peekw($C002) & $FF; ${body} pokew($C010, g);`,
      "function bump(): byte { g += 7; return peek($C001); }",
    );
    const plain = await trace(source, "none");
    const contents = new Map<number, number>();
    const changes = passes.flatMap((input) => {
      const at = 0xc405 + input[2]!;
      const old = contents.get(at) ?? 0;
      const value = (old * kept + input[1]!) & 255;
      contents.set(at, value);
      return value === old ? [] : [["memory", at, value]];
    });
    expect(plain.filter(([kind]) => kind === "memory")).toEqual(changes);
    expect(await trace(source, "size")).toEqual(plain);
    expect(await trace(source, "speed")).toEqual(plain);
  });

  it("should discard reads only in memory when a pointer lies before its array", async () => {
    // The indexes stay inside the array, but `i` itself can be below zero.
    const source = `module Game;
place(at: $CF00) let list: byte[256];
function main(): void { while (true) { ${read}
  i = word(a) - 200; list[i + 200] = b; list[i + 200] += 3; poke($C010, list[i + 200]);
  if (a > 0) { i = a; list[i - 1] ^= b; list[i + 65535] += b; poke($C011, list[i + 65535]); }
} }`;
    const { cpu } = selectedProfile("c64-pal-prg-kernal-6581");
    const plain = await trace(source, "none");
    for (const mode of ["size", "speed"] as const) {
      const discarded: number[] = [];
      const { prg } = await publicBuild(source, mode);
      const seen = visibleTrace(prg, passes, (name, form, base, index) => {
        const target = (base + index) & 0xffff;
        if (target < 0xcf00 || target > 0xcfff) return;
        const direct = form !== "izy";
        const accesses = instructionAccessEnvelope({
          cpu,
          instruction: machineInstruction(
            cpu,
            name,
            direct ? (form === "abx" ? "absolute-x" : "absolute-y") : "indirect-indexed-y",
            { kind: "absolute", value: direct ? base : 0x02 },
          ),
          pc: 0x0900,
          index: { start: index, end: index },
          pointees: [{ start: base, end: base }],
        });
        for (const { role, ranges } of accesses!)
          if (role === "dummy") discarded.push(...ranges.map(({ start }) => start));
      });
      expect(seen).toEqual(plain);
      // Without a read below the array this test would prove nothing.
      expect(discarded.some((address) => address < 0xcf00)).toBe(true);
      expect(discarded.filter((address) => address < 0xce00 || address > 0xcfff)).toEqual([]);
    }
  });

  it("should never have an array behind device space, where such a read could reach it", async () => {
    const source = `module Game;
place(at: $E000) let list: byte[64];
function main(): void { let i: word = peekw($C000); list[i - 1] = 1; list[i + 65535] += 1; }`;
    await expect(publicBuild(source, "size")).rejects.toThrow("E10273");
    // A profile that opens memory above `$D000` needs a new answer here.
    for (const { id } of C64_RESIDENT_PROFILES) {
      const { storage, packager } = selectedProfile(id);
      expect(packager.residentEnd).toBeLessThan(0xd000);
      for (const { end } of [...storage.ram, ...storage.zeroPage]) expect(end).toBeLessThan(0xd000);
    }
  });

  it.each([
    ["a byte index", "recs[a + 1].y += w;", "let at: word = a + 1; recs[at].y += w;"],
    ["a far record", "recs[i + 130].y += w;", "let at: word = i + 130; recs[at].y += w;"],
    ["a far word", "big[i + 240] += w;", "let at: word = i + 240; big[at] += w;"],
  ])("should not cost more than the sum in a variable with %s", async (_name, short, long) => {
    // Which values fit in registers later differs by chance; this is about the simpler program.
    vi.spyOn(registerValues, "registerValuesBuild").mockReturnValue(undefined);
    const [start] = records.split("  i = i & 63;");
    const size = async (body: string) =>
      (await publicBuild(`${start}${body} } }`, "size")).prg.length;
    expect(await size(short)).toBeLessThanOrEqual(await size(long));
  });

  it("should keep a pinned object that only its calculated address names", async () => {
    const source = `module Game;
place(at: $2000) const FIXED: byte[4] = [21, 22, 23, 24];
place(at: $2200) let inputs: byte[4];
function main(): void { while (true) { let a: byte = peek($C000) & 3;
  poke($C010, peek(word(&FIXED[0]) + a)); poke($C011, peek(word(&inputs[0]) + a)); } }`;
    const plain = await trace(source, "none");
    for (const mode of ["size", "speed"] as const) {
      const { asm, prg } = await publicBuild(source, mode);
      expect(asm).toMatch(/\* = \$2000\n; immutable "Game\.FIXED" \(4 bytes\)/u);
      expect(asm).toMatch(/\* = \$2200\n; bss "Game\.inputs" \(4 bytes\)/u);
      expect(visibleTrace(prg, passes)).toEqual(plain);
    }
  });

  it("should still stop at an index past the array when checks were asked for", async () => {
    const source = program("short[i + 5] = a; poke($C010, short[(i + 5) & 15]);");
    const inside = [7, 0, 0, 0, 0, 0];
    const outside = [7, 0, 11, 0, 0, 0];
    const run = async (mode: "none" | "size" | "speed") =>
      visibleTrace((await publicBuild(source, mode, true)).prg, [inside, outside, inside]);
    const plain = await run("none");
    expect(plain.at(-1)).toEqual(["stop", 0, 0]);
    // The second pass stops before its write: only the first one changed the array.
    expect(plain.filter(([kind]) => kind === "memory")).toEqual([["memory", 0xc805, 7]]);
    expect(await run("size")).toEqual(plain);
    expect(await run("speed")).toEqual(plain);
  });
});
