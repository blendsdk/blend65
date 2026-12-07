import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { closeCanonicalReference, closeCanonicalStorage } from "./size-selection.js";

/** Force the ordinary layout to put the sprite above the character-ROM window. */
const source = `module Game;
const SPRITES: byte[256] = [; $5A];
function prepare(): void {
${"asm_nop();\n".repeat(1_650)}
}
function main(): void {
  prepare();
  c64.vic.setSpritePointer(0, c64.vic.vicSpriteBlock(&SPRITES));
}`;

describe("optional packed sprite layout", () => {
  it("falls back to the ordinary closed layout when a final observer rejects packing", () => {
    const { checked } = effectFixture(source, "size", false);
    const storage = closeCanonicalStorage(checked);
    if (storage.kind !== "complete") throw new Error("Expected a complete storage closure");

    const inspected: number[] = [];
    const result = closeCanonicalReference(storage.value, true, (packed) => {
      inspected.push(packed.layout.loadRange.end);
      return false;
    });

    expect(inspected).toHaveLength(1);
    expect(inspected[0]).toBeLessThan(0x2000);
    expect(result.kind).toBe("feasible");
    if (result.kind !== "feasible") throw new Error("The ordinary layout must remain feasible");
    expect(result.shared.layout.loadRange.end).toBe(0x20ff);
  });
});
