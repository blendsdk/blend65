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
 */

const APPLICATION = 0x0980;
const SIZE_STARTUP_SHA256 = "99b54fdb94374c6a27491ab587139635a86ad8d2557b66d22504d82d1b7a2287";
const SIZE_PRG_SHA256 = "a3b96118502c21595d184eb465444aaefe1d9250871382672053deda76db69ca";
const SIZE_BOUNDS_PRG_SHA256 = "feeed71e9ee02d97b41d1ce6008920fb0f2e9b60144cb08d2434116da932352a";
const MAIN = "src/main.blend::Main.main";

type Artifacts = PublishedArtifacts & { readonly ball: Buffer };
let unchecked: Artifacts;
let checked: Artifacts;

beforeAll(async () => {
  // Capture the real rule before the spy replaces the export it is read from.
  const select = costs.selectOptimizationCandidate;
  vi.spyOn(costs, "selectOptimizationCandidate").mockImplementation(canonicalSelection(select));
  unchecked = await buildBoingBall("size", false);
  checked = await buildBoingBall("size", true);
}, 120_000);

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

/** The frozen ordered-palette check: one store per register, each followed by the next. */
function expectPaletteBody(
  instructions: ReadonlyMap<number, DecodedInstruction>,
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
    const nextWrites = [...following(instructions, site, true)]
      .filter(([, instruction]) => instruction.paletteStore !== undefined)
      .map(([pc]) => pc);
    expect(nextWrites, `${name}: store after $${register.toString(16)}`).toEqual([
      siteByRegister.get(PALETTE[index + 1]!),
    ]);
  }
}

describe("the optimized Boing Ball size build", () => {
  it("is the canonical construction this test forced", () => {
    for (const build of [unchecked, checked])
      expect(String(wholeProgramDecision(build.costs, "size").selectedCandidateId)).toMatch(
        /:canonical$/u,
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

  it("matches the independently assembled program", () => {
    const { prg, debug } = unchecked;
    expect.soft(codeBytes(unchecked), "emitted code bytes").toBe(969);
    expect
      .soft(createHash("sha256").update(prg).digest("hex"), "complete PRG SHA-256")
      .toBe(SIZE_PRG_SHA256);
    expect(prg.length).toBe(7169);
    expect(record(debug.safety).boundsCheck, "reported bounds-check setting").toBe(false);
    const loadAddress = prg.readUInt16LE(0);
    expect(loadAddress).toBe(0x0801);
    const branchOffset = 2 + (0x0a6a - loadAddress);
    expect(prg.subarray(branchOffset, branchOffset + 2).toString("hex"), "BEQ bytes").toBe("f014");
    expect(startupHash(prg), "startup SHA-256").toBe(SIZE_STARTUP_SHA256);
  });

  it("matches the bounds-checked production output", () => {
    const { prg, debug } = checked;
    expect.soft(codeBytes(checked), "emitted code bytes").toBe(990);
    expect
      .soft(createHash("sha256").update(prg).digest("hex"), "complete PRG SHA-256")
      .toBe(SIZE_BOUNDS_PRG_SHA256);
    expect(prg.length).toBe(7169);
    expect(record(debug.safety).boundsCheck, "reported bounds-check setting").toBe(true);
  });

  it("publishes one ordered rotation palette body apart from the one-time init body", () => {
    expect(unchecked.memory).toMatchObject({
      profileId: "c64-pal-prg-kernal-6581",
      acmeReconciled: true,
    });
    const main = cpuIntervals(unchecked)
      .filter(({ kind, owner }) => {
        const holder = record(owner);
        return kind === "code" && holder.kind === "function" && holder.id === MAIN;
      })
      .map(codeRange)
      .sort((left, right) => left.start - right.start);
    expect(main.length, "linked ranges for main").toBeGreaterThan(0);
    const instructions = decodeMain(unchecked.prg, main);
    const init = new Map<number, number>();
    const rotation = new Map<number, number>();
    for (const [pc, { paletteStore }] of instructions) {
      if (paletteStore === undefined) continue;
      const repeats = [...following(instructions, pc)].some(([reachable]) => reachable === pc);
      (repeats ? rotation : init).set(pc, paletteStore);
    }
    expectPaletteBody(instructions, init, "one-time palette writes");
    expectPaletteBody(instructions, rotation, "shared rotation palette writes");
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
    expect(bytes, "linked application executable bytes").toBeLessThanOrEqual(603);
  });

  it("preserves startup size, the complete PRG size, and the linked sprite art", () => {
    const cpu = cpuIntervals(unchecked);
    expect(cpu.some(({ id }) => id === "code.startup.restore")).toBe(false);
    const startup = cpu
      .filter(({ kind, id }) => kind === "code" && id === "code.startup.entry")
      .map(codeRange);
    expect(startup).toHaveLength(1);
    expect(startup[0]!.end - startup[0]!.start).toBe(366);
    expect(unchecked.prg.length).toBe(7_169);
    expect(cpu.filter(({ kind }) => kind === "asset")).toMatchObject([
      { start: 0x2000, end: 0x2400, payloadBytes: 1024 },
    ]);
    const ballOffset = 0x2000 - unchecked.prg.readUInt16LE(0) + 2;
    expect(ballOffset).toBeGreaterThanOrEqual(2);
    expect(unchecked.prg.subarray(ballOffset, ballOffset + 1024)).toEqual(unchecked.ball);
  });
});
