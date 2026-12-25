import { expect, it } from "vitest";
import { buildSidProgram, sidRecords } from "../../test-support/sid-public-build.js";
import { SID_PUBLIC_PROGRAMS } from "../../test-support/sid-public-programs.js";

const program = SID_PUBLIC_PROGRAMS.find(({ name }) => name === "typed-loop");
if (!program) throw new Error("Missing the unchanged SID-plus-typed-loop measurement source");

it.each(["none", "balanced", "speed", "size"] as const)(
  "should build the unchanged SID-plus-typed-loop source through the public %s route",
  async (optimization) => {
    const { costs, debug, prg, asm } = await buildSidProgram(
      program.name,
      program.source,
      program.target,
      optimization,
    );
    expect(debug.optimization).toBe(optimization);
    expect(debug.profileId).toBe(program.target);
    expect(costs.totals.programBytes).toBe(prg.length - 2);
    const compact = optimization === "speed" || optimization === "size";
    expect(prg.length - 2).toBe(compact ? 188 : 727);
    expect(new Map(costs.totals.resources.map(({ id, value }) => [id, value]))).toEqual(
      new Map([
        ["zeroPage", compact ? 3 : 2],
        ["residentRam", compact ? 204 : 789],
        ["hardwareStack", compact ? 3 : 2],
        ["scratch", 0],
      ]),
    );
    // The source requires one SID write and one final RAM publication, not
    // permission to drop either simply because the smaller startup won.
    expect(asm.match(/\bsta\s+\$d400\b/giu)).toHaveLength(1);
    expect(asm.match(/\bsta\s+\$c000\b/giu)).toHaveLength(1);
    if (optimization !== "none") {
      expect(
        sidRecords(costs.decisions[0]?.candidates).filter(
          ({ id }) => typeof id === "string" && /:(closed|direct):original:/u.test(id),
        ).length,
      ).toBeGreaterThan(0);
    }
  },
);
