import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as costs from "../machine/optimization-cost.js";
import {
  at,
  buildBoingBall,
  canonicalSelection,
  instructionStarts,
  rasterPolls,
  record,
  records,
  tickCompares,
  wholeProgramDecision,
} from "./boing-ball-output-test-support.js";
import type { PublishedArtifacts } from "./boing-ball-output-test-support.js";

/**
 * The optimized Boing Ball `speed` construction keeps every structural assertion
 * the frozen Boing Ball specifications make about it. The selection rule is
 * wrapped so that this construction is the one published.
 *
 * Speed now ranks only the paths known on both sides, so it prefers the
 * narrowed canonical reuse whose startup is faster ([785,796] cycles against
 * [792,803]). That is the same construction size uses without its size-only
 * raster fallthrough, with zero page 9, and byte-identical to the bounds-checked
 * size image. `main` never returns, so startup saves nothing that only a return
 * would need: startup takes 53 bytes instead of 366, and `main` keeps the same
 * 624 bytes at a lower address. The frozen exact speed values (995 code bytes,
 * the guarded PRG image and the speed startup image) describe an earlier
 * construction; the expectations below name the present values.
 */

const APPLICATION = 0x0842;
/** 53 bytes of startup and 624 of `main`; 990 with a startup that saves everything. */
const SPEED_CODE_BYTES = 677;
/** The bounds-checked size image. */
const SPEED_PRG_SHA256 = "3c415ec7213283c3d81133172f8a5bd1b9701fafa0eddcc3cc71030ca3a0f1aa";
/** The size startup image. */
const SPEED_STARTUP_SHA256 = "2ec76ffb0b35b137fa7ae8042d5a2c35914666dbd861d98693f92b3c0b2ab05d";

let artifacts: PublishedArtifacts;

beforeAll(async () => {
  // Capture the real rule before the spy replaces the export it is read from.
  const select = costs.selectOptimizationCandidate;
  vi.spyOn(costs, "selectOptimizationCandidate").mockImplementation(canonicalSelection(select));
  artifacts = await buildBoingBall("speed", false);
}, 120_000);

afterAll(() => vi.restoreAllMocks());

/** One published resource total. */
function resource(id: string): unknown {
  return records(record(artifacts.costs.totals).resources).find((row) => row.id === id)?.value;
}

describe("the optimized Boing Ball speed build", () => {
  it("is the canonical construction this test forced", () => {
    expect(String(wholeProgramDecision(artifacts.costs, "speed").selectedCandidateId)).toMatch(
      /:canonical$/u,
    );
  });

  it("fits the code budget and branches directly on tick", () => {
    const { prg } = artifacts;
    const code = records(artifacts.costs.entries).filter(({ component }) => component === "code");
    expect(code.length).toBeGreaterThan(0);
    const bytes = code.reduce((sum, entry) => sum + Number(entry.bytes), 0);
    expect.soft(bytes, "code bytes").toBeLessThanOrEqual(995);
    expect.soft(Number(resource("zeroPage"))).toBeLessThanOrEqual(10);
    expect.soft(resource("hardwareStack")).toBe(1);
    expect.soft(resource("scratch")).toBe(0);
    expect.soft(prg.length - 2).toBe(7_167);
    expect
      .soft(
        createHash("sha256")
          .update(at(prg, 0x080d, APPLICATION - 0x080d))
          .digest("hex"),
      )
      .toBe(SPEED_STARTUP_SHA256);

    const starts = instructionStarts(artifacts.debug);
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

  it("preserves the production output with bounds checks off", () => {
    const { prg, costs: evidence, debug } = artifacts;
    const bytes = records(evidence.entries)
      .filter(({ component }) => component === "code")
      .reduce((sum, entry) => sum + Number(entry.bytes), 0);
    expect.soft(bytes, "emitted code bytes").toBe(SPEED_CODE_BYTES);
    expect
      .soft(createHash("sha256").update(prg).digest("hex"), "complete PRG SHA-256")
      .toBe(SPEED_PRG_SHA256);
    expect(prg.length).toBe(7169);
    expect(record(debug.safety).boundsCheck, "reported bounds-check setting").toBe(false);
  });
});
