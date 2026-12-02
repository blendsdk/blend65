import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { profileSpan, withProfileProject } from "../rd05/profile-fixture.js";

it.each([
  ["last BASIC stub byte", "$080C"],
  ["first machine startup byte", "$080D"],
])("rejects a raw write to the %s at %s", async (_entryByte, address) => {
  const poke = `poke(${address}, bcd_sub(block, byte(0)))`;
  // The typed read observes pad, not either fixed byte in the loaded entry.
  const source = `module Game;
let pad: byte[2400];
let buffer: byte[64];
function record(block: byte): void {
  ${poke};
}
function main(): void {
  pad[0] = 7;
  record(lo(&buffer / 64));
  poke($D020, pad[0]);
}
`;
  const result = await withProfileProject(source, "c64-pal-prg-kernal-6581", (project) =>
    buildProject({ project }),
  );

  expect(result.kind).not.toBe("success");
  expect(result).not.toHaveProperty("generation");
  const diagnostic = result.diagnostics.find(({ code }) => code === "E10273");
  expect(diagnostic?.message).toMatch(new RegExp(`\\$${address.slice(1)}\\b`, "i"));
  expect(diagnostic?.primarySpan).toEqual(profileSpan(source, poke));
});
