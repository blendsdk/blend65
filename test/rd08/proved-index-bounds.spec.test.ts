/**
 * Optional bounds checks disappear only when the index is proved in range.
 * Calls that cannot change a caller's local preserve its dominating guard;
 * mutation, a weaker guard, signed negatives and unknown extents do not.
 */
import { writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { cachedBuildProject } from "../build-cache.js";
import { encodedLength } from "../rd04/routine-reader.js";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { calls, linkedRoutine } from "./call-linkage-support.js";
import { decodeLine, globalAddress, labelAddresses } from "./emitted-routine-support.js";
import type { Artifacts, Instruction } from "./emitted-routine-support.js";
import { evaluate } from "./word-update-support.js";

const target = "c64-pal-prg-kernal-6581";
const optimizing = ["balanced", "size"] as const;

/** Build a real project with the instrumentation choice recorded in its manifest. */
async function build(
  source: string,
  optimization: "none" | "balanced" | "size",
  boundsCheck = true,
): Promise<Artifacts> {
  return withProfileProject(source, target, async (project) => {
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "proved-index-bounds",
        sourceRoot: "src",
        entry: "Game",
        target,
        assetPaths: [],
        outDir: "out",
        optimization,
        boundsCheck,
      }),
    );
    const built = await cachedBuildProject({ project, optimization });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    return readProfileArtifacts(built);
  });
}

/** The ordinary guarded caller, optionally deriving its index by a right shift. */
function guardedSource(shifted = false): string {
  const index = shifted
    ? "let ordinal: byte = seed;\n  if (ordinal >= 64) { return; }\n  let column: byte = ordinal >> 3;"
    : "let column: byte = seed;\n  if (column >= 8) { return; }";
  return `module Game;
let data: byte[8] = [;0];
let seed: byte = 7;
let stop: byte = 0;
function touch(): void { stop += 1; }
function main(): void {
  for (let i: word = 0; i < 8; i += 1) { data[i] = byte(i); }
  ${index}
  touch();
  data[column] = 42;
}
`;
}

/** One instruction placed at an address stated by labels or an origin directive. */
interface PlacedInstruction {
  /** Final address of this instruction's opcode. */
  readonly address: number;
  /** Decoded public assembly instruction. */
  readonly instruction: Instruction;
}

/** Only published text and labels are needed to recognize a terminal block. */
type SafetyArtifacts = Pick<Artifacts, "assembly" | "labels">;

/**
 * Locate terminal SEI/JMP blocks, not unrelated startup SEIs.
 * A jump back to SEI or to the JMP itself proves a retained terminal block.
 * This is a presence check, not an assertion about the loop's cycle cost.
 * Instruction lengths advance only inside code; data directives break the
 * address chain until a label or an origin states the next code address.
 */
function safetyEvidence(artifacts: SafetyArtifacts) {
  const labels = labelAddresses(artifacts.labels);
  const placed: PlacedInstruction[] = [];
  let address: number | undefined;
  for (const raw of artifacts.assembly.split("\n")) {
    const text = raw.replace(/;.*$/u, "").trim();
    const origin = /^\*\s*=\s*\$([0-9a-f]+)/iu.exec(text);
    if (origin !== null) {
      address = Number.parseInt(origin[1]!, 16);
      continue;
    }
    const label = /^([.\w]+):/u.exec(text)?.[1];
    if (label !== undefined && labels.has(label)) address = labels.get(label);
    if (text.startsWith("!")) address = undefined;
    const instruction = decodeLine(raw, labels);
    if (instruction === undefined || address === undefined) continue;
    placed.push({ address, instruction });
    address += encodedLength(instruction.text);
  }
  const stops = placed.filter((entry, index) => {
    const next = placed[index + 1];
    return (
      entry.instruction.mnemonic === "sei" &&
      next?.instruction.mnemonic === "jmp" &&
      next.address === entry.address + 1 &&
      (next.instruction.address === entry.address || next.instruction.address === next.address)
    );
  });
  return { placed, stops };
}

/** Every omission case uses this assertion, also exercised by retained-check controls. */
function expectNoSafetyStop(artifacts: SafetyArtifacts, shown: string): void {
  expect(safetyEvidence(artifacts).stops, `no safety stop:\n${shown}`).toEqual([]);
}

/**
 * A transfer into a terminal block is the observable failure edge of a check.
 * A jump-only trampoline is accepted without prescribing branch direction.
 */
function transfersToStop(
  artifacts: SafetyArtifacts,
  instructions: readonly Instruction[],
): string[] {
  const { placed, stops } = safetyEvidence(artifacts);
  const labels = labelAddresses(artifacts.labels);
  const destinations = new Set(stops.map((entry) => entry.address));
  const reachesStop = (initial: number | undefined): boolean => {
    const seen = new Set<number>();
    let address = initial;
    while (address !== undefined && !seen.has(address)) {
      if (destinations.has(address)) return true;
      seen.add(address);
      const next = placed.find((entry) => entry.address === address)?.instruction;
      if (next?.mnemonic !== "jmp") return false;
      address = next.address;
    }
    return false;
  };
  return instructions
    .filter(
      (instruction) =>
        (instruction.mode === "relative" || instruction.mnemonic === "jmp") &&
        instruction.target !== undefined &&
        reachesStop(decodeLine(`jmp ${instruction.target}`, labels)?.address),
    )
    .map((instruction) => instruction.text);
}

/** Isolate one access so any remaining terminal block belongs to that access. */
function singleAccess(body: string, extent = 8, seedType = "byte"): string {
  return `module Game;
let data: byte[${extent}] = [;0];
let seed: ${seedType} = 7;
let replacement: byte = 255;
function main(): void { ${body} }
`;
}

describe("terminal-block evidence rejects retained bounds checks", () => {
  it.each(["failure", "loop"] as const)(
    "should recognize a width-hinted jump back to %s",
    (targetLabel) => {
      const artifacts: SafetyArtifacts = {
        assembly: `* = $3000
  cmp #$08
  bcs failure
* = $3010
failure:
  sei
loop:
  jmp+2 ${targetLabel}
`,
        labels: "failure = $3010\nloop = $3011\n",
      };
      const { placed, stops } = safetyEvidence(artifacts);
      expect(stops.map(({ address }) => address)).toEqual([0x3010]);
      expect(
        transfersToStop(
          artifacts,
          placed.map(({ instruction }) => instruction),
        ),
      ).toContain("bcs failure");
      expect(() => expectNoSafetyStop(artifacts, artifacts.assembly)).toThrow();
    },
  );
});

describe.each(optimizing)("proved indices with bounds enabled in %s mode", (mode) => {
  it("should select the repeated-check form allowed by the optimization goal", async () => {
    const source = guardedSource();
    const checked = await build(source, mode);
    const main = linkedRoutine(checked, "main");
    const touch = linkedRoutine(checked, "touch");
    const shown = main.lines.join("\n");
    expect(calls(main, touch.entry), shown).toHaveLength(1);
    const call = main.decoded.findIndex(
      ({ instruction }) => instruction.mnemonic === "jsr" && instruction.address === touch.entry,
    );
    const repeatedChecks = main.decoded
      .slice(call + 1)
      .filter(
        ({ instruction }) =>
          ["cmp", "cpx", "cpy"].includes(instruction.mnemonic) && instruction.immediate === 8,
      );
    if (mode === "balanced") {
      const direct = await build(source, "none");
      expect(checked.prg).toEqual(direct.prg);
      expect(
        repeatedChecks,
        `repeated direct extent comparison after touch:\n${shown}`,
      ).not.toEqual([]);
      return;
    }
    expect(repeatedChecks, `no repeated extent comparison after touch:\n${shown}`).toEqual([]);
    expectNoSafetyStop(checked, shown);
    const unchecked = await build(source, mode, false);
    expect(checked.prg.length, `checked PRG costs no more:\n${shown}`).toBeLessThanOrEqual(
      unchecked.prg.length,
    );
  }, 180_000);

  it("should select the guarded shifted-index form allowed by the optimization goal", async () => {
    const artifacts = await build(guardedSource(true), mode);
    const main = linkedRoutine(artifacts, "main");
    const touch = linkedRoutine(artifacts, "touch");
    const shown = main.lines.join("\n");
    expect(calls(main, touch.entry), shown).toHaveLength(1);
    const call = main.decoded.findIndex(
      ({ instruction }) => instruction.mnemonic === "jsr" && instruction.address === touch.entry,
    );
    if (mode === "balanced") {
      // Unknown timing cannot justify replacing the feasible direct build.
      const reference = await build(guardedSource(true), "none");
      expect(artifacts.prg).toEqual(reference.prg);
      const following = main.decoded.slice(call + 1).map(({ instruction }) => instruction);
      expect(
        following.some(
          (instruction) =>
            ["cmp", "cpx", "cpy"].includes(instruction.mnemonic) && instruction.immediate === 8,
        ),
        `direct post-call extent comparison:\n${shown}`,
      ).toBe(true);
      expect(transfersToStop(artifacts, following).length, shown).toBeGreaterThan(0);
      expect(safetyEvidence(artifacts).stops.length, shown).toBeGreaterThan(0);
      return;
    }
    expectNoSafetyStop(artifacts, shown);
    // Unsigned ordinal < 64 implies ordinal >> 3 <= 7. The call cannot write
    // this caller-owned local, so neither a fresh extent check nor an index
    // reload belongs between the call and its indexed delivery.
    const following = main.decoded.slice(call + 1).map(({ instruction }) => instruction);
    expect(
      following.filter(
        (instruction) =>
          ["cmp", "cpx", "cpy"].includes(instruction.mnemonic) && instruction.immediate === 8,
      ),
      `no repeated extent comparison:\n${shown}`,
    ).toEqual([]);
    const data = globalAddress(main.labels, "data");
    const store = following.findIndex(
      (instruction) =>
        instruction.mnemonic === "sta" &&
        instruction.address === data &&
        instruction.index !== undefined,
    );
    expect(store, `indexed delivery after touch:\n${shown}`).toBeGreaterThanOrEqual(0);
    const register = following[store]!.index!;
    const beforeStore = following.slice(0, store);
    expect(
      beforeStore.some(
        (instruction) => instruction.mnemonic === "lda" && instruction.immediate === 42,
      ),
      `literal store value:\n${shown}`,
    ).toBe(true);
    expect(
      beforeStore.filter((instruction) =>
        [`ld${register}`, `ta${register}`].includes(instruction.mnemonic),
      ),
      `no index reload after touch:\n${shown}`,
    ).toEqual([]);
  }, 180_000);

  it.each([
    [
      "unchanged guarded local",
      "let c: byte = seed; if (c >= 8) { return; } data[c] = 42;",
      8,
      "byte",
    ],
    ["masked byte", "let c: byte = seed & 7; data[c] = 42;", 8, "byte"],
    ["narrowed word", "let c: byte = byte(seed); data[c] = 42;", 256, "word"],
    ["loop condition", "for (let i: word = 0; i < 8; i += 1) { data[i] = byte(i); }", 8, "byte"],
  ] as const)(
    "should select the %s bounds checks allowed by the optimization goal",
    async (name, body, extent, type) => {
      const source = singleAccess(body, extent, type);
      const artifacts = await build(source, mode);
      const main = linkedRoutine(artifacts, "main");
      if (mode === "balanced" && name !== "narrowed word") {
        const direct = await build(source, "none");
        expect(artifacts.prg).toEqual(direct.prg);
        expect(safetyEvidence(artifacts).stops.length, main.lines.join("\n")).toBeGreaterThan(0);
        return;
      }
      expectNoSafetyStop(artifacts, main.lines.join("\n"));
    },
    180_000,
  );

  it("should preserve every loop store and its order", async () => {
    const artifacts = await build(
      singleAccess("for (let i: word = 0; i < 8; i += 1) { data[i] = byte(i); }"),
      mode,
    );
    const main = linkedRoutine(artifacts, "main");
    const data = globalAddress(main.labels, "data");
    const result = evaluate(main, new Map());
    expect(
      result.writes
        .filter(({ address }) => address >= data && address < data + 8)
        .map(({ address, value }) => ({ address, value })),
      main.lines.join("\n"),
    ).toEqual(Array.from({ length: 8 }, (_, value) => ({ address: data + value, value })));
  }, 180_000);

  it("should preserve the masked store for every possible input byte", async () => {
    const artifacts = await build(singleAccess("let c: byte = seed & 7; data[c] = 42;"), mode);
    const main = linkedRoutine(artifacts, "main");
    const data = globalAddress(main.labels, "data");
    const seed = globalAddress(main.labels, "seed");
    for (let value = 0; value < 256; value += 1) {
      const result = evaluate(main, new Map([[seed, value]]));
      expect(
        result.writes
          .filter(({ address }) => address >= data && address < data + 8)
          .map(({ address, value: stored }) => ({ address, value: stored })),
        `seed ${value}:\n${main.lines.join("\n")}`,
      ).toEqual([{ address: data + (value & 7), value: 42 }]);
    }
  }, 180_000);

  it("should use the narrowed low byte without changing the store", async () => {
    const artifacts = await build(
      singleAccess("let c: byte = byte(seed); data[c] = 42;", 256, "word"),
      mode,
    );
    const main = linkedRoutine(artifacts, "main");
    const data = globalAddress(main.labels, "data");
    const seed = globalAddress(main.labels, "seed");
    for (const value of [0, 255, 256, 511, 65535]) {
      const result = evaluate(
        main,
        new Map([
          [seed, value & 0xff],
          [seed + 1, value >>> 8],
        ]),
      );
      expect(
        result.writes
          .filter(({ address }) => address >= data && address < data + 256)
          .map(({ address, value: stored }) => ({ address, value: stored })),
        `word input ${value}:\n${main.lines.join("\n")}`,
      ).toEqual([{ address: data + (value & 0xff), value: 42 }]);
    }
  }, 180_000);
});

describe.each(optimizing)("unproved indices with bounds enabled in %s mode", (mode) => {
  it.each([
    ["unguarded memory input", "data[seed] = 42;", "byte"],
    ["weaker guard", "let c: byte = seed; if (c >= 9) { return; } data[c] = 42;", "byte"],
    [
      "reassigned local",
      "let c: byte = seed; if (c >= 8) { return; } c = replacement; data[c] = 42;",
      "byte",
    ],
    ["signed upper bound", "let c: sbyte = seed; if (c >= 8) { return; } data[c] = 42;", "sbyte"],
  ] as const)(
    "should retain the check for the %s",
    async (_name, body, type) => {
      const artifacts = await build(singleAccess(body, 8, type), mode);
      const main = linkedRoutine(artifacts, "main");
      const instructions = main.decoded.map(({ instruction }) => instruction);
      expect(safetyEvidence(artifacts).stops.length, main.lines.join("\n")).toBeGreaterThan(0);
      expect(
        transfersToStop(artifacts, instructions).length,
        main.lines.join("\n"),
      ).toBeGreaterThan(0);
    },
    180_000,
  );

  it("should retain the check when signed conversion destroys an earlier bound", async () => {
    const source = `module Game;
let data: byte[512] = [;0];
let seed: byte = 255;
function main(): void {
  let a: word = seed & 511;
  let i: word = word(sword(sbyte(a)));
  data[i] = 42;
}
`;
    // Selecting the low byte reinterprets 255 as -1. Sign extension then
    // produces $FFFF, whose unsigned interpretation is 65535, not below 512.
    const artifacts = await build(source, mode);
    const main = linkedRoutine(artifacts, "main");
    const shown = main.lines.join("\n");
    const instructions = main.decoded.map(({ instruction }) => instruction);
    expect(safetyEvidence(artifacts).stops.length, shown).toBeGreaterThan(0);
    expect(transfersToStop(artifacts, instructions).length, shown).toBeGreaterThan(0);
  }, 180_000);

  it("should check a borrowed array against its runtime extent", async () => {
    const source = `module Game;
let data: byte[8] = [;0];
let other: byte[3] = [;0];
let seed: byte = 7;
function put(rows: byte[], c: byte): void { rows[c] = 42; }
function main(): void { put(data, seed); put(other, seed); }
`;
    const artifacts = await build(source, mode);
    const put = linkedRoutine(artifacts, "put");
    expect(
      transfersToStop(
        artifacts,
        put.decoded.map(({ instruction }) => instruction),
      ).length,
      put.lines.join("\n"),
    ).toBeGreaterThan(0);
  }, 180_000);
});

describe("unoptimized bounds instrumentation is the canonical reference", () => {
  it("should keep the post-call comparison and safety stop despite the guard", async () => {
    const artifacts = await build(guardedSource(), "none");
    const main = linkedRoutine(artifacts, "main");
    const touch = linkedRoutine(artifacts, "touch");
    const shown = main.lines.join("\n");
    expect(artifacts.costs.mode, shown).toBe("none");
    expect(calls(main, touch.entry), shown).toHaveLength(1);
    const call = main.decoded.findIndex(
      ({ instruction }) => instruction.mnemonic === "jsr" && instruction.address === touch.entry,
    );
    const following = main.decoded.slice(call + 1).map(({ instruction }) => instruction);
    expect(
      following.some(
        (instruction) =>
          ["cmp", "cpx", "cpy"].includes(instruction.mnemonic) && instruction.immediate === 8,
      ),
      shown,
    ).toBe(true);
    expect(transfersToStop(artifacts, following).length, shown).toBeGreaterThan(0);
    expect(safetyEvidence(artifacts).stops.length, shown).toBeGreaterThan(0);
  }, 180_000);
});
