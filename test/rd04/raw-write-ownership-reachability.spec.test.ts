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

/** Change only whether the first call returns; the later call and its write stay identical. */
function program(stopBody: string): string {
  return `module Game;
function stop(): void { ${stopBody} }
function dead(): void { ${WRITE}; }
function main(): void {
  stop();
  dead();
}
`;
}

describe("reachability of raw writes to compiler-private storage", () => {
  // Compile only: the reachable variant writes into the compiler-generated BASIC stub.
  it.each([
    {
      name: "does not warn for a write in a callee reached only after a nonreturning call",
      stopBody: "while (true) { }",
      reachesWrite: false,
    },
    {
      name: "warns for the same write when the preceding call returns",
      stopBody: "return;",
      reachesWrite: true,
    },
  ])("$name", async ({ stopBody, reachesWrite }) => {
    const source = program(stopBody);
    await withProfileProject(source, PROFILE, async (project) => {
      const checked = await checkProject({ project });
      const built = await buildProject({ project });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));

      // Silence must come from reachability, not from the target byte losing its private owner.
      const { memory } = await readProfileArtifacts(built);
      expect(profileRecords(memory.intervals)).toContainEqual(
        expect.objectContaining({
          addressSpaceId: "cpu16",
          id: "basic.stub",
          kind: "code",
          start: 0x0801,
        }),
      );

      const expected = reachesWrite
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
    });
  });
});
