import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { selectTargetProfile } from "../target/profile.js";
import { validateSizeObservers } from "./size-observers.js";

/** Close an independently lowered normal recipe, never exact-reference reuse. */
function observe(body: string, model = "6581") {
  const input = effectFixture(
    `module Game;let sample:word;function main():void{${body}}`,
    "size",
    false,
    "original",
    `c64-pal-prg-kernal-${model}`,
  );
  expect(input.candidate.lowered).not.toBe(
    input.reference.kind === "feasible" ? input.reference.checked.lowered : undefined,
  );
  return validateSizeObservers(input);
}

describe.each(["6581", "8580"])("ordinary canonical SID windows on %s", (model) => {
  it("should expose the canonical SID base as a selected machine fact", () => {
    const result = selectTargetProfile(`c64-pal-prg-kernal-${model}`);
    expect(result.kind).toBe("complete");
    if (result.kind !== "complete") return;
    expect(result.profile.machine).toHaveProperty("sidBase", 0xd400);
  });

  it.each(Array.from({ length: 25 }, (_, offset) => 0xd400 + offset))(
    "should admit one attributed write at %i",
    (address) => {
      expect(observe(`poke($${address.toString(16)},0);`, model).kind).toBe("complete");
    },
  );

  it.each([0xd419, 0xd41a, 0xd41b, 0xd41c])("should admit one attributed read at %i", (address) => {
    expect(observe(`sample=word(peek($${address.toString(16)}));`, model).kind).toBe("complete");
  });

  it.each([0xd3ff, 0xd419, 0xd41c, 0xd41d, 0xd41f, 0xd420, 0xd500, 0xd7ff])(
    "should refuse a write outside the writable window at %i",
    (address) => {
      expect(observe(`poke($${address.toString(16)},0);`, model).kind).not.toBe("complete");
    },
  );

  it.each([0xd400, 0xd418, 0xd41d, 0xd41f, 0xd420, 0xd500, 0xd7ff])(
    "should refuse a source read outside the readable window at %i",
    (address) => {
      expect(observe(`sample=word(peek($${address.toString(16)}));`, model).kind).not.toBe(
        "complete",
      );
    },
  );

  it("should admit a low-first word wholly inside each directional window", () => {
    expect(observe("pokew($D417,$1234);", model).kind).toBe("complete");
    expect(observe("sample=peekw($D41B);", model).kind).toBe("complete");
  });

  it("should refuse a word crossing either directional boundary", () => {
    expect(observe("pokew($D418,$1234);", model).kind).not.toBe("complete");
    expect(observe("sample=peekw($D41C);", model).kind).not.toBe("complete");
  });

  it("should admit the same indexed-store discarded read in both actual layouts", () => {
    expect(observe("poke($D400+word(peek($C000)&7),0);", model).kind).toBe("complete");
  });

  it("should retain every ordered source access, including oscillator and envelope reads", () => {
    expect(
      observe(
        "poke($D400,1);sample=word(peek($D41B));poke($D418,2);sample=sample+word(peek($D41C));",
        model,
      ).kind,
    ).toBe("complete");
  });

  it("should retain refusal of an unbounded address and a possible mirror", () => {
    expect(observe("poke(peekw($C000),0);", model).kind).not.toBe("complete");
    expect(observe("poke($D400+word(peek($C000)&31),0);", model).kind).not.toBe("complete");
  });
});
