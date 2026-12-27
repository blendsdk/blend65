import { describe, expect, it } from "vitest";
import { buildCost } from "../../test-support/build-cost-fixture.js";

/** The same program with only main, and with a second function beside it. */
const program = (body: string, before = "", helper = false) => `module Game;
let data: byte[8];
${helper ? "function step(): void { data[1] += 1; }" : ""}
function main(): void {
  ${before}
  while (true) { ${body} ${helper ? "step(); step();" : ""} }
}`;

describe("the build without restoration for a program with only main", () => {
  it.each(["size", "speed", "balanced"] as const)(
    "should be chosen in %s when main never returns, as it is with a second function",
    async (mode) => {
      const body = "data[0] += 1; poke($D020, data[0]);";
      const alone = await buildCost(program(body), mode);
      const helped = await buildCost(program(body, "", true), mode);
      expect(alone.selected).toContain(":dead-restore");
      expect(alone.selected).toBe(helped.selected);
      expect(alone.bytes).toBeLessThan(helped.bytes);
    },
    60_000,
  );

  it.each([
    ["writes to an address known only at run time", "poke(peekw($C110), 1);", ""],
    ["writes into the start-up code", "data[0] += 1;", "poke($0820, 1);"],
    ["installs unknown code as interrupt handler", "data[0] += 1;", "pokew($0314, peekw($C110));"],
    ["installs itself as interrupt handler", "data[0] += 1;", "pokew($0314, word(&main));"],
    ["can return", "if (peek($C010) == 1) { return; }", ""],
  ])(
    "should not be chosen when main %s",
    async (_reason, body, before) => {
      const { selected } = await buildCost(program(body, before), "size");
      expect(selected).not.toBe("");
      expect(selected).not.toContain("dead-restore");
    },
    60_000,
  );
});
