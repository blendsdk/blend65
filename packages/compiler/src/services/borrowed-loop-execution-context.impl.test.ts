import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";

/** Two actual caller objects, with optional raw writes before the borrowed loop. */
function fixture(before = "", helpers = "", after = "") {
  return effectFixture(
    `module Game;
struct Guarded { before:byte; cells:byte[2000]; after:byte; }
place(at:$4000) let placed:Guarded;
${helpers}
function fill(cells:byte[2000], value:byte):void {
  ${before}
  for(let i:word=0;i<2000;i+=1) { cells[i]=value; }
}
function main():void {
  asm_sei();
  let local:Guarded;
  placed.before=$A5; placed.after=$5A;
  local.before=$A5; local.after=$5A;
  fill(placed.cells,7); fill(local.cells,9);
  ${after}
}`,
    "none",
    false,
  ).reference.shared.layout.program;
}

it.each(["stack", "helper stack", "ordinary RAM"] as const)(
  "should preserve returning-call evidence after writes to %s",
  (kind) => {
    const start = kind === "ordinary RAM" ? 0xc000 : 0x0100;
    const writes = Array.from(
      { length: 256 },
      (_, offset) => `poke($${(start + offset).toString(16)},0);`,
    ).join("\n");
    const program =
      kind === "helper stack"
        ? fixture("erase();", `function erase():void { ${writes} }`)
        : fixture(writes);
    const cycles = deriveEntryPathCycles(program);
    if (kind === "ordinary RAM") expect(cycles.kind).toBe("exact");
    else expect(cycles).toEqual({ kind: "unknown" });
  },
);

it("should compose authenticated borrowed writes with a later constant branch", () => {
  const program = fixture("", "", "do { poke($C300,5); } while(false);");
  expect(deriveEntryPathCycles(program).kind).toBe("exact");
});

it.each([0x0100, 0x0101, 0x01fe, 0x01ff])(
  "should not guess which hardware-stack bytes are live at %i",
  (address) => {
    const program = fixture(`poke($${address.toString(16)},0);`);
    expect(deriveEntryPathCycles(program)).toEqual({ kind: "unknown" });
  },
);
