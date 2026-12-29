import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { spriteSuffixCostFixture } from "../../packages/compiler/test-support/sprite-suffix-cost-fixture.js";
import {
  buildProfileSource,
  profileRecord,
  profileRecords,
  readProfileArtifacts,
} from "./profile-fixture.js";

const target = "c64-pal-prg-kernal-6581";
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;

/** An emitted instruction, without assembler size overrides, labels or comments. */
interface Instruction {
  readonly operation: string;
  readonly operand: string;
}

/** Keep instruction adjacency, but never let another routine supply a missing witness. */
function routine(assembly: string, name: string): Instruction[] {
  const header = `; routine "${name}"`;
  const start = assembly.indexOf(header);
  expect(start, `public routine attribution for ${name}`).toBeGreaterThanOrEqual(0);
  const tail = assembly.slice(start + header.length);
  const end = tail.search(/^; routine "|^b65_startup_block/mu);
  const body = end < 0 ? tail : tail.slice(0, end);
  const instructions = body.split("\n").flatMap((line) => {
    const match = /^\s+([a-z]{3})(?:\+\d+)?(?:\s+([^;]*?))?\s*(?:;.*)?$/iu.exec(line);
    return match === null
      ? []
      : [
          {
            operation: match[1]!.toLowerCase(),
            operand: (match[2] ?? "").trim().toLowerCase(),
          },
        ];
  });
  expect(instructions.length, `nonempty ${name}`).toBeGreaterThan(0);
  return instructions;
}

/** Only explicit absolute/zero-page memory operands identify a scratch byte safely. */
function address(operand: string): number | undefined {
  return /^\$[0-9a-f]{2,4}$/u.test(operand) ? Number.parseInt(operand.slice(1), 16) : undefined;
}

/** Require a unique source read, not a guessed compiler-created temporary identity. */
function readIndex(code: Instruction[], operand: RegExp): number {
  const indices = code.flatMap((instruction, index) =>
    /^(lda|ldx|ldy)$/u.test(instruction.operation) && operand.test(instruction.operand)
      ? [index]
      : [],
  );
  expect(indices, `one ordered read matching ${operand}`).toHaveLength(1);
  return indices[0]!;
}

/** A store of any register. */
const isStore = ({ operation }: Instruction) => /^st[axy]$/u.test(operation);

/** Both publications must be present in the selected code, not optimized away or indirect. */
function positionStores(code: Instruction[]): void {
  for (const port of [0xd000, 0xd001, 0xd002, 0xd003]) {
    expect(code.filter((i) => isStore(i) && address(i.operand) === port)).toHaveLength(1);
  }
}

/** Bound the two independent producers before their next source read/effect. */
function coordinateWindows(code: Instruction[], room: boolean): Instruction[][] {
  positionStores(code);
  const first = readIndex(code, room ? /^b65_game_playercolumn_\w+$/u : /^\$c100$/u);
  const feet = readIndex(code, room ? /^b65_game_feet_\w+$/u : /^\$c102$/u);
  const second = readIndex(code, room ? /^b65_game_enemycolumn_\w+$/u : /^\$c101$/u);
  const publication = code.findIndex((i) => isStore(i) && address(i.operand) === 0xd000);
  expect(first).toBeLessThan(feet);
  expect(feet).toBeLessThan(second);
  expect(second).toBeLessThan(publication);
  return [code.slice(first, feet), code.slice(second, publication)];
}

/**
 * A repeated memory rotate accumulates a full high byte for the word multiply.
 * Carry delivery and one rotate into a staged byte bit are both allowed.
 */
function expectProjectedCoordinate(window: Instruction[]): void {
  expect(window.length).toBeGreaterThan(1);
  const counts = new Map<number, number>();
  for (const instruction of window) {
    const home = address(instruction.operand);
    if (instruction.operation === "rol" && home !== undefined) {
      counts.set(home, (counts.get(home) ?? 0) + 1);
    }
  }
  expect(
    [...counts].filter(([, count]) => count > 1),
    "no repeated high-byte accumulation within this coordinate producer",
  ).toEqual([]);
}

/** A side-effect-free adjacent store/load of the same RAM byte cannot be needed for delivery. */
function expectForwardedPointers(code: Instruction[]): void {
  const redundant: number[] = [];
  for (const port of [0x07f8, 0x07f9]) {
    const consumers = code.flatMap((i, index) =>
      i.operation === "sta" && address(i.operand) === port ? [index] : [],
    );
    expect(consumers, `one fixed pointer consumer at $${port.toString(16)}`).toHaveLength(1);
    const index = consumers[0]!;
    const store = code[index - 2];
    const load = code[index - 1];
    const home = store === undefined ? undefined : address(store.operand);
    const reload =
      store?.operation === "sta" &&
      load?.operation === "lda" &&
      home !== undefined &&
      home < 0xd000 &&
      home === address(load.operand);
    if (reload) redundant.push(port);
  }
  expect(redundant, "no adjacent RAM store/reload before either fixed pointer consumer").toEqual(
    [],
  );
}

/** Build the unmodified source with its real module entry and an explicit stock target. */
async function buildRoom(): Promise<Artifacts> {
  const source = await readFile(
    new URL("../../examples/ledge-room/src/room.blend", import.meta.url),
    "utf8",
  );
  expect(source).toContain(`  let playerX: word = 24 + word(playerColumn) * 8;
  let playerY: byte = 29 + feet * 8;
  let enemyX: word = 24 + word(enemyColumn) * 8;
  let block: byte = c64.vic.vicSpriteBlock(&SPRITES);
  c64.vic.setSpritePosition(0, playerX, playerY);
  c64.vic.setSpritePosition(1, enemyX, 29 + GROUND * 8);
  c64.vic.setSpritePointer(0, block + animationFrame);
  c64.vic.setSpritePointer(1, block + 2 + animationFrame);`);
  const root = await mkdtemp(
    join(process.env.CODEOPS_TMPDIR ?? "/tmp/opencode", "sprite-coordinate-room-"),
  );
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/room.blend"), source);
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      await readFile(new URL("../../examples/ledge-room/blend65.json", import.meta.url), "utf8"),
    );
    const built = await buildProject({ project, optimization: "size" });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    return await readProfileArtifacts(built);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const coordinateSource = `module Game;
function main(): void {
  let firstX: word = 24 + word(peek($C100)) * 8;
  let firstY: byte = peek($C102);
  let secondX: word = 24 + word(peek($C101)) * 8;
  c64.vic.setSpritePosition(0, firstX, firstY);
  c64.vic.setSpritePosition(1, secondX, 189);
}`;

const pointerSource = `module Game;
function main(): void {
  poke($D018, $14);
  let block: byte = peek($C100);
  let animation: byte = peek($C101);
  c64.vic.setSpritePointer(0, block + animation);
  c64.vic.setSpritePointer(1, block + 2 + animation);
}`;

/** Share real builds without coupling the independent assertion outcomes. */
let roomPromise: Promise<Artifacts> | undefined;
let incumbentRoomAssembly: Promise<string> | undefined;
let coordinatePromise: Promise<Artifacts> | undefined;
let pointerPromise: Promise<Artifacts> | undefined;

describe("selected public sprite coordinate demand", () => {
  it.each([0, 1])(
    "projects Room coordinate producer %i without repeated high-byte work",
    async (site) => {
      const assembly = await (incumbentRoomAssembly ??= readFile(
        new URL("../../examples/ledge-room/src/room.blend", import.meta.url),
        "utf8",
      ).then((source) => spriteSuffixCostFixture(source).guards.asm));
      const windows = coordinateWindows(routine(assembly, "Game.publishActors"), true);
      expectProjectedCoordinate(windows[site]!);
    },
  );

  it.each([0, 1])(
    "projects isolated named coordinate producer %i independently of pointers",
    async (site) => {
      const artifacts = await (coordinatePromise ??= buildProfileSource(
        coordinateSource,
        target,
        "size",
      ));
      const code = routine(artifacts.assembly, "Game.main");
      expectProjectedCoordinate(coordinateWindows(code, false)[site]!);
      for (const operation of ["lda", "sta"]) {
        expect(
          code.filter((i) => i.operation === operation && address(i.operand) === 0xd010),
        ).toHaveLength(2);
      }
    },
  );

  it("forwards both Room art pointer results without adjacent temporary reloads", async () => {
    const artifacts = await (roomPromise ??= buildRoom());
    expectForwardedPointers(routine(artifacts.assembly, "Room.publishActors"));
  });

  it("forwards both isolated pointer results independently of coordinate projection", async () => {
    const artifacts = await (pointerPromise ??= buildProfileSource(pointerSource, target, "size"));
    expectForwardedPointers(routine(artifacts.assembly, "Game.main"));
  });

  it("closes the selected Room cost over the complete loaded PRG, including alignment", async () => {
    const artifacts = await (roomPromise ??= buildRoom());
    const loadedBytes = artifacts.prg.length - 2;
    expect(artifacts.prg.readUInt16LE(0)).toBe(0x0801);
    expect(profileRecord(artifacts.costs.totals).programBytes).toBe(loadedBytes);
    const decisions = profileRecords(artifacts.costs.decisions).filter(
      (row) => row.id === "size.whole-program" && row.mode === "size",
    );
    expect(decisions).toHaveLength(1);
    const decision = profileRecord(decisions[0]);
    const candidates = profileRecords(decision.candidates);
    const selected = candidates.filter((row) => row.id === decision.selectedCandidateId);
    expect(selected).toHaveLength(1);
    const feasibility = profileRecord(profileRecord(selected[0]).feasibility);
    expect(feasibility.kind).toBe("feasible");
    expect(profileRecord(feasibility.vector).programBytes).toBe(loadedBytes);
    const sizes = candidates.flatMap((candidate) => {
      const feasible = profileRecord(candidate.feasibility);
      if (feasible.kind !== "feasible") return [];
      const bytes = profileRecord(feasible.vector).programBytes;
      if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0) {
        throw new TypeError("Expected a complete non-negative loaded-byte cost");
      }
      return [bytes];
    });
    expect(loadedBytes).toBe(Math.min(...sizes));
  });
});
