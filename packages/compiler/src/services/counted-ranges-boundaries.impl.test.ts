import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { deriveFixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { validateSizeObservers } from "./size-observers.js";

/** Match both real materialized counter homes through their source binding. */
function counterHomes(input: ReturnType<typeof effectFixture>) {
  const loop = deriveFixedLoopFacts(input.checked.program, undefined, true)[0];
  if (!loop) throw new Error("Missing the checked literal loop");
  return [input.reference.shared, input.candidate.shared].map((shared) => {
    const request = shared.certificate.inventory.requests.find(
      (item) =>
        item.binding !== null &&
        bindingIdentityKey(item.binding) === bindingIdentityKey(loop.counter) &&
        bindingIdentityKey(item.owner) === bindingIdentityKey(loop.function.id),
    );
    const home = shared.certificate.certificate.homes.find(
      (item) => item.requestId === request?.id,
    );
    if (!home) throw new Error("Missing an actual counter home");
    return home;
  });
}

/** Place the numeric envelope at an actual home, without forging any layout. */
function overlappingCounter() {
  const source = (address: string) => `module Game;function main():void{
    let i:word=0;while(i<25){poke($${address}+i,0);i=i+1;}
  }`;
  const pilot = effectFixture(source("C000"), "size", false, "original");
  const previous = counterHomes(pilot);
  const address = previous[0]!.address;
  const input = effectFixture(
    source(address.toString(16).padStart(4, "0")),
    "size",
    false,
    "original",
  );
  const actual = counterHomes(input);
  expect(actual.map((home) => home.address)).toEqual(previous.map((home) => home.address));
  expect(actual.some((home) => address <= home.address && address + 24 >= home.address + 1)).toBe(
    true,
  );
  return input;
}

describe("counted raw-range boundaries", () => {
  it.each([
    [
      "inclusive limit",
      `module Game;function main():void{
        let i:word=0;while(i<=24){poke($C000+i,0);i=i+1;}
      }`,
      "complete",
    ],
    [
      "countdown",
      `module Game;function main():void{
        for(let i:word=24;i>0;i-=1){poke($C000+i,0);}
      }`,
      "complete",
    ],
    [
      "zero trips",
      `module Game;function main():void{
        for(let i:word=25;i<25;i+=1){poke($C000+i,0);}
      }`,
      "Raw address has no proved ordinary-RAM envelope",
    ],
    [
      "RAM range into I/O",
      `module Game;function main():void{
        let i:word=0;while(i<25){poke($CFF0+i,0);i=i+1;}
      }`,
      "Raw access needs a device, bank, stack or hardware-publication proof",
    ],
    [
      "range covering its counter home",
      overlappingCounter,
      "Raw observation overlaps an actual original or selected object",
    ],
    [
      "two counters in one address",
      `module Game;function main():void{
        for(let i:word=0;i<25;i+=1){
          for(let j:word=0;j<25;j+=1){poke($C000+i+j,0);}
        }
      }`,
      "Raw address has no proved ordinary-RAM envelope",
    ],
  ] as const)("should retain the exact verdict for %s", (_name, specimen, reason) => {
    const input =
      typeof specimen === "string"
        ? effectFixture(specimen, "size", false, "original")
        : specimen();
    const result = validateSizeObservers(input);
    expect(result.kind === "complete" ? "complete" : result.reason).toBe(reason);
  });
});
