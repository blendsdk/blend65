import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import { BOING_BALL_DIR } from "./boing-ball-fixture.js";
import { profileRecord, profileRecords, readProfileArtifacts } from "./profile-fixture.js";
import { unoptimizedPublished } from "./selection-evidence.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const MAIN = "src/main.blend::Main.main";
const PALETTE = [0xd025, 0xd027, 0xd028, 0xd029, 0xd02a];

/** NMOS 6502 instruction widths, indexed by the high and low opcode nibbles. Zero is unofficial. */
const WIDTHS = [
  [1, 2, 0, 0, 0, 2, 2, 0, 1, 2, 1, 0, 0, 3, 3, 0],
  [2, 2, 0, 0, 0, 2, 2, 0, 1, 3, 0, 0, 0, 3, 3, 0],
  [3, 2, 0, 0, 2, 2, 2, 0, 1, 2, 1, 0, 3, 3, 3, 0],
  [2, 2, 0, 0, 0, 2, 2, 0, 1, 3, 0, 0, 0, 3, 3, 0],
  [1, 2, 0, 0, 0, 2, 2, 0, 1, 2, 1, 0, 3, 3, 3, 0],
  [2, 2, 0, 0, 0, 2, 2, 0, 1, 3, 0, 0, 0, 3, 3, 0],
  [1, 2, 0, 0, 0, 2, 2, 0, 1, 2, 1, 0, 3, 3, 3, 0],
  [2, 2, 0, 0, 0, 2, 2, 0, 1, 3, 0, 0, 0, 3, 3, 0],
  [0, 2, 0, 0, 2, 2, 2, 0, 1, 0, 1, 0, 3, 3, 3, 0],
  [2, 2, 0, 0, 2, 2, 2, 0, 1, 3, 1, 0, 0, 3, 0, 0],
  [2, 2, 2, 0, 2, 2, 2, 0, 1, 2, 1, 0, 3, 3, 3, 0],
  [2, 2, 0, 0, 2, 2, 2, 0, 1, 3, 1, 0, 3, 3, 3, 0],
  [2, 2, 0, 0, 2, 2, 2, 0, 1, 2, 1, 0, 3, 3, 3, 0],
  [2, 2, 0, 0, 0, 2, 2, 0, 1, 3, 0, 0, 0, 3, 3, 0],
  [2, 2, 0, 0, 2, 2, 2, 0, 1, 2, 1, 0, 3, 3, 3, 0],
  [2, 2, 0, 0, 0, 2, 2, 0, 1, 3, 0, 0, 0, 3, 3, 0],
];

interface CodeRange {
  readonly start: number;
  readonly end: number;
}

interface Instruction {
  readonly successors: readonly number[];
  readonly paletteStore?: number;
}

/** Require a nonempty half-open CPU address range before using it as linked code. */
function codeRange({ start, end }: Record<string, unknown>): CodeRange {
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    start >= end ||
    end > 0x10000
  ) {
    throw new TypeError("Expected a nonempty CPU code range");
  }
  return { start, end };
}

/**
 * Walk linked instruction boundaries so an operand byte cannot look like a store opcode.
 * Only local control flow and direct writes to the palette registers are needed.
 */
function decodeMain(prg: Buffer, ranges: readonly CodeRange[]): Map<number, Instruction> {
  const loadAddress = prg.readUInt16LE(0);
  const instructions = new Map<number, Instruction>();
  for (const { start, end } of ranges) {
    expect(start).toBeGreaterThanOrEqual(loadAddress);
    expect(end).toBeLessThanOrEqual(loadAddress + prg.length - 2);
    for (let pc = start; pc < end; ) {
      const offset = pc - loadAddress + 2;
      const opcode = prg.readUInt8(offset);
      const width = WIDTHS[opcode >> 4]?.[opcode & 0x0f];
      if (!width || pc + width > end) {
        throw new Error(`Invalid linked instruction at $${pc.toString(16)}`);
      }

      const next = pc + width;
      let instruction: Instruction = { successors: [next] };
      if ((opcode & 0x1f) === 0x10) {
        instruction = { successors: [next, next + prg.readInt8(offset + 1)] };
      } else if (opcode === 0x4c) {
        instruction = { successors: [prg.readUInt16LE(offset + 1)] };
      } else if ([0x00, 0x40, 0x60, 0x6c].includes(opcode)) {
        // A trap, return, or indirect jump has no statically known successor in main.
        instruction = { successors: [] };
      } else if ([0x8c, 0x8d, 0x8e].includes(opcode)) {
        // STY, STA and STX can all directly write the same absolute register.
        const address = prg.readUInt16LE(offset + 1);
        if (PALETTE.includes(address)) instruction = { successors: [next], paletteStore: address };
      }
      if (instructions.has(pc)) throw new Error(`Overlapping code at $${pc.toString(16)}`);
      instructions.set(pc, instruction);
      pc = next;
    }
  }
  return instructions;
}

/** Follow linked successors, optionally ending each path at its first palette write. */
function* following(
  instructions: ReadonlyMap<number, Instruction>,
  site: number,
  stopAtPalette = false,
): Generator<[number, Instruction]> {
  const pending = [...(instructions.get(site)?.successors ?? [])];
  const seen = new Set<number>();
  while (pending.length > 0) {
    const pc = pending.pop()!;
    if (seen.has(pc)) continue;
    seen.add(pc);
    const instruction = instructions.get(pc);
    if (instruction === undefined) continue;
    yield [pc, instruction];
    if (!stopAtPalette || instruction.paletteStore === undefined) {
      pending.push(...instruction.successors);
    }
  }
}

/** Require one store per register and compare linked execution order, not file layout order. */
function expectPaletteBody(
  instructions: ReadonlyMap<number, Instruction>,
  sites: ReadonlyMap<number, number>,
  name: string,
): void {
  expect(
    [...sites.values()].sort((left, right) => left - right),
    name,
  ).toEqual(PALETTE);
  const siteByRegister = new Map([...sites].map(([pc, register]) => [register, pc]));
  for (const [index, register] of PALETTE.slice(0, -1).entries()) {
    const site = siteByRegister.get(register)!;
    const nextRegister = PALETTE[index + 1]!;
    const nextWrites = [...following(instructions, site, true)]
      .filter(([, instruction]) => instruction.paletteStore !== undefined)
      .map(([pc]) => pc);
    expect(nextWrites, `${name}: store after $${register.toString(16)}`).toEqual([
      siteByRegister.get(nextRegister),
    ]);
  }
}

/** Copy only the committed build inputs and leave the manifest itself unchanged. */
async function buildBoingBall(optimization: "size" | "none" = "size") {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "blend65-color-join-"));
  try {
    await mkdir(join(root, "src"));
    await mkdir(join(root, "assets"));
    for (const input of ["blend65.json", "src/main.blend", "assets/ball.bin"]) {
      await copyFile(join(BOING_BALL_DIR, input), join(root, input));
    }
    const built = await buildProject({
      project: join(root, "blend65.json"),
      target: PROFILE,
      optimization,
      boundsCheck: false,
    });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    return {
      ...(await readProfileArtifacts(built)),
      ball: await readFile(join(root, "assets/ball.bin")),
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("Boing Ball palette join in the PAL size build", () => {
  let artifacts: Awaited<ReturnType<typeof buildBoingBall>>;
  let cpu: Record<string, unknown>[];
  let code: Record<string, unknown>[];
  // The palette join, executable budget and startup size describe the optimized
  // build. They apply whenever size publishes one; when size's own rule publishes
  // the unoptimized build, the output must be exactly that build.
  let unoptimized = false;

  beforeAll(async () => {
    artifacts = await buildBoingBall();
    unoptimized = unoptimizedPublished(artifacts.costs, "size");
    expect(artifacts.memory).toMatchObject({ profileId: PROFILE, acmeReconciled: true });
    cpu = profileRecords(artifacts.memory.intervals).filter(
      (interval) => interval.addressSpaceId === "cpu16",
    );
    code = cpu.filter((interval) => interval.kind === "code");
  }, 30_000);

  it("publishes exactly the unoptimized build only where size's own rule selects it", async () => {
    if (!unoptimized) return;
    const direct = await buildBoingBall("none");
    expect(artifacts.prg.equals(direct.prg), "unoptimized PRG bytes").toBe(true);
  }, 60_000);

  it("publishes one ordered rotation palette body apart from the one-time init body", () => {
    if (unoptimized) return;
    const main = code
      .filter((interval) => {
        const owner = profileRecord(interval.owner);
        return owner.kind === "function" && owner.id === MAIN;
      })
      .map(codeRange)
      .sort((left, right) => left.start - right.start);
    expect(main.length, "linked ranges for main").toBeGreaterThan(0);
    const instructions = decodeMain(artifacts.prg, main);
    const init = new Map<number, number>();
    const rotation = new Map<number, number>();
    for (const [pc, { paletteStore }] of instructions) {
      if (paletteStore === undefined) continue;
      // A rotation write can reach itself on a later update; an init write cannot.
      const repeats = [...following(instructions, pc)].some(([reachable]) => reachable === pc);
      (repeats ? rotation : init).set(pc, paletteStore);
    }

    // The native frame oracle checks which values reach these sites in each palette state.
    expectPaletteBody(instructions, init, "one-time palette writes");
    expectPaletteBody(instructions, rotation, "shared rotation palette writes");
  });

  it("fits the executable budget without charging the loader stub or startup to the game", () => {
    if (unoptimized) return;
    const application = code
      .filter(
        ({ id }) =>
          id !== "basic.stub" && id !== "code.startup.entry" && id !== "code.startup.restore",
      )
      .map(codeRange)
      .sort((left, right) => left.start - right.start);
    let bytes = 0;
    let previousEnd = 0;
    for (const { start, end } of application) {
      expect(start, "distinct linked application ranges").toBeGreaterThanOrEqual(previousEnd);
      bytes += end - start;
      previousEnd = end;
    }
    expect(bytes, "linked application executable bytes").toBeGreaterThan(0);
    expect(bytes, "linked application executable bytes").toBeLessThanOrEqual(603);
  });

  it("preserves startup size, the complete PRG size, and the linked sprite art", () => {
    expect(cpu.some(({ id }) => id === "code.startup.restore")).toBe(false);
    const startup = code.filter(({ id }) => id === "code.startup.entry").map(codeRange);
    expect(startup).toHaveLength(1);
    if (!unoptimized) expect(startup[0]!.end - startup[0]!.start).toBe(366);

    expect(artifacts.prg.length).toBe(7_169);
    expect(cpu.filter(({ kind }) => kind === "asset")).toMatchObject([
      { start: 0x2000, end: 0x2400, payloadBytes: 1024 },
    ]);
    const ballOffset = 0x2000 - artifacts.prg.readUInt16LE(0) + 2;
    expect(ballOffset).toBeGreaterThanOrEqual(2);
    expect(artifacts.prg.subarray(ballOffset, ballOffset + 1024)).toEqual(artifacts.ball);
  });
});
