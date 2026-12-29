import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as costs from "../machine/optimization-cost.js";
import type { selectOptimizationCandidate } from "../machine/optimization-cost.js";
import { paddedRoom, record, wholeProgramDecision } from "./boing-ball-output-test-support.js";
import * as registerValues from "./register-values-candidate.js";
import { buildProject } from "./services.js";

/**
 * Publishes the Ledge Room candidates built by the two sprite steps, alone and
 * together, which no ordinary build selects any more because later steps reach
 * the same size, and checks the code each step is there to produce in
 * `publishActors`:
 *
 * - **Sprite coordinates.** `24 + 8 * column` held in a word and given to a
 *   sprite slot only needs its low nine bits, so it is formed in one byte as
 *   `(column + 3) * 8`, with the ninth bit taken from the carry:
 *   `LDA column; CLC; ADC #3; ASL; ASL; ASL; STA x; LDA #0; ADC #0; STA x+1`,
 *   where `x` then goes to the sprite's X register and `x+1` gives its ninth bit.
 * - **Sprite pointers.** A pointer value `block + frame` is stored into the
 *   fixed pointer byte straight from A: `ADC frame; STA $07F8`.
 *
 * Each step's build also keeps the other step's part in its general form,
 * which shows that the shape checked comes from that step and not from code
 * every candidate shares. The build of both steps together has both shapes.
 *
 * The compiler keeps the coordinate step when it alone makes the program
 * smaller, and then builds the pointer step only on top of it. In Ledge Room
 * itself it does, so the pointer step alone is taken from the room with
 * `POINTER_PADDING` one-byte NOPs at the start of `main`. The end of the code
 * is then where the coordinate step alone saves no 64-byte sprite block.
 *
 * Of two builds with the very same costs, the one with less code is published. A later step that
 * only shortens the code may therefore follow the steps under test in the published identity.
 *
 * Set `BLEND65_FORCED_SPRITE_OUT` to a directory to keep the three programs
 * and their listings there for an emulator run.
 */

afterEach(() => vi.restoreAllMocks());

const LEDGE_ROOM = fileURLToPath(new URL("../../../../examples/ledge-room/", import.meta.url));

/** The suffixes the two sprite steps add to a candidate identity. */
const STEPS = [":sprite-coordinates", ":sprite-pointers"] as const;
type Step = (typeof STEPS)[number];

/** The suffix of the candidate that takes both sprite steps together. */
const PAIR = ":sprite-coordinates:sprite-pointers" as const;

/**
 * NOPs that put the end of the code where the coordinate step alone saves
 * nothing. When a compiler change moves the code and the pointer step is no
 * longer offered alone, change this number until it is.
 */
const POINTER_PADDING = 56;

/** A forced build: one step alone or both together, each on the dead-restore recipe. */
type Forced = Step | typeof PAIR;

/**
 * A selection rule that publishes the one candidate whose identity ends with a
 * suffix whenever it is offered, and otherwise defers to the real rule.
 */
function forced(
  select: typeof selectOptimizationCandidate,
  suffix: string,
): typeof selectOptimizationCandidate {
  return (mode, baseline, candidates, proveRoutes) => {
    const chosen = [baseline, ...candidates].filter(({ id }) => id.endsWith(suffix));
    return chosen.length !== 1
      ? select(mode, baseline, candidates, proveRoutes)
      : {
          kind: "selected",
          candidateId: chosen[0]!.id,
          tieBreak: "none",
          incomparableComponents: [],
        };
  };
}

/** One emitted instruction of a routine: its mnemonic and operand text. */
interface Line {
  readonly mnemonic: string;
  readonly operand: string;
}

/** The selected identity and the instructions of `publishActors` in one build. */
interface Published {
  readonly selected: string;
  readonly actors: readonly Line[];
}

/** Read `publishActors` from the assembly listing, skipping labels and origin lines. */
function actorLines(asm: string): readonly Line[] {
  const lines = asm.split("\n");
  const start = lines.findIndex(
    (line) => line.startsWith("; routine ") && line.endsWith('.publishActors"'),
  );
  if (start < 0) throw new Error("Missing publishActors");
  const routine: Line[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("; routine ")) break;
    const match = /^\s+([a-z]{3})(?:\+\d)?(?:\s+(.*))?$/u.exec(line);
    if (match !== null) routine.push({ mnemonic: match[1]!, operand: match[2] ?? "" });
  }
  return routine;
}

/** Build a private copy of Ledge Room in size mode with one forced candidate published. */
async function build(step: Forced): Promise<Published> {
  const select = costs.selectOptimizationCandidate;
  // The pair's identity also ends with the pointer step's suffix, so each
  // build names its candidate together with the recipe it extends.
  const spy = vi
    .spyOn(costs, "selectOptimizationCandidate")
    .mockImplementation(forced(select, `:dead-restore${step}`));
  // The shape under test is the one a step builds, before any of its values stay in registers.
  vi.spyOn(registerValues, "registerValuesBuild").mockReturnValue(undefined);
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "sprite-forced-"));
  try {
    await cp(join(LEDGE_ROOM, "src"), join(root, "src"), { recursive: true });
    await copyFile(join(LEDGE_ROOM, "blend65.json"), join(root, "blend65.json"));
    if (step === ":sprite-pointers") {
      const room = join(root, "src/room.blend");
      await writeFile(room, paddedRoom(await readFile(room, "utf8"), POINTER_PADDING));
    }
    const built = await buildProject({ project: join(root, "blend65.json"), optimization: "size" });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const directory = built.generation.directory;
    const keep = process.env.BLEND65_FORCED_SPRITE_OUT;
    if (keep !== undefined && keep.length > 0) {
      await mkdir(keep, { recursive: true });
      await copyFile(
        join(directory, built.generation.primaryArtifact),
        join(keep, `ledge-room${step.replaceAll(":", "-")}.prg`),
      );
      await copyFile(
        join(directory, ".asm"),
        join(keep, `ledge-room${step.replaceAll(":", "-")}.asm`),
      );
    }
    const evidence = record(JSON.parse(await readFile(join(directory, ".costs.json"), "utf8")));
    const selected = wholeProgramDecision(evidence, "size").selectedCandidateId;
    if (typeof selected !== "string") throw new TypeError("Missing selected candidate");
    return { selected, actors: actorLines(await readFile(join(directory, ".asm"), "utf8")) };
  } finally {
    spy.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
}

/** Show a routine in a failure message. */
const shown = (lines: readonly Line[]) =>
  lines.map(({ mnemonic, operand }) => `${mnemonic} ${operand}`).join("\n");

/** A run of instructions by mnemonic, with the operand where it matters. */
type Shape = readonly (readonly [string, string?])[];

/** Whether the instructions from one position follow a shape. */
function follows(lines: readonly Line[], start: number, shape: Shape): boolean {
  return shape.every(([mnemonic, operand], offset) => {
    const line = lines[start + offset];
    return (
      line !== undefined &&
      line.mnemonic === mnemonic &&
      (operand === undefined || line.operand === operand)
    );
  });
}

/** The source name behind a module variable's label, such as `playerColumn`. */
function variable(operand: string): string {
  return /^b65_[A-Za-z0-9]+_([A-Za-z0-9]+)_[0-9a-f]+$/u.exec(operand)?.[1] ?? "";
}

/** An absolute address operand as a number. */
function address(operand: string): number | undefined {
  return /^\$[0-9a-f]{4}$/u.test(operand) ? Number.parseInt(operand.slice(1), 16) : undefined;
}

/** The folded coordinate: `(column + 3) * 8` in one byte, then the carry as the ninth bit. */
const FOLDED: Shape = [
  ["lda"],
  ["clc"],
  ["adc", "#$03"],
  ["asl"],
  ["asl"],
  ["asl"],
  ["sta"],
  ["lda", "#$00"],
  ["adc", "#$00"],
  ["sta"],
];

/** One folded coordinate: the column it is formed from and the sprite register it reaches. */
interface Folded {
  readonly column: string;
  readonly register: string;
}

/**
 * Every folded coordinate in a routine. The two stores must write one word,
 * `x` and `x+1`; the low byte must then be copied into one sprite register and
 * the high byte must supply that sprite's ninth bit (`LDA x+1; AND #1`).
 */
function foldedCoordinates(lines: readonly Line[]): readonly Folded[] {
  return lines.flatMap((first, start) => {
    if (!follows(lines, start, FOLDED)) return [];
    const low = lines[start + 6]!.operand;
    const high = lines[start + 9]!.operand;
    const lowAddress = address(low);
    if (lowAddress === undefined || address(high) !== lowAddress + 1) return [];
    const registers = lines.flatMap((_, at) =>
      follows(lines, at, [["lda", low], ["sta"]]) ? [lines[at + 1]!.operand] : [],
    );
    const ninthBit = lines.some((_, at) =>
      follows(lines, at, [
        ["lda", high],
        ["and", "#$01"],
      ]),
    );
    return registers.length === 1 && ninthBit
      ? [{ column: variable(first.operand), register: registers[0]! }]
      : [];
  });
}

/** The instruction just before each store into one fixed sprite pointer byte. */
function beforePointer(lines: readonly Line[], pointer: string): readonly Line[] {
  return lines.flatMap((line, at) =>
    line.mnemonic === "sta" && line.operand === pointer && at > 0 ? [lines[at - 1]!] : [],
  );
}

/** An instruction by mnemonic and, for a module variable, its source name. */
const named = ({ mnemonic, operand }: Line) => `${mnemonic} ${variable(operand) || operand}`;

/** Both sprites' coordinates, folded from their columns into their X registers. */
const BOTH_FOLDED: readonly Folded[] = [
  { column: "playerColumn", register: "$d000" },
  { column: "enemyColumn", register: "$d002" },
];

/** A routine with one instruction replaced, or removed when no replacement is given. */
function mutated(lines: readonly Line[], at: number, replacement?: Line): readonly Line[] {
  return [
    ...lines.slice(0, at),
    ...(replacement === undefined ? [] : [replacement]),
    ...lines.slice(at + 1),
  ];
}

/** Where the first folded coordinate starts. */
function firstFold(lines: readonly Line[]): number {
  const start = lines.findIndex((_, at) => follows(lines, at, FOLDED));
  if (start < 0) throw new Error(`No folded coordinate in\n${shown(lines)}`);
  return start;
}

const builds = new Map<Forced, Published>();

beforeAll(async () => {
  for (const step of [...STEPS, PAIR]) builds.set(step, await build(step));
}, 900_000);

/** The build that published one forced candidate. */
function published(step: Forced): Published {
  const found = builds.get(step);
  if (found === undefined) throw new Error(`Missing ${step} build`);
  return found;
}

describe("the sprite coordinate step", () => {
  it("should publish the candidate the step builds", () => {
    expect(published(":sprite-coordinates").selected).toMatch(
      /:dead-restore:sprite-coordinates(?::known-values)?(?::(?:placed-again|shared-ends))?(?::function-order)?$/u,
    );
  });

  it("should form both coordinates in one byte with the ninth bit from the carry", () => {
    const { actors } = published(":sprite-coordinates");
    expect(foldedCoordinates(actors), shown(actors)).toEqual(BOTH_FOLDED);
    expect(
      actors.filter(({ mnemonic }) => mnemonic === "rol"),
      shown(actors),
    ).toEqual([]);
  });

  it("should leave the pointer values to the general form, which parks them", () => {
    const { actors } = published(":sprite-coordinates");
    expect(
      beforePointer(actors, "$07f8").map(({ mnemonic }) => mnemonic),
      shown(actors),
    ).toEqual(["lda"]);
    expect(
      beforePointer(actors, "$07f9").map(({ mnemonic }) => mnemonic),
      shown(actors),
    ).toEqual(["lda"]);
  });
});

describe("the sprite pointer step", () => {
  it("should publish the candidate the step builds", () => {
    expect(published(":sprite-pointers").selected).toMatch(
      /:dead-restore:sprite-pointers(?::known-values)?(?::(?:placed-again|shared-ends))?(?::function-order)?$/u,
    );
  });

  it("should store each pointer value straight from the addition of the animation frame", () => {
    const { actors } = published(":sprite-pointers");
    expect(beforePointer(actors, "$07f8").map(named), shown(actors)).toEqual([
      "adc animationFrame",
    ]);
    expect(beforePointer(actors, "$07f9").map(named), shown(actors)).toEqual([
      "adc animationFrame",
    ]);
  });

  it("should leave the coordinates to the general word form", () => {
    const { actors } = published(":sprite-pointers");
    expect(foldedCoordinates(actors), shown(actors)).toEqual([]);
    expect(
      actors.filter(({ mnemonic }) => mnemonic === "rol").length,
      shown(actors),
    ).toBeGreaterThan(0);
  });
});

describe("both sprite steps together", () => {
  it("should publish the candidate that takes both steps", () => {
    expect(published(PAIR).selected).toMatch(
      /:dead-restore:sprite-coordinates:sprite-pointers(?::raw-ordinal-rows)?(?::known-values)?(?::(?:placed-again|shared-ends))?(?::function-order)?$/u,
    );
  });

  it("should fold both coordinates and store both pointers straight from the addition", () => {
    const { actors } = published(PAIR);
    expect(foldedCoordinates(actors), shown(actors)).toEqual(BOTH_FOLDED);
    expect(beforePointer(actors, "$07f8").map(named), shown(actors)).toEqual([
      "adc animationFrame",
    ]);
    expect(beforePointer(actors, "$07f9").map(named), shown(actors)).toEqual([
      "adc animationFrame",
    ]);
  });
});

describe("the shape checks on a changed listing", () => {
  it("should reject a coordinate whose high byte is stored anywhere but x+1", () => {
    const { actors } = published(":sprite-coordinates");
    const store = firstFold(actors) + 9;
    expect(actors[store]?.mnemonic).toBe("sta");
    const elsewhere = mutated(actors, store, { mnemonic: "sta", operand: "$0fff" });
    expect(foldedCoordinates(elsewhere)).toEqual([BOTH_FOLDED[1]]);
  });

  it("should reject a coordinate word that no sprite register receives", () => {
    const { actors } = published(":sprite-coordinates");
    const start = firstFold(actors);
    // The two stores still write one word, but nothing copies it into a sprite.
    const moved = mutated(
      mutated(actors, start + 6, { mnemonic: "sta", operand: "$0ffd" }),
      start + 9,
      { mnemonic: "sta", operand: "$0ffe" },
    );
    expect(foldedCoordinates(moved)).toEqual([BOTH_FOLDED[1]]);
  });

  it("should reject a coordinate addition that does not clear the carry first", () => {
    const { actors } = published(":sprite-coordinates");
    const clear = firstFold(actors) + 1;
    expect(actors[clear]?.mnemonic).toBe("clc");
    expect(foldedCoordinates(mutated(actors, clear))).toEqual([BOTH_FOLDED[1]]);
  });

  it("should reject a pointer addition of anything but the animation frame", () => {
    const { actors } = published(":sprite-pointers");
    const at = actors.findIndex((line, index) => line.operand === "$07f8" && index > 0) - 1;
    const column = actors.find(({ operand }) => variable(operand) === "playerColumn")!;
    const other = mutated(actors, at, { mnemonic: "adc", operand: column.operand });
    expect(beforePointer(other, "$07f8").map(named)).toEqual(["adc playerColumn"]);
  });
});
