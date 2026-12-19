import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";
import { resultBackingWrites } from "./entry-result-backings.js";

it("should resolve three forwarded result levels across two disjoint caller destinations", () => {
  const program = effectFixture(
    `module Game;
struct Record { x: byte; y: byte; z: byte; }
place(at:$4000) let first: Record;
place(at:$4100) let second: Record;
function make(seed:byte):Record { return {x:seed,y:seed+1,z:seed+2}; }
function middle(seed:byte):Record { return make(seed); }
function outer(seed:byte):Record { return middle(seed); }
function main():void { asm_sei(); first=outer(20); second=outer(30); }
`,
    "none",
    false,
  ).reference.shared.layout.program;
  const resolved = resultBackingWrites(program, () => true, 6);
  expect(resolved.bodies.size).toBe(3);
  for (const body of resolved.bodies.values())
    expect(
      [body.range, ...(body.range.alternatives ?? [])].map(({ start, length }) => ({
        start,
        length,
      })),
    ).toEqual([
      { start: 0x4000, length: 3 },
      { start: 0x4100, length: 3 },
    ]);
  expect(closedExecutionContext(program)).toMatchObject({ codeStable: true, stackSafe: true });
  expect(deriveEntryPathCycles(program).kind).toMatch(/^(exact|range)$/u);
});

it("should retain the actual nested fixed destination rather than its enclosing object's first byte", () => {
  const program = effectFixture(
    `module Game;
struct Record { x:byte; y:byte; z:byte; }
struct Packet { prefix:word; value:Record; suffix:byte; }
place(at:$4000) let first:Packet;
place(at:$4100) let second:Packet;
function make(seed:byte):Record { return {x:seed,y:seed+1,z:seed+2}; }
function main():void { asm_sei(); first.value=make(20); second.value=make(30); }
`,
    "none",
    false,
  ).reference.shared.layout.program;
  const rows = program.cycleStorage?.resultBackings;
  expect(
    rows?.map((row) => (row.destination.kind === "place" ? row.destination.offsets : null)),
  ).toEqual([
    { minimum: 2, maximum: 2, premises: [] },
    { minimum: 2, maximum: 2, premises: [] },
  ]);
  expect(closedExecutionContext(program)).toMatchObject({ codeStable: true, stackSafe: true });
  expect(deriveEntryPathCycles(program).kind).toMatch(/^(exact|range)$/u);
});
