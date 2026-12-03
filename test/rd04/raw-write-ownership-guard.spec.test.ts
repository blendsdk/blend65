import { buildProject, checkProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import {
  profileRecords,
  profileSpan,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const WRITE = "poke($0801, 1)";
const WARNING = "W10213";

/** Vary only the argument so each case tests the same write in the same helper. */
function program(argument: string): string {
  return `module Game;
function maybe(flag: boolean): void {
  if (flag) { ${WRITE}; }
}
function main(): void {
  maybe(${argument});
}
`;
}

describe("raw-write ownership with a Boolean guard", () => {
  // Compile only: taking the guarded branch would write into the generated BASIC stub.
  it.each([
    {
      name: "does not warn when the only call passes false",
      argument: "false",
      warns: false,
    },
    {
      name: "warns at the write when the only call passes true",
      argument: "true",
      warns: true,
    },
    {
      name: "warns at the write when the argument can be true at runtime",
      argument: "peek($C012) == 1",
      warns: true,
    },
  ])("$name", async ({ argument, warns }) => {
    const source = program(argument);
    await withProfileProject(source, PROFILE, async (project) => {
      const checked = await checkProject({ project });
      const built = await buildProject({ project });
      const expected = warns
        ? [
            expect.objectContaining({
              code: WARNING,
              severity: "warning",
              message: "Raw memory write overlaps compiler-private storage at $0801",
              primarySpan: profileSpan(source, WRITE),
            }),
          ]
        : [];
      for (const [route, result] of [
        ["checkProject", checked],
        ["buildProject", built],
      ] as const) {
        expect
          .soft(result.kind, `${route} status: ${JSON.stringify(result.diagnostics)}`)
          .toBe("success");
        expect
          .soft(
            result.diagnostics.filter(({ code }) => code === WARNING),
            route,
          )
          .toEqual(expected);
      }

      // Silence in the false case must not come from losing the private byte.
      if (built.kind === "success") {
        const { memory } = await readProfileArtifacts(built);
        expect(profileRecords(memory.intervals)).toContainEqual(
          expect.objectContaining({
            addressSpaceId: "cpu16",
            id: "basic.stub",
            kind: "code",
            start: 0x0801,
          }),
        );
      }
    });
  });
});
