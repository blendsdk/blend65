import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { validateResidualEffects } from "../../test-support/observer-fill-proofs.js";
import { validateSizeObservers } from "./size-observers.js";
import { unchangedRawBody } from "./size-observer-unchanged-raw.js";

/** Private cleanup may change code beside a raw read without changing its source effects. */
const SOURCE = `module Game;
place(at: $C200) let result:byte;
function main():void{
  let pair:byte[2]=[1,2];
  for(let i:word=0;i<25;i+=1){result=peek($C000+i)+pair[0];}
}`;

describe("raw-read admission is monotone as address knowledge improves", () => {
  it("should preserve an accepted changed loop when its raw read gains a range", () => {
    const input = effectFixture(SOURCE, "size", false, "original", "c64-pal-prg-kernal-6581", true);
    expect(unchangedRawBody(input, input.checked.program.semantic.main)).toBe(false);
    const residual = validateResidualEffects(input);
    expect(residual.kind, residual.kind === "complete" ? "" : residual.reason).toBe("complete");
    const complete = validateSizeObservers(input);
    expect(complete.kind, complete.kind === "complete" ? "" : complete.reason).toBe("complete");
  });
});
