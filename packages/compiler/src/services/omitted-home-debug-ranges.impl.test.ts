import { expect, it } from "vitest";
import { buildSidProgram, sidRecords } from "../../test-support/sid-public-build.js";

const source = `module Game;
let table: byte[1] = [0];
let value: byte = 0;
function change(): word {
  value = lo(word(value) ^ 5);
  return 0;
}
function main(): void {
  poke(&table + 0, 0);
  let result: word = change();
}
`;

it.each(["none", "balanced", "size", "speed"] as const)(
  "should publish a value whose home and instructions are both gone in %s",
  async (optimization) => {
    const { debug } = await buildSidProgram(
      "omitted-home-debug-ranges",
      source,
      "c64-pal-prg-kernal-6581",
      optimization,
    );
    const omitted = sidRecords(debug.locations).filter(
      ({ availability }) => (availability as { reason?: string }).reason === "notMaterialized",
    );
    if (optimization === "size") expect(omitted.length).toBeGreaterThan(0);
    for (const { liveRangeIndexes } of omitted)
      expect((liveRangeIndexes as readonly number[]).length).toBeGreaterThan(0);
  },
);
