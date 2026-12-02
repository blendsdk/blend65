import { buildProject } from "@blend65/compiler";
import { expect, test } from "vitest";
import { profileSpan, withProfileProject } from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const RAW_STORE = "poke($0801, bcd_sub(block, byte(0)))";

/** Change only whether the call before the raw store returns. */
function sourceWithStep(body: string): string {
  return `module Game;
let pad: byte[2400];
let buffer: byte[9000];

function step(): void {
  ${body}
}

function record(block: byte): void {
  step();
  ${RAW_STORE};
}

function main(): void {
  pad[0] = 1;
  record(lo(&buffer / 64));
}
`;
}

test("builds when the call before the raw store cannot return", async () => {
  const source = sourceWithStep("while (true) {}");
  await withProfileProject(source, PROFILE, async (project) => {
    const built = await buildProject({ project });
    expect(built.kind, JSON.stringify(built.diagnostics)).toBe("success");
  });
});

test("rejects the write to the generated BASIC stub when the preceding call returns", async () => {
  const source = sourceWithStep("return;");
  await withProfileProject(source, PROFILE, async (project) => {
    const built = await buildProject({ project });
    expect(built).toMatchObject({
      kind: "failure",
      category: "source",
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "E10273",
          severity: "error",
          primarySpan: profileSpan(source, RAW_STORE),
          message: expect.stringMatching(/\$0801(?![a-f0-9])/i),
        }),
      ]),
    });
    expect(built).not.toHaveProperty("generation");
  });
});
