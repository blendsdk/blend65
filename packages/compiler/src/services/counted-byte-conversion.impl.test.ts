import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { ordinalBoundsForFunction } from "../machine/lower-bounds.js";
import { deriveFixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { validateResidualEffects } from "./size-observer-effects.js";
import { provedFillRegions } from "./size-observer-fill-events.js";
import { finalPrivacy } from "./size-observer-protected-writes.js";

/** Check real ordinary lowering, including the byte-to-address conversion. */
function observe(body: string, declarations = "") {
  const input = effectFixture(
    `module Game;${declarations}function main():void{${body}}`,
    "size",
    false,
    "original",
  );
  const fills = provedFillRegions(input, finalPrivacy(input, input.candidate.shared));
  if ("kind" in fills) throw new Error(fills.detail);
  return validateResidualEffects(input, fills);
}

describe("counted byte address conversions", () => {
  it("should keep a tighter source-loop bound after a helper leaves its counter private", () => {
    const fixture = effectFixture(
      "module Game;let data:byte[1];function touch():void{data[0]=0;}" +
        "function main():void{for(let i:byte=0;i<8;i+=1){touch();if(i<25){poke($D400+i,0);}}}",
      "size",
      false,
      "original",
    );
    const input = fixture.loweringInput;
    if (input === undefined) throw new Error("Expected an independently lowered candidate");
    const loops = deriveFixedLoopFacts(input.program, undefined, "cycle-accounting");
    expect(loops).toHaveLength(1);
    const fn = loops[0]!.function;
    const operations = fn.blocks.flatMap((block) => block.operations);
    const write = operations.findLast((operation) => operation.kind === "memory-write");
    if (write?.kind !== "memory-write") throw new Error("Expected the raw store");
    const address = operations.find(
      (operation) => "result" in operation && operation.result === write.address,
    );
    if (address?.kind !== "binary") throw new Error("Expected the base-plus-counter address");
    // Both comparison premises remain in this construction.
    const guards = new Set(
      fn.blocks.flatMap((block) => (block.terminator.kind === "branch" ? [block.id] : [])),
    );
    const bounds = ordinalBoundsForFunction(fn.blocks, input, [], loops, false, guards);
    expect(bounds.get(write)?.get(address.right)).toBe(7n);
  });

  it("should admit exactly the 25 writable SID registers", () => {
    expect(observe("for(let i:byte=0;i<25;i+=1){poke($D400+i,0);}").kind).toBe("complete");
  });

  it("should keep the byte limit when another loop requires the conservative walk", () => {
    expect(
      observe(
        "for(let i:byte=0;i<25;i+=1){poke($D400+i,0);}" +
          "for(let j:byte=0;j<200;j+=1){data[j]=3;}",
        "let data:byte[200];",
      ).kind,
    ).toBe("complete");
  });
  it("should refuse the next SID register", () => {
    expect(observe("for(let i:byte=0;i<26;i+=1){poke($D400+i,0);}")).toMatchObject({
      kind: "rejected",
      reason: "Raw access needs a device, bank, stack or hardware-publication proof",
    });
  });

  it("should use the increased value at an access after the update", () => {
    expect(observe("let i:byte=0;while(i<25){i=i+1;poke($D400+i,0);}")).toMatchObject({
      kind: "rejected",
    });
  });

  it("should refuse a counter overwritten inside the body", () => {
    expect(observe("for(let i:byte=0;i<25;i+=1){i=26;poke($D400+i,0);}")).toMatchObject({
      kind: "rejected",
    });
  });

  it("should admit a nonwrapping stride of two inside the writable range", () => {
    expect(observe("for(let i:byte=0;i<25;i+=2){poke($D400+i,0);}").kind).toBe("complete");
  });

  it("should refuse a counter an interrupt can change", () => {
    expect(
      observe(
        "c64.system.setIRQ(&handler);for(i=0;i<25;i+=1){poke($D400+i,0);}c64.system.restoreIRQ();",
        "let i:byte;interrupt function handler():void{i=26;}",
      ),
    ).toMatchObject({ kind: "rejected" });
  });
});
