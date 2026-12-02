import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { profileSpan, withProfileProject } from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const STUB_WRITE = "poke($0801, bcd_sub(block, byte(0)))";

/** Vary only the early return so the second guard sees the same runtime value in both cases. */
function recordSource(firstGuard: "permit" | "!permit"): string {
  return `module Game;
let pad: byte[2400];
let buffer: byte[9000];

function record(block: byte, permit: boolean): void {
    if (${firstGuard}) { return; }
    if (permit) { ${STUB_WRITE}; }
}

function main(): void {
    pad[0] = 7;
    record(lo(&buffer / 64), peek($C001) == 1);
}
`;
}

describe("C64 startup stub writes in a guarded decimal helper", () => {
  it("builds when the early return makes the stub write unreachable", async () => {
    await withProfileProject(recordSource("permit"), PROFILE, async (project) => {
      const built = await buildProject({ project });
      expect(
        built.kind,
        built.kind === "success" ? undefined : JSON.stringify(built.diagnostics),
      ).toBe("success");
    });
  });

  it("rejects the reachable stub write at the exact call span without returning a generation", async () => {
    const source = recordSource("!permit");
    await withProfileProject(source, PROFILE, async (project) => {
      const built = await buildProject({ project });
      if (built.kind === "success") throw new Error("The reachable startup stub write built");

      expect(built).not.toHaveProperty("generation");
      const errors = built.diagnostics
        .filter(({ code }) => code.startsWith("E"))
        .map(({ code, message, primarySpan }) => ({ code, message, primarySpan }));
      expect(errors).toStrictEqual([
        {
          code: "E10273",
          message: expect.stringContaining("$0801"),
          primarySpan: profileSpan(source, STUB_WRITE),
        },
      ]);
    });
  });
});
