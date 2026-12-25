import { afterEach, describe, expect, it, vi } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import * as facts from "../semantic/fixed-loop-facts.js";
import * as ranges from "./size-observer-counted-ranges.js";
import { machineInstruction } from "../machine/lower-control.js";
import { closeStorage } from "../storage/closure.js";
import { closeSharedStorage } from "./shared-storage.js";
import { validateResidualEffects } from "../../test-support/observer-fill-proofs.js";

const SOURCE = `module Game;function main():void{
  let i:word=0;while(i<25){poke($C000+i,0);i=i+1;}
}`;
const CONTROL_REFUSAL =
  "Raw indirect calls, control flow, platform or asynchronous observations remain unproved";

afterEach(() => vi.restoreAllMocks());

describe("source-only counted range work", () => {
  it("should avoid range derivation when the independent platform check refuses", () => {
    const input = effectFixture(
      SOURCE.replace("i=i+1;", "i=i+1;c64.video.waitNextFrame();"),
      "size",
      false,
      "original",
    );
    const derive = vi.spyOn(facts, "deriveFixedLoopFacts");
    const adapt = vi.spyOn(ranges, "countedRawBounds");
    expect(validateResidualEffects(input)).toMatchObject({
      kind: "rejected",
      reason: CONTROL_REFUSAL,
    });
    expect(derive).not.toHaveBeenCalled();
    expect(adapt).not.toHaveBeenCalled();
  });

  it("should derive source ranges once when the same program reaches two candidate checks", () => {
    const input = effectFixture(SOURCE, "size", false, "original");
    const derive = vi.spyOn(facts, "deriveFixedLoopFacts");
    const adapt = vi.spyOn(ranges, "countedRawBounds");
    expect(validateResidualEffects(input).kind).toBe("complete");
    expect(validateResidualEffects({ ...input, candidate: { ...input.candidate } }).kind).toBe(
      "complete",
    );
    expect(derive).toHaveBeenCalledTimes(2);
    expect(adapt).toHaveBeenCalledTimes(1);
  });

  it("should keep independently checked programs separate even when their source text matches", () => {
    const first = effectFixture(SOURCE, "size", false, "original");
    const second = effectFixture(SOURCE, "size", false, "original");
    expect(first.checked.program).not.toBe(second.checked.program);
    const derive = vi.spyOn(facts, "deriveFixedLoopFacts");
    expect(validateResidualEffects(first).kind).toBe("complete");
    expect(validateResidualEffects(second).kind).toBe("complete");
    expect(derive).toHaveBeenCalledTimes(4);
  });

  it("should recheck the actual candidate body after source ranges have been cached", () => {
    const input = effectFixture(SOURCE, "size", false, "original");
    expect(validateResidualEffects(input).kind).toBe("complete");
    const original = input.candidate.lowered;
    const profile = original.program.storageProfile;
    if (!profile) throw new Error("Missing actual allocation profile");
    const functions = original.program.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block, index) =>
        index === 0
          ? {
              ...block,
              instructions: [
                machineInstruction(input.checked.profile.cpu, "nop", "implied", null),
                ...block.instructions,
              ],
            }
          : block,
      ),
    }));
    const lowered = { ...original, program: { ...original.program, functions } };
    const certificate = closeStorage(lowered.inventory, profile, lowered.binder);
    if (certificate.kind !== "complete") throw new Error("Failed actual storage closure");
    const shared = closeSharedStorage(
      lowered.program,
      lowered.binder,
      certificate,
      input.checked.profile,
    );
    if (shared.kind !== "complete") throw new Error("Failed actual final placement");
    expect(validateResidualEffects({ ...input, candidate: { lowered, shared } })).toMatchObject({
      kind: "rejected",
      reason: CONTROL_REFUSAL,
    });
  });
});
