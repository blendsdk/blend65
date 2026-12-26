import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { placeMachineBlockOrder } from "../machine/block-layout.js";
import * as branchOrder from "../machine/branch-order-cost.js";
import type { MachineFunction } from "../machine/machine-types.js";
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
  movedBoingBall,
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
 * it takes 53 bytes instead of 366, and `main` starts at $0842 instead of $0980.
 * At that address the shorter raster dispatch (3 bytes) is refused, because it
 * would make the writes of some frames one cycle later, and the shared colour
 * writes (18 bytes) are only tried after it. `main` therefore takes 624 bytes
 * here. The third build moves the loop to an address where the shorter dispatch
 * applies and checks it there, with separate or shared colour writes.
 */

const APPLICATION = 0x0842;
const SIZE_STARTUP_SHA256 = "2ec76ffb0b35b137fa7ae8042d5a2c35914666dbd861d98693f92b3c0b2ab05d";
/** Without the two size-only steps the build is the same with and without bounds checks. */
const SIZE_PRG_SHA256 = "3c415ec7213283c3d81133172f8a5bd1b9701fafa0eddcc3cc71030ca3a0f1aa";
/** Address of `main` after a startup that saves everything; the shorter dispatch applies there. */
const EARLIER_APPLICATION = 0x0980;
/**
 * Extra set-up writes, five bytes each, that put the loop where the shorter
 * dispatch applies. It does from 4 to at least 16 writes; 10 leaves room on
 * both sides.
 */
const MOVED_WRITES = 10;
const MAIN = "src/main.blend::Main.main";

type Artifacts = PublishedArtifacts & { readonly ball: Buffer };
let unchecked: Artifacts;
let checked: Artifacts;
let moved: Artifacts;
let movedChecked: Artifacts;

/** One use of the shorter raster dispatch: the placed `main` it got and its answer. */
interface DispatchAttempt {
  readonly before: MachineFunction;
  readonly bytes: number;
  readonly ramEnd: number;
  readonly after: MachineFunction;
}
let attempts: readonly DispatchAttempt[];
let movedAttempts: readonly DispatchAttempt[];

// Capture the real functions before the spies replace the exports they are read from.
const select = costs.selectOptimizationCandidate;
const shorterDispatch = branchOrder.tryRasterDispatchFallthrough;

beforeAll(async () => {
  const seen: DispatchAttempt[] = [];
  vi.spyOn(costs, "selectOptimizationCandidate").mockImplementation(canonicalSelection(select));
  vi.spyOn(branchOrder, "tryRasterDispatchFallthrough").mockImplementation(
    (before, bytes, ramEnd) => {
      const after = shorterDispatch(before, bytes, ramEnd);
      seen.push({ before, bytes, ramEnd, after });
      return after;
    },
  );
  unchecked = await buildBoingBall("size", false);
  attempts = seen.splice(0);
  checked = await buildBoingBall("size", true);
  moved = await buildBoingBall("size", false, movedBoingBall(MOVED_WRITES));
  movedAttempts = seen.splice(0);
  movedChecked = await buildBoingBall("size", true, movedBoingBall(MOVED_WRITES));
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

/** The `tick >= 2` branch of a placed `main`: the address after it and its target. */
function tickBranch(main: MachineFunction): { readonly next: number; readonly target: number } {
  const found = main.blocks.filter(({ instructions, terminator }) => {
    const last = instructions.at(-1);
    return (
      terminator.kind === "branch" &&
      terminator.opcode === "bcs" &&
      last?.opcode === "cmp" &&
      last.operand?.kind === "immediate" &&
      last.operand.value === 2
    );
  });
  const [block] = found;
  if (found.length !== 1 || block?.terminator.kind !== "branch" || block.origin === undefined)
    throw new Error("Expected one placed tick branch");
  const label = block.terminator.target;
  const target = main.blocks.find((candidate) => candidate.label === label)?.origin;
  if (target === undefined) throw new Error("The tick branch has no placed target");
  const code = block.instructions.reduce((sum, { cost }) => sum + cost.bytes, 0);
  return { next: block.origin + code + block.terminator.cost.bytes, target };
}

/** Put a placed `main` at another address without changing its block order. */
function placedAt(main: MachineFunction, origin: number): MachineFunction {
  const placed = placeMachineBlockOrder({ ...main, origin });
  if (placed.kind !== "complete") throw new Error("Expected the body to be placed");
  return placed.function;
}

/** The published branch on the byte loaded right after the raster wait, and what follows it. */
function publishedDispatch({ prg, debug }: PublishedArtifacts) {
  const starts = instructionStarts(debug);
  const polls = rasterPolls(prg, starts);
  expect(polls, "one seven-byte poll for raster line 251").toHaveLength(1);
  const load = polls[0]! + 7;
  expect(at(prg, load, 1)[0], "zero-page load after the wait").toBe(0xa5);
  const next = load + 4;
  const [opcode, displacement, nextOpcode] = at(prg, load + 2, 3);
  const target = next + (displacement! < 128 ? displacement! : displacement! - 256);
  for (const address of [load, load + 2, target]) expect(starts).toContain(address);
  return { opcode, target, next, nextOpcode, nextIsInstruction: starts.includes(next) };
}

/** Whether a taken branch costs a fourth cycle: its target is on another page. */
const crossesPage = ({ next, target }: { readonly next: number; readonly target: number }) =>
  next >> 8 !== target >> 8;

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

  it("matches the recorded program, whose dispatch still jumps", () => {
    const { prg, debug } = unchecked;
    expect.soft(codeBytes(unchecked), "emitted code bytes").toBe(677);
    expect
      .soft(createHash("sha256").update(prg).digest("hex"), "complete PRG SHA-256")
      .toBe(SIZE_PRG_SHA256);
    expect(prg.length).toBe(7169);
    expect(record(debug.safety).boundsCheck, "reported bounds-check setting").toBe(false);
    const loadAddress = prg.readUInt16LE(0);
    expect(loadAddress).toBe(0x0801);
    // `BEQ` over a `JMP`; the shorter dispatch is the `BEQ` alone.
    expect(at(prg, 0x0931, 5).toString("hex"), "dispatch bytes").toBe("f0034c9e0a");
    expect(startupHash(prg), "startup SHA-256").toBe(SIZE_STARTUP_SHA256);
  });

  it("matches the bounds-checked production output", () => {
    const { prg, debug } = checked;
    expect.soft(codeBytes(checked), "emitted code bytes").toBe(677);
    expect
      .soft(createHash("sha256").update(prg).digest("hex"), "complete PRG SHA-256")
      .toBe(SIZE_PRG_SHA256);
    expect(prg.length).toBe(7169);
    expect(record(debug.safety).boundsCheck, "reported bounds-check setting").toBe(true);
  });

  it("writes the rotation colours in order in both arms, apart from the one-time writes", () => {
    expect(unchecked.memory).toMatchObject({
      profileId: "c64-pal-prg-kernal-6581",
      acmeReconciled: true,
    });
    expectPalette(unchecked, 2);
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
    expect(bytes, "linked application executable bytes").toBeLessThanOrEqual(624);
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

describe("the shorter raster dispatch", () => {
  it("is refused here because a later branch would start to cross a page", () => {
    expect(attempts, "the build tries the shorter dispatch once").toHaveLength(1);
    const { before, bytes, ramEnd, after } = attempts[0]!;
    expect(before.origin).toBe(APPLICATION);
    expect(after, "the shorter dispatch is refused").toBe(before);

    // The same body at the earlier address takes the step, so the address is what stops it.
    const earlier = placedAt(before, EARLIER_APPLICATION);
    const shorter = shorterDispatch(earlier, bytes, ramEnd);
    expect(shorter, "the shorter dispatch is taken there").not.toBe(earlier);
    // There the `tick >= 2` branch crosses a page with and without the step.
    expect([earlier, shorter].map((main) => crossesPage(tickBranch(main)))).toEqual([true, true]);

    // Here only the refused order makes it cross one, and the frame's colour and
    // pointer writes would then come one cycle later.
    const refused = placedAt(shorter, APPLICATION);
    expect(tickBranch(before), "without the step").toEqual({ next: 0x0993, target: 0x09f6 });
    expect(tickBranch(refused), "with the step").toEqual({ next: 0x09a4, target: 0x0a07 });
    expect([before, refused].map((main) => crossesPage(tickBranch(main)))).toEqual([false, true]);
  });

  it("is one short branch after the wait where no later branch gets slower", () => {
    expect(String(wholeProgramDecision(moved.costs, "size").selectedCandidateId)).toMatch(
      /:canonical$/u,
    );
    expect(movedAttempts, "the build tries the shorter dispatch once").toHaveLength(1);
    const { before, after } = movedAttempts[0]!;
    expect(after, "the shorter dispatch is taken").not.toBe(before);

    // Bounds checks keep the step out: `BEQ` over a `JMP`, recorded as one instruction.
    // With the step the `BEQ` stands alone and another instruction follows it.
    const long = publishedDispatch(movedChecked);
    expect([long.opcode, long.nextOpcode, long.target - long.next]).toEqual([0xf0, 0x4c, 3]);
    const short = publishedDispatch(moved);
    expect([short.opcode, short.nextIsInstruction]).toEqual([0xf0, true]);
    expect(short.nextOpcode, "no `JMP` after the branch").not.toBe(0x4c);

    // Three bytes less with separate colour writes for both arms, or 21 with shared ones.
    // The other 18 bytes are only allowed as long as no colour write comes later.
    const saved = codeBytes(movedChecked) - codeBytes(moved);
    expect([3, 21]).toContain(saved);
    expectPalette(movedChecked, 2);
    expectPalette(moved, saved === 21 ? 1 : 2);
  });
});
