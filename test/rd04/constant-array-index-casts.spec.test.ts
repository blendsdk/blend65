import { buildProject, checkProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { profileSpan, withProfileProject } from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";

const routes = [
  { name: "checkProject", run: (project: string) => checkProject({ project }) },
  {
    name: "buildProject",
    run: (project: string) => buildProject({ project, optimization: "none" }),
  },
] as const;

/** Reuse the same source shape for accepted reads and writes and for single-access refusals. */
function program(index: string, extent: number, write: boolean): string {
  const assignment = write ? `  data[${index}] = 37;\n` : "";
  return `module Game;
const NEG: sbyte = -1;
let data: byte[${extent}];
function main(): void {
${assignment}  poke($C000, data[${index}]);
}
`;
}

describe("explicit constant casts in fixed-array indices", () => {
  // The byte cast interprets the bits of -1 as 255 before the ordinal is used.
  it.each([
    { form: "same-width reinterpretation", index: "byte(NEG)" },
    { form: "unsigned literal cast", index: "byte(255)" },
    { form: "reinterpretation before ordinal widening", index: "byte(NEG) + 0" },
    { form: "narrowing a signed word", index: "byte(sword(-1))" },
  ])("accepts $form for both reading and writing element 255 of 256", async ({ index }) => {
    await withProfileProject(program(index, 256, true), PROFILE, async (project) => {
      for (const route of routes) {
        const result = await route.run(project);
        expect
          .soft(result.kind, `${route.name}: ${JSON.stringify(result.diagnostics)}`)
          .toBe("success");
        expect
          .soft(
            result.diagnostics.filter(({ severity }) => severity === "error"),
            route.name,
          )
          .toEqual([]);
      }
    });
  });

  it.each([
    { form: "an uncast negative index", index: "NEG", ordinal: -1, extent: 256 },
    {
      form: "a reinterpreted index equal to the extent",
      index: "byte(NEG)",
      ordinal: 255,
      extent: 255,
    },
  ])("reports the exact bounds error for $form", async ({ index, ordinal, extent }) => {
    const source = program(index, extent, false);
    const brackets = profileSpan(source, `[${index}]`);
    const primarySpan = { ...brackets, start: brackets.start + 1, end: brackets.end - 1 };
    await withProfileProject(source, PROFILE, async (project) => {
      for (const route of routes) {
        const result = await route.run(project);
        expect
          .soft(result.kind, `${route.name}: ${JSON.stringify(result.diagnostics)}`)
          .toBe("failure");
        expect
          .soft(
            result.diagnostics.filter(({ severity }) => severity === "error"),
            route.name,
          )
          .toEqual([
            expect.objectContaining({
              code: "E10240",
              severity: "error",
              message: `Index ${ordinal} is provably outside array 'data' with extent ${extent}`,
              primarySpan,
            }),
          ]);
      }
    });
  });
});
