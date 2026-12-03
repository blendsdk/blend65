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
const BIND_HOOK = "let hook: fn(boolean): void = &maybe;";

describe("raw-write ownership through a function address", () => {
  // Compile only: taking the guarded branch would write into the generated BASIC stub.
  it.each([
    {
      name: "does not warn when the only reached typed indirect call passes false",
      main: `${BIND_HOOK} hook(false);`,
      cold: "",
      warns: false,
    },
    {
      name: "warns at the write when the only reached typed indirect call passes true",
      main: `${BIND_HOOK} hook(true);`,
      cold: "",
      warns: true,
    },
    {
      name: "does not warn when an uncalled function only takes the address",
      main: "",
      cold: `function takeAddress(): void { ${BIND_HOOK} }`,
      warns: false,
    },
    {
      name: "warns at the write when a raw address escapes despite the typed call passing false",
      main: `${BIND_HOOK} pokew($C020, word(&maybe)); hook(false);`,
      cold: "",
      warns: true,
    },
    {
      name: "warns at the write when both address bytes escape despite the typed call passing false",
      main: `${BIND_HOOK} poke($C020, lo(word(&maybe))); poke($C021, hi(word(&maybe))); hook(false);`,
      cold: "",
      warns: true,
    },
  ])("$name", async ({ main, cold, warns }) => {
    const source = `module Game;
function maybe(flag: boolean): void {
  if (flag) { ${WRITE}; }
}
${cold}
function main(): void { ${main} }
`;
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

      // Silence must come from reachability, not from losing the private byte.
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
