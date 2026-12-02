import { buildProject } from "@blend65/compiler";
import { expect, test } from "vitest";
import { profileSpan, withProfileProject } from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const POKE_EXPRESSION = "poke($0801, bcd_sub(block, byte(0)))";

function sourceWithPermit(permit: boolean): string {
  return `module Game;
let pad: byte[2400];
let buffer: byte[9000];

function record(block: byte, permit: boolean): void {
  if (permit) {
    ${POKE_EXPRESSION};
  }
}

function dispatch(permit: boolean): void {
  record(lo(&buffer / 64), permit);
}

function main(): void {
  pad[0] = 7;
  dispatch(${permit});
}
`;
}

test("builds when the forwarded false guard keeps the BASIC stub write unreachable", async () => {
  await withProfileProject(sourceWithPermit(false), PROFILE, async (project) => {
    const result = await buildProject({ project });
    const failure = result.kind === "success" ? undefined : JSON.stringify(result.diagnostics);
    expect(result.kind, failure).toBe("success");
  });
});

test("rejects a BASIC stub write reached through the forwarded true guard", async () => {
  const source = sourceWithPermit(true);
  await withProfileProject(source, PROFILE, async (project) => {
    const result = await buildProject({ project });
    expect(result.kind).not.toBe("success");
    const diagnostic = result.diagnostics.find(({ code }) => code === "E10273");
    expect(diagnostic?.message).toContain("$0801");
    expect(diagnostic?.primarySpan).toStrictEqual(profileSpan(source, POKE_EXPRESSION));
    expect("generation" in result ? result.generation : undefined).toBeUndefined();
  });
});
