import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as costs from "../machine/optimization-cost.js";
import {
  PALETTE,
  at,
  buildBoingBall,
  canonicalSelection,
  codeRange,
  decodeMain,
  following,
  instructionStarts,
  rasterPolls,
  records,
  record,
  tickCompares,
  wholeProgramDecision,
} from "./boing-ball-output-test-support.js";
import type { DecodedInstruction, PublishedArtifacts } from "./boing-ball-output-test-support.js";

/**
 * The optimized Boing Ball `size` construction keeps every assertion the frozen
 * Boing Ball specifications make about it, exactly. The selection rule is
 * wrapped so that this construction is the one published, whatever the mode
 * would rank first; every other stage is the ordinary build.
 *
 * `main` never returns, so startup saves nothing that only a return would need:
 * it takes 53 bytes instead of 366, and `main` starts at $0842. The colours of
 * both rotations are then written by one shared piece of code, and the branch
 * behind the raster wait has its far target right behind it.
 */

const APPLICATION = 0x0842;
const SIZE_STARTUP_SHA256 = "2ec76ffb0b35b137fa7ae8042d5a2c35914666dbd861d98693f92b3c0b2ab05d";
const SIZE_PRG_SHA256 = "bc1d493b2cd153029a6bed03d55a429ded74b84004dfb67f474c371fb0486231";
const MAIN = "src/main.blend::Main.main";

type Artifacts = PublishedArtifacts & { readonly ball: Buffer };
let unchecked: Artifacts;
let checked: Artifacts;

// Capture the real function before the spy replaces the export it is read from.
const select = costs.selectOptimizationCandidate;

beforeAll(async () => {
  vi.spyOn(costs, "selectOptimizationCandidate").mockImplementation(canonicalSelection(select));
  unchecked = await buildBoingBall("size", false);
  checked = await buildBoingBall("size", true);
}, 240_000);

afterAll(() => vi.restoreAllMocks());

/** Sum the published code entries. */
function codeBytes(artifacts: PublishedArtifacts): number {
  return records(artifacts.costs.entries)
    .filter(({ component }) => component === "code")
    .reduce((sum, entry) => sum + Number(entry.bytes), 0);
}

/** One published resource total. */
function resource(artifacts: PublishedArtifacts, id: string): unknown {
  return records(record(artifacts.costs.totals).resources).find((row) => row.id === id)?.value;
}

/** Hash of the startup code between the BASIC stub and the application. */
function startupHash(prg: Buffer): string {
  return createHash("sha256")
    .update(at(prg, 0x080d, APPLICATION - 0x080d))
    .digest("hex");
}

/** Linked CPU intervals of one build. */
function cpuIntervals(artifacts: PublishedArtifacts) {
  return records(artifacts.memory.intervals).filter(
    ({ addressSpaceId }) => addressSpaceId === "cpu16",
  );
}

/**
 * The frozen ordered-palette check, for one or more separate bodies: every body
 * has one store per register, each followed by the body's own next register.
 */
function expectPaletteBodies(
  instructions: ReadonlyMap<number, DecodedInstruction>,
  sites: ReadonlyMap<number, number>,
  bodies: number,
  name: string,
): void {
  expect(
    [...sites.values()].sort((left, right) => left - right),
    name,
  ).toEqual(PALETTE.flatMap((register) => Array<number>(bodies).fill(register)));
  const followers = new Set<number>();
  for (const [site, register] of sites) {
    const next = PALETTE[PALETTE.indexOf(register) + 1];
    if (next === undefined) continue;
    const nextWrites = [...following(instructions, site, true)].filter(
      ([, instruction]) => instruction.paletteStore !== undefined,
    );
    expect(
      nextWrites.map(([, { paletteStore }]) => paletteStore),
      `${name}: store after $${register.toString(16)}`,
    ).toEqual([next]);
    followers.add(nextWrites[0]![0]);
  }
  expect(followers.size, `${name}: no store belongs to two bodies`).toBe(
    bodies * (PALETTE.length - 1),
  );
}

/** Check the one-time colour writes and the colour writes of the loop. */
function expectPalette(artifacts: PublishedArtifacts, rotationBodies: number): void {
  const main = cpuIntervals(artifacts)
    .filter(({ kind, owner }) => {
      const holder = record(owner);
      return kind === "code" && holder.kind === "function" && holder.id === MAIN;
    })
    .map(codeRange)
    .sort((left, right) => left.start - right.start);
  expect(main.length, "linked ranges for main").toBeGreaterThan(0);
  const instructions = decodeMain(artifacts.prg, main);
  const init = new Map<number, number>();
  const rotation = new Map<number, number>();
  for (const [pc, { paletteStore }] of instructions) {
    if (paletteStore === undefined) continue;
    const repeats = [...following(instructions, pc)].some(([reachable]) => reachable === pc);
    (repeats ? rotation : init).set(pc, paletteStore);
  }
  expectPaletteBodies(instructions, init, 1, "one-time palette writes");
  expectPaletteBodies(instructions, rotation, rotationBodies, "rotation palette writes");
}

describe("the optimized Boing Ball size build", () => {
  it("is the canonical construction this test forced", () => {
    for (const build of [unchecked, checked])
      expect(String(wholeProgramDecision(build.costs, "size").selectedCandidateId)).toMatch(
        /:canonical:shared-ends$/u,
      );
  });

  it("fits the code budget and branches directly on tick", () => {
    const { prg } = unchecked;
    const code = records(unchecked.costs.entries).filter(({ component }) => component === "code");
    expect(code.length).toBeGreaterThan(0);
    expect.soft(codeBytes(unchecked), "code bytes").toBeLessThanOrEqual(995);
    expect.soft(Number(resource(unchecked, "zeroPage"))).toBeLessThanOrEqual(10);
    expect.soft(resource(unchecked, "hardwareStack")).toBe(1);
    expect.soft(resource(unchecked, "scratch")).toBe(0);
    expect.soft(prg.length - 2).toBe(7_167);
    expect.soft(startupHash(prg)).toBe(SIZE_STARTUP_SHA256);

    const starts = instructionStarts(unchecked.debug);
    expect(starts).toContain(APPLICATION);
    const polls = rasterPolls(prg, starts);
    expect(polls, "one seven-byte poll for raster line 251").toHaveLength(1);
    const matches = tickCompares(prg, starts, polls[0]!);
    expect(matches, "one tick update followed by an unsigned comparison with two").toHaveLength(1);
    const { tick, compare } = matches[0]!;
    const [opcode, displacement] = at(prg, compare + 2, 2);
    expect(opcode, "BCS directly to rotation").toBe(0xb0);
    const fallthrough = compare + 4;
    const taken = fallthrough + (displacement! < 128 ? displacement! : displacement! - 256);
    expect(starts).toContain(taken);
    expect(starts).toContain(fallthrough);
    expect([...at(prg, taken, 4)], "taken edge resets tick directly").toEqual([
      0xa9,
      0,
      0x85,
      tick,
    ]);
    const loadX = at(prg, fallthrough, 1)[0];
    expect([0xa5, 0xad], "untaken edge starts coordinate setup, without a JMP").toContain(loadX);
    expect([...at(prg, fallthrough + (loadX === 0xa5 ? 2 : 3), 3)]).toEqual([0x18, 0x69, 24]);
  });

  it("matches the recorded program, whose dispatch is one short branch", () => {
    const { prg, debug } = unchecked;
    expect.soft(codeBytes(unchecked), "emitted code bytes").toBe(637);
    expect
      .soft(createHash("sha256").update(prg).digest("hex"), "complete PRG SHA-256")
      .toBe(SIZE_PRG_SHA256);
    expect(prg.length).toBe(7169);
    expect(record(debug.safety).boundsCheck, "reported bounds-check setting").toBe(false);
    const loadAddress = prg.readUInt16LE(0);
    expect(loadAddress).toBe(0x0801);
    // The byte loaded right after the wait, `BEQ` to the near arm, and the far arm behind it.
    const [poll] = rasterPolls(prg, instructionStarts(debug));
    expect(at(prg, poll! + 7, 5).toString("hex"), "dispatch bytes").toBe("a504f011ad");
    expect(startupHash(prg), "startup SHA-256").toBe(SIZE_STARTUP_SHA256);
  });

  it("matches the bounds-checked production output", () => {
    const { prg, debug } = checked;
    expect.soft(codeBytes(checked), "emitted code bytes").toBe(637);
    expect
      .soft(createHash("sha256").update(prg).digest("hex"), "complete PRG SHA-256")
      .toBe(SIZE_PRG_SHA256);
    expect(prg.length).toBe(7169);
    expect(record(debug.safety).boundsCheck, "reported bounds-check setting").toBe(true);
  });

  it("writes the rotation colours in order from one place, apart from the one-time writes", () => {
    expect(unchecked.memory).toMatchObject({
      profileId: "c64-pal-prg-kernal-6581",
      acmeReconciled: true,
    });
    expectPalette(unchecked, 1);
  });

  it("fits the executable budget without charging the loader stub or startup to the game", () => {
    const application = cpuIntervals(unchecked)
      .filter(
        ({ kind, id }) =>
          kind === "code" &&
          id !== "basic.stub" &&
          id !== "code.startup.entry" &&
          id !== "code.startup.restore",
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
    expect(bytes, "linked application executable bytes").toBeLessThanOrEqual(584);
  });

  it("preserves startup size, the complete PRG size, and the linked sprite art", () => {
    const cpu = cpuIntervals(unchecked);
    expect(cpu.some(({ id }) => id === "code.startup.restore")).toBe(false);
    const startup = cpu
      .filter(({ kind, id }) => kind === "code" && id === "code.startup.entry")
      .map(codeRange);
    expect(startup).toHaveLength(1);
    expect(startup[0]!.end - startup[0]!.start).toBe(53);
    expect(unchecked.prg.length).toBe(7_169);
    expect(cpu.filter(({ kind }) => kind === "asset")).toMatchObject([
      { start: 0x2000, end: 0x2400, payloadBytes: 1024 },
    ]);
    const ballOffset = 0x2000 - unchecked.prg.readUInt16LE(0) + 2;
    expect(ballOffset).toBeGreaterThanOrEqual(2);
    expect(unchecked.prg.subarray(ballOffset, ballOffset + 1024)).toEqual(unchecked.ball);
  });
});
