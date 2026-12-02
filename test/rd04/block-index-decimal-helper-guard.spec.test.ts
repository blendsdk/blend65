import { buildProject } from "@blend65/compiler";
import { expect, test } from "vitest";
import { profileSpan, withProfileProject } from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const STORE = "poke($0801, bcd_sub(block, byte(0)))";

/** Hold the block-index calculation fixed so only the reachability of the store changes. */
function gameSource(permit: boolean): string {
  return `module Game;
let pad: byte[2400];
let buffer: byte[9000];

function record(block: byte, permit: boolean): void {
    if (permit) {
        ${STORE};
    }
}

function main(): void {
    pad[0] = 1;
    record(lo(&buffer / 64), ${permit});
}
`;
}

test("builds when the raw store to the BASIC stub is unreachable", async () => {
  await withProfileProject(gameSource(false), PROFILE, async (project) => {
    const result = await buildProject({ project });

    expect(result.kind, JSON.stringify(result.diagnostics)).toBe("success");
  });
});

test("rejects a reached raw store to the BASIC stub at the full store span", async () => {
  const source = gameSource(true);
  await withProfileProject(source, PROFILE, async (project) => {
    const result = await buildProject({ project });

    expect(result.kind).toBe("failure");
    const diagnostic = result.diagnostics.find(({ code }) => code === "E10273");
    expect(diagnostic?.message).toContain("$0801");
    expect(diagnostic?.primarySpan).toEqual(profileSpan(source, STORE));
    expect(result).not.toHaveProperty("generation");
  });
});
