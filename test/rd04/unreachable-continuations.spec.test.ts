import { buildProject, checkProject } from "@blend65/compiler";
import type { BuildResult, CheckResult, OptimizationGoal } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { withProfileProject } from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const BASELINE: readonly OptimizationGoal[] = ["none"];
const ALL_MODES: readonly OptimizationGoal[] = ["none", "balanced", "speed", "size"];

/** Everything before the call; in the closed cases this is its target's only use. */
const continuations = [
  {
    name: "a literal while loop with no break",
    beforeCall: "while (true) { poke($C100, 1); }",
    modes: ALL_MODES,
  },
  {
    name: "a for loop with no condition or break",
    beforeCall: "for (;;) { poke($C100, 1); }",
    modes: BASELINE,
  },
  {
    name: "an outer break after a closed inner loop",
    beforeCall: "while (true) { while (true) { poke($C100, 1); } break; }",
    modes: BASELINE,
  },
  {
    name: "a return before a do-while condition",
    beforeCall: "do { return; } while (peek($C000) == 1);",
    modes: BASELINE,
  },
  {
    name: "a switch whose cases and default all return",
    beforeCall: "switch (peek($C000)) { case 0: return; case 1: return; default: return; }",
    modes: BASELINE,
  },
  {
    name: "a loop with a reached break",
    beforeCall: "while (true) { poke($C100, 1); break; }",
    modes: BASELINE,
  },
  {
    name: "an ordinary function entry",
    beforeCall: "",
    modes: BASELINE,
  },
];

const callees = [
  ["returning", "poke($C101, 2); return;"],
  ["non-returning", "while (true) { poke($C101, 2); }"],
] as const;

const programs = continuations.flatMap(({ name, beforeCall, modes }) =>
  callees.map(([callee, calleeBody]) => ({
    label: `${callee} call after ${name}`,
    modes,
    source: `module Game;
function afterExit(): void { ${calleeBody} }
function main(): void {
  ${beforeCall}
  afterExit();
}
`,
  })),
);

const builds = programs.flatMap(({ modes, ...program }) =>
  modes.map((mode) => ({ ...program, mode })),
);

/** An unreachable call may be warned about, but it does not make the program illegal. */
function expectAccepted(result: CheckResult | BuildResult): void {
  expect(result.kind, JSON.stringify(result.diagnostics)).toBe("success");
  expect(result.diagnostics.filter(({ severity }) => severity === "error")).toEqual([]);
}

describe("Calls after control-flow continuations", () => {
  it.each(programs)(
    "checks a $label",
    async ({ source }) => {
      await withProfileProject(source, PROFILE, async (project) => {
        expectAccepted(await checkProject({ project }));
      });
    },
    60_000,
  );

  it.each(builds)(
    "builds a $label with optimization $mode",
    async ({ source, mode }) => {
      await withProfileProject(source, PROFILE, async (project) => {
        expectAccepted(await buildProject({ project, optimization: mode }));
      });
    },
    60_000,
  );
});
