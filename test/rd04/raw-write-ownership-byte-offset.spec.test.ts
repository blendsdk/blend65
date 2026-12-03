import { buildProject, checkProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import {
  profileRecords,
  profileSpan,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const WARNING = "W10213";
const FIRST_START = 0xc000;
const START_COUNT = 256;

/** Call the placed function so its code is resident in each compile-only witness. */
function program(expression: string, nops: number): string {
  return (
    "module Game; let sheet: byte[64]; " +
    `place(at: $C000) function retained(): void { ${"asm_nop(); ".repeat(nops)} } ` +
    `function main(): void { retained(); let i: byte = peek($0400); ${expression}; }`
  );
}

/** Confirm the build really places code over all starts, or leaves at least one start unowned. */
function expectCodeCoverage(memory: Record<string, unknown>, allStartsCovered: boolean): void {
  const cpu = profileRecords(memory.intervals).filter((row) => row.addressSpaceId === "cpu16");
  const code = cpu.find((row) => row.kind === "code" && row.start === FIRST_START);
  if (typeof code?.end !== "number") throw new Error("Missing placed CPU code at $C000");
  expect(code.end, "the first possible start hits private code").toBeGreaterThan(FIRST_START);

  if (allStartsCovered) {
    expect(code.end, "the last possible start also hits private code").toBeGreaterThanOrEqual(
      FIRST_START + START_COUNT,
    );
    return;
  }

  const starts = Array.from({ length: START_COUNT }, (_, index) => FIRST_START + index);
  const uncovered = starts.find(
    (address) =>
      !cpu.some(
        ({ start, end }) =>
          typeof start === "number" && typeof end === "number" && start <= address && address < end,
      ),
  );
  expect(uncovered, "at least one possible start has no resident owner").toBeDefined();
}

describe("private-code overlap for a widened byte offset", () => {
  // Compile only: running a fixture could write into its own machine code.
  it.each([
    {
      name: "warns on a widened byte offset when all starts hit private code",
      expression: "poke($C000+word(i), lo(&sheet/64))",
      nops: 256,
      allStartsCovered: true,
    },
    {
      name: "warns on the same offset with an explicit low-byte mask",
      expression: "poke($C000+(word(i)&word($00FF)), lo(&sheet/64))",
      nops: 256,
      allStartsCovered: true,
    },
    {
      name: "warns when every start hits private code even for a scalar stored value",
      expression: "poke($C000+word(i), 1)",
      nops: 256,
      allStartsCovered: true,
    },
    {
      name: "does not warn when a widened byte offset can miss the short private function",
      expression: "poke($C000+word(i), lo(&sheet/64))",
      nops: 3,
      allStartsCovered: false,
    },
  ])("$name", async ({ expression, nops, allStartsCovered }) => {
    const source = program(expression, nops);
    await withProfileProject(source, PROFILE, async (project) => {
      const checked = await checkProject({ project });
      const built = await buildProject({ project, optimization: "none" });
      if (built.kind === "success") {
        expectCodeCoverage((await readProfileArtifacts(built)).memory, allStartsCovered);
      }

      const expected = allStartsCovered
        ? [
            expect.objectContaining({
              code: WARNING,
              severity: "warning",
              message: "Raw memory write overlaps compiler-private storage at $C000–$C0FF",
              primarySpan: profileSpan(source, expression),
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
