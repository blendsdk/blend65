import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SizeEvidenceDecision } from "./evidence.js";
import * as shapes from "./final-shape.js";
import * as gain from "./known-values-gain.js";
import * as timing from "./known-values-timing.js";
import * as storage from "./shared-storage.js";
import * as registerValues from "./register-values-candidate.js";
import { buildProject } from "./services.js";

/** No time is known, because the text can go anywhere; a table keeps the file as long as it was. */
const source = (body: string, text: boolean) => `module Game;
${text ? "const TEXT: byte[9] = [7, 1, 13, 5, 32, 15, 22, 5, 18];" : ""}
place(at: $8800) let screen: byte[1000];
function write(at: word): void {
  let i: byte = 0;
  while (i < 9) { screen[at + i] = ${text ? "TEXT[i]" : "i"}; i += 1; }
}
function main(): void { ${body} }`;
const WRITE = "write(word(peek($C000)) * 3);";
const ENDLESS = `while (true) { ${WRITE} }`;

const decisionOf = (optimization: "speed" | "size", body = ENDLESS, text = true) =>
  decisionFor(optimization, source(body, text));

async function decisionFor(
  optimization: "speed" | "size",
  program: string,
): Promise<SizeEvidenceDecision> {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "proved-gain-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), program);
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "gain",
        sourceRoot: "src",
        entry: "Game",
        target: "c64-pal-prg-kernal-6581",
        outDir: "out",
        optimization,
      }),
    );
    const built = await buildProject({ project });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const costs = await readFile(join(built.generation.directory, ".costs.json"), "utf8");
    return JSON.parse(costs).decisions[0];
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

// Values in registers are only added to the build that the search has chosen.
beforeEach(() => {
  vi.spyOn(registerValues, "registerValuesBuild").mockReturnValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

it("should publish the proved image in speed and record the pair and one faster place", async () => {
  const { selectedCandidateId, provedGain, candidates } = await decisionOf("speed");
  expect(selectedCandidateId).toMatch(/:known-values(?::function-order)?$/u);
  expect(provedGain?.imageCandidateId).toBe(selectedCandidateId);
  expect(selectedCandidateId.startsWith(`${provedGain!.originalCandidateId}:`)).toBe(true);
  expect(provedGain!.faster.afterCycles).toBeLessThan(provedGain!.faster.beforeCycles);
  const vector = (id: string) => {
    const row = candidates.find((candidate) => candidate.id === id)!;
    return row.feasibility.kind === "feasible" ? row.feasibility.vector : undefined;
  };
  expect(vector(provedGain!.originalCandidateId)).toEqual(vector(selectedCandidateId));
});

it("should keep the original in speed when nothing is proved, and never ask in size", async () => {
  const proof = vi.spyOn(gain, "provedFasterPlace").mockReturnValue(undefined);
  const speed = await decisionOf("speed");
  expect(proof).toHaveBeenCalled();
  expect(speed.selectedCandidateId).not.toContain(":known-values");
  expect(speed.provedGain).toBeUndefined();
  proof.mockClear();
  expect((await decisionOf("size")).provedGain).toBeUndefined();
  expect(proof).not.toHaveBeenCalled();
});

it("should count a gain beside a wait loop, and none that only lets the wait turn faster", async () => {
  const beside = await decisionOf(
    "speed",
    `while (true) { while (peek($D012) != 99) {} ${WRITE} }`,
  );
  expect(beside.provedGain?.imageCandidateId).toBe(beside.selectedCandidateId);
  const inside = await decisionOf(
    "speed",
    `while (peek($D012) != 99) { ${WRITE} } while (true) { poke($C001, 1); }`,
  );
  expect(inside.selectedCandidateId).not.toContain(":known-values");
  expect(inside.provedGain).toBeUndefined();
});

it("should see a loop without an end that looks at the screen as a wait, unless it waits first", async () => {
  const counts = async (turn: string) => {
    const { selectedCandidateId, provedGain } = await decisionOf(
      "speed",
      `while (true) { ${turn} }`,
    );
    expect(selectedCandidateId.includes(":known-values")).toBe(provedGain !== undefined);
    return provedGain !== undefined;
  };
  expect(await counts(`if (peek($D012) == 99) { ${WRITE} } poke($C001, 1);`)).toBe(false);
  expect(await counts(`poke($C001, peek($D012)); ${WRITE}`)).toBe(false);
  // These two are the same machine code: look until the line is there, work, start again.
  expect(await counts(`while (peek($D012) != 99) {} ${WRITE}`)).toBe(true);
  expect(await counts(`if (peek($D012) == 99) { ${WRITE} }`)).toBe(true);
});

it.each([
  ["waits for the screen in every turn", "", true],
  ["can start a turn again without that wait", "if (peek($C002) == 0) { continue; }", false],
])("should judge a game that the joystick ends and that %s", async (_what, first, counts) => {
  const { selectedCandidateId, provedGain } = await decisionOf(
    "speed",
    `while (peek($DC00) != 111) { ${first} while (peek($D012) != 99) {} ${WRITE} }`,
  );
  expect(selectedCandidateId.includes(":known-values")).toBe(counts);
  expect(provedGain !== undefined).toBe(counts);
});

it("should not count a loop that only looks at the joystick and does a little arithmetic", async () => {
  const { selectedCandidateId, provedGain } = await decisionOf(
    "speed",
    `while (peek($DC00) != 111) { ${WRITE} } while (true) { poke($C001, 1); }`,
  );
  expect(selectedCandidateId).not.toContain(":known-values");
  expect(provedGain).toBeUndefined();
});

it("should leave a build alone that wins without the proof, although the proof would refuse it", async () => {
  // No table keeps its place behind the code here, so shorter code is a shorter file.
  const wins = () => decisionOf("speed", ENDLESS, false);
  const plain = await wins();
  expect(plain.selectedCandidateId).toContain(":known-values");
  expect(plain.provedGain).toBeUndefined();
  const judge = timing.slowerFunctions;
  vi.spyOn(timing, "slowerFunctions").mockImplementation((...input) =>
    input[3] === true ? ["everything"] : judge(...input),
  );
  vi.spyOn(gain, "provedFasterPlace").mockReturnValue(undefined);
  expect(await wins()).toEqual(plain);
});

it("should try the other order of the functions before it leaves anything out for the proof", async () => {
  const stores = (count: number, at: number) =>
    Array.from({ length: count }, (_, i) => `poke(${at + i}, ${i * 7 + 3});`).join(" ");
  // The start takes the long way through `warm`, over a page. Shorter code in `same` puts a page
  // into `tail` as well, where no time is known. `warm` behind the other two avoids both.
  const { selectedCandidateId, provedGain, candidates } = await decisionFor(
    "speed",
    `module Game;
place(at: $2000) const TABLE: byte[4] = [1, 2, 3, 4];
function warm(): void { if (peek($C005) == 3) { ${stores(20, 0xc180)} } else { ${stores(14, 0xc1a0)} } }
function same(at: byte): void {
  poke($C080, at); poke($C081, 9); poke($C082, 9); poke($C083, 9); poke($C084, 9);
}
function tail(): void {
  ${stores(19, 0xc200)}
  if (peek($C006) == 3) { ${stores(14, 0xc1c0)} } else { ${stores(3, 0xc1d0)} }
}
function main(): void {
  ${stores(20, 0xc100)} warm();
  while (true) { while (peek($C000) != 3) {} same(TABLE[peek($C001) & 3]); tail(); same(7); }
}`,
  );
  expect(selectedCandidateId).toMatch(/:known-values:function-order$/u);
  expect(provedGain).toBeUndefined();
  const start = (id: string) => {
    const { feasibility } = candidates.find((candidate) => candidate.id === id)!;
    const cycles = feasibility.kind === "feasible" && feasibility.vector.pathCycles[0]!.cycles;
    return cycles && cycles.kind === "range" ? cycles.maximum : undefined;
  };
  const original = selectedCandidateId.replace(/:known-values:function-order$/u, "");
  expect(start(selectedCandidateId)).toBe(start(original)! - 1);
});

it.each([true, false])(
  "should ask again when the functions get another order later (still proved: %s)",
  async (holds) => {
    const prove = gain.provedFasterPlace;
    let later = false;
    const proof = vi.spyOn(gain, "provedFasterPlace").mockImplementation((...input) => {
      const found = prove(...input);
      return !later || found === undefined
        ? found
        : holds
          ? { ...found, beforeCycles: found.beforeCycles + 1 }
          : undefined;
    });
    // The order the search ended with, given out as a new one: only the question matters here.
    vi.spyOn(storage, "tryPlacedFunctionOrder").mockImplementation((shared) => {
      later = true;
      proof.mockClear();
      const branch = {
        ...{ functionId: "fn.a", blockLabel: "a", instructionIndex: 0, opcode: "bne" as const },
        ...{ outcome: "taken" as const, beforeAddress: 0x9f0, afterAddress: 0x910 },
        ...{ beforeTarget: 0xa05, afterTarget: 0x925, beforeCycles: 4, afterCycles: 3 },
      };
      const [beforeOrder, afterOrder] = [
        ["fn.a", "fn.b"],
        ["fn.b", "fn.a"],
      ];
      return {
        shared,
        proof: { beforeOrder, afterOrder, branchesChecked: 1, fasterBranches: [branch] },
      };
    });
    const { selectedCandidateId, provedGain, functionOrder } = await decisionOf("speed");
    expect(proof).toHaveBeenCalledTimes(1);
    const found = proof.mock.results[0]!.value;
    expect(functionOrder !== undefined).toBe(holds);
    expect(selectedCandidateId.endsWith(":function-order")).toBe(holds);
    expect(provedGain!.imageCandidateId).toMatch(/:known-values$/u);
    if (holds) expect(provedGain!.faster).toEqual(found);
  },
);

it.each([
  [true, ":placed-again"],
  [false, ":placed-again"],
  [true, ":shared-ends"],
] as const)(
  "should ask again after the final shape (still proved: %s, recorded as %s)",
  async (holds, suffix) => {
    const stores = (at: number) =>
      Array.from({ length: 28 }, (_, i) => `poke(${at + i}, ${i * 7 + 3});`).join(" ");
    const program = `module Game;
place(at: $2000) const TABLE: byte[4] = [1, 2, 3, 4];
function same(at: byte): void {
  poke($C080, at); poke($C081, 9); poke($C082, 9); poke($C083, 9); poke($C084, 9);
}
function warm(): void {
  if (peek($C005) == 3) { ${stores(0xc100)} return; }
  if (peek($C006) == 3) { ${stores(0xc140)} return; }
  poke($C007, 1);
}
function main(): void {
  warm();
  while (true) { while (peek($C000) != 3) {} same(TABLE[peek($C001) & 3]); same(7); }
}`;
    const prove = gain.provedFasterPlace;
    const place = shapes.finalShape;
    let shape: ReturnType<typeof place>;
    const proof = vi.spyOn(gain, "provedFasterPlace").mockImplementation((...input) => {
      const found = prove(...input);
      return shape === undefined || found === undefined
        ? found
        : holds
          ? { ...found, beforeCycles: found.beforeCycles + 1 }
          : undefined;
    });
    vi.spyOn(shapes, "finalShape").mockImplementation((base) => {
      const placed = place(base);
      // Shared ends that finish in a jump take no longer, so they can come with a proof too.
      shape = placed && { ...placed, suffix };
      proof.mockClear();
      return shape;
    });
    const { selectedCandidateId, provedGain, candidates } = await decisionFor("speed", program);
    expect(shape).toBeDefined();
    expect(proof).toHaveBeenCalledTimes(1);
    expect(proof.mock.calls[0]).toContain(shape!.shared.layout.program);
    expect(selectedCandidateId.endsWith(`:known-values${suffix}`)).toBe(holds);
    expect(candidates.some(({ id }) => id.endsWith(suffix))).toBe(holds);
    expect(provedGain!.imageCandidateId).toMatch(/:known-values$/u);
    expect([provedGain!.imageCandidateId, provedGain!.imageCandidateId + suffix]).toContain(
      selectedCandidateId,
    );
    // The place that is recorded is the one the last proof named.
    if (holds) expect(provedGain!.faster).toEqual(proof.mock.results[0]!.value);
  },
);
