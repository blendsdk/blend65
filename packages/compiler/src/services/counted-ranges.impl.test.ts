import { describe, expect, it, vi } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import * as places from "../semantic/aggregate-place-proof.js";
import { validateResidualEffects } from "../../test-support/observer-fill-proofs.js";
import { validateSizeObservers } from "./size-observers.js";

/** Build the ordinary word-counter spelling used by the public measurements. */
function source(base: string, start = "0", limit = "25", step = "1", extra = "") {
  return `module Game;function main():void{
    let i:word=${start};
    while(i<${limit}){poke(${base}+i,0);${extra}i=i+${step};}
  }`;
}

/** Observe the real footprint query without supplying or substituting any bound. */
function capture(text: string) {
  const input = effectFixture(text, "size", false, "original");
  const indexed = input.checked.program.semantic.functions
    .flatMap((fn) => {
      const definitions = places.valueDefinitions(fn.blocks);
      return fn.blocks.flatMap(({ operations }) =>
        operations.filter(
          (operation) =>
            operation.kind === "memory-write" &&
            definitions.get(operation.address)?.kind === "binary",
        ),
      );
    })
    .find((operation) => operation.kind === "memory-write");
  if (!indexed || indexed.kind !== "memory-write") throw new Error("Missing indexed source write");
  const query = places.rawAccessFootprint;
  const ranges: ReturnType<typeof query>[] = [];
  const spy = vi.spyOn(places, "rawAccessFootprint").mockImplementation((...args) => {
    const result = query(...args);
    if (args[0].address === indexed.address) ranges.push(result);
    return result;
  });
  try {
    return { input, result: validateResidualEffects(input), ranges };
  } finally {
    spy.mockRestore();
  }
}

describe("literal counted-loop raw ranges", () => {
  it.each([
    ["SID", "$D400", 0xd400],
    ["RAM", "$C000", 0xc000],
  ] as const)("should prove the unsigned %s envelope at its source use", (_name, base, value) => {
    const { ranges, result } = capture(source(base));
    expect(ranges).toContainEqual([{ start: value, end: value + 24 }]);
    expect(result).not.toMatchObject({
      kind: "rejected",
      reason: "Raw address has no proved ordinary-RAM envelope",
    });
  });

  it("should retain the device refusal one byte beyond writable SID", () => {
    const { input, ranges, result } = capture(source("$D400", "0", "26"));
    expect(ranges).toContainEqual([{ start: 0xd400, end: 0xd419 }]);
    expect(result).toMatchObject({
      kind: "rejected",
      reason: "Raw access needs a device, bank, stack or hardware-publication proof",
    });
    expect(validateSizeObservers(input)).toMatchObject(result);
  });

  it("should reuse a proved nonzero start and non-unit literal stride", () => {
    const { ranges } = capture(`module Game;function main():void{
      for(let i:word=3;i<25;i+=2){poke($C000+i,0);}
    }`);
    // A conservative envelope may include unused ordinals; it must cover every
    // actual address without claiming that the stride visits the missing bytes.
    expect(ranges).toContainEqual([{ start: 0xc000, end: 0xc018 }]);
  });

  it.each([
    ["runtime start", source("$C000", "peekw($C100)")],
    ["runtime limit", source("$C000", "0", "peekw($C100)")],
    ["runtime step", source("$C000", "0", "25", "peekw($C100)")],
    ["other write", source("$C000", "0", "25", "1", "i=peekw($C100);")],
    ["counter address", source("$C000", "0", "25", "1", "poke(word(&i),0);")],
    [
      "counter wrap",
      `module Game;function main():void{
      for(let i:byte=254;i<255;i+=2){
        poke($C000+i,0);if(peek($C100)!=0){break;}
      }
    }`,
    ],
    ["address wrap", source("$FFF8")],
  ])("should leave an unproved %s without a new range", (_name, text) => {
    const { input, result, ranges } = capture(text);
    if (_name === "counter address") {
      expect(ranges).toEqual([]);
      expect(result).toMatchObject({
        kind: "rejected",
        reason: "Address transport has no complete named aggregate backing",
      });
      expect(validateSizeObservers(input)).toMatchObject(result);
      return;
    }
    expect(ranges.length).toBeGreaterThan(0);
    expect(ranges.every((range) => range === null)).toBe(true);
    expect(result).toMatchObject({
      kind: "rejected",
      reason: "Raw address has no proved ordinary-RAM envelope",
    });
    expect(validateSizeObservers(input)).toMatchObject(result);
  });

  it("should not assume a called routine preserves the private counter", () => {
    const text =
      source("$C000", "0", "25", "1", "touch();") + "function touch():void{poke($C200,1);}";
    const { result, ranges } = capture(text);
    expect(ranges.length).toBeGreaterThan(0);
    expect(ranges.every((range) => range === null)).toBe(true);
    expect(result).toMatchObject({
      kind: "rejected",
      reason: "Raw address has no proved ordinary-RAM envelope",
    });
  });

  it("should not add a counter range when a generated interrupt can run", () => {
    const { input, result, ranges } = capture(`module Game;
      interrupt function handler():void{poke($C200,1);}
      function main():void{
        c64.system.setIRQ(&handler);
        let i:word=0;while(i<25){poke($C000+i,0);i=i+1;}
        c64.system.restoreIRQ();
      }`);
    expect(ranges.length).toBeGreaterThan(0);
    expect(ranges.every((range) => range === null)).toBe(true);
    expect(result).toMatchObject({
      kind: "rejected",
      reason: "Raw address has no proved ordinary-RAM envelope",
    });
    expect(validateSizeObservers(input)).toMatchObject(result);
  });
});
