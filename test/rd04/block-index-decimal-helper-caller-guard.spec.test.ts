import { buildProject } from "@blend65/compiler";
import { expect, test } from "vitest";
import { profileSpan, withProfileProject } from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const RAW_STORE = "poke($0801, bcd_sub(block, byte(0)))";

/** Change only the early-return condition so both builds test the same raw write. */
function gameSource(earlyReturn: "permit" | "!permit"): string {
  return `module Game;
let pad: byte[2400];
let buffer: byte[9000];
function record(block: byte): void {
    ${RAW_STORE};
}
function dispatch(permit: boolean): void {
    if (${earlyReturn}) { return; }
    if (permit) { record(lo(&buffer / 64)); }
}
function main(): void {
    pad[0] = 7;
    dispatch(peek($C001) == 1);
}
`;
}

test("builds when the caller's early return makes the raw BASIC stub write unreachable", async () => {
  await withProfileProject(gameSource("permit"), PROFILE, async (project) => {
    const result = await buildProject({ project });
    expect(result.kind).toBe("success");
  });
});

test("rejects a reachable raw BASIC stub write at the exact call span without a generation", async () => {
  const source = gameSource("!permit");
  await withProfileProject(source, PROFILE, async (project) => {
    const result = await buildProject({ project });
    if (result.kind === "success") throw new Error("Expected the raw BASIC stub write to fail");

    const diagnostic = result.diagnostics.find(({ code }) => code === "E10273");
    expect(diagnostic?.message, "expected layout diagnostic E10273").toContain("$0801");
    expect(diagnostic?.primarySpan).toEqual(profileSpan(source, RAW_STORE));
    expect(result).not.toHaveProperty("generation");
  });
});
