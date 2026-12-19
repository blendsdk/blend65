import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";
import { requiresStoreRegion } from "../machine/result-store-proofs.js";
import type { MachineProgram } from "../machine/machine-types.js";

it("should authenticate borrowed struct stores after existing address and scalar-load reuse", () => {
  const program = effectFixture(
    `module Game;
struct Record { x:byte; y:byte; z:byte; }
place(at:$4000) let first:Record;
function reset(target:Record):void {
  target.x=0; target.y=0; target.z=0;
  target.x=target.x+1; target.y=target.y+1; target.z=target.z+1;
}
function main():void { asm_sei(); reset(first); }
`,
    "none",
    false,
  ).reference.shared.layout.program;
  expect(closedExecutionContext(program)).toMatchObject({ codeStable: true, stackSafe: true });
  expect(deriveEntryPathCycles(program).kind).toMatch(/^(exact|range)$/u);
});

it("should retain the original cached pointer across existing branch joins without permitting recipe replacement", () => {
  const program = effectFixture(
    `module Game;
struct Record { x:byte; y:byte; z:byte; }
place(at:$4000) let first:Record;
function increment(target:Record):void {
  let low:byte=bcd_add(target.x,1); target.x=low;
  if(low!=0) { return; }
  let middle:byte=bcd_add(target.y,1); target.y=middle;
  if(middle==0) { target.z=bcd_add(target.z,1); }
}
function main():void { asm_sei(); increment(first); }
`,
    "none",
    false,
  ).reference.shared.layout.program;
  let changed = 0;
  const target: MachineProgram = {
    ...program,
    functions: program.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((step) => {
          const label = step.storeLabel;
          if (!label?.range || !requiresStoreRegion(label.range) || !label.formation) return step;
          changed += 1;
          return { ...step, storeLabel: { ...label, formation: [...label.formation] } };
        }),
      })),
    })),
  };
  expect(changed).toBeGreaterThan(0);
  expect(closedExecutionContext(program)).toMatchObject({ codeStable: true, stackSafe: true });
  expect(deriveEntryPathCycles(program).kind).toMatch(/^(exact|range)$/u);
  expect(closedExecutionContext(target)?.codeStable).not.toBe(true);
});
