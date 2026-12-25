import { afterEach, describe, expect, it, vi } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { analyzeProject } from "../frontend/service.js";
import { deriveOptimizationFacts } from "../machine/optimization-facts.js";
import { collectSourceLoopNesting } from "../semantic/fixed-loop-facts.js";
import * as interference from "../storage/interference.js";
import * as protection from "../storage/run-time-read-protection.js";
import {
  MISPLACED_STORE_REFUSAL,
  PROTECTED_ORDER_REFUSAL,
  UNRECORDED_STORE_REFUSAL,
} from "./size-observer-protected-writes.js";
import {
  RETRY_FACTS,
  closeCanonicalReference,
  closeCanonicalStorage,
  closeSizeCandidate,
  retryOf,
  sizeSelectionPlans,
  withRetryReferences,
  type RetryKind,
  type SizeCandidateInput,
} from "./size-selection.js";

/**
 * A private value may use the byte of a record that is out of use. The check that compares two
 * builds then finds a store it cannot explain and refuses the pair. The recipe is built once
 * more with private values kept off such bytes, and the check itself stays as strict as it was.
 */

/** A private value on a byte of the record, and a read that could find that byte. */
const TURNS = `module Game;struct S{value:word;colour:byte;}function main():void{
let first:S={value:peekw($C300),colour:peek($C302)};pokew($C200,first.value+1);poke($C202,first.colour+1);
let seed:byte=peek($C120);let w:byte=seed+3;poke($C204,peek(peekw($C110)));poke($C20A,w);poke($C20B,w);}`;

/** The same, in a function that gives the private value back through two equal returns. */
const RETURNS = `module Game;struct S{value:word;colour:byte;}
function later():byte{let seed:byte=peek($C121);let w:byte=seed+3;poke($C204,peek(peekw($C110)));poke($C20A,w);
if(peek($C122)>9){poke($C20B,1);return w;}poke($C20B,w);return w;}
function main():void{let first:S={value:peekw($C300),colour:peek($C302)};
pokew($C200,first.value+1);poke($C202,first.colour+1);poke($C20C,later());}`;

/** The recipe computes the fields in another order than the reference. */
const ORDER = `module Game;struct T{x:byte;y:byte;}
function show(s:T):void{poke($C200,s.x);poke($C201,s.y);}
function main():void{let p:T={x:peek($C300),y:peek($C301)};poke($C204,peek(peekw($C110)));show(p);}`;

/** The record and the private value belong to two functions that never run at the same time. */
const FUNCTIONS = `module Game;struct S{value:word;colour:byte;}
function build():void{let first:S={value:peekw($C300),colour:peek($C302)};pokew($C200,first.value+1);poke($C202,first.colour+1);}
function later():void{let seed:byte=peek($C120);let w:byte=seed+3;poke($C204,peek(peekw($C110)));poke($C20A,w);poke($C20B,w);}
function main():void{build();later();}`;

const REFUSALS: readonly string[] = [UNRECORDED_STORE_REFUSAL, MISPLACED_STORE_REFUSAL];

/** Check a source and close its reference, noting every further reference that is asked for. */
function program(source: string) {
  const { checked: fixture } = effectFixture(source, "size", false);
  const analyzed = analyzeProject(fixture.snapshot);
  if (analyzed.kind !== "complete") throw new Error("Missing checked source");
  const loopNesting = collectSourceLoopNesting(fixture.program, analyzed.program);
  const checked = { ...fixture, loopNesting };
  const facts = deriveOptimizationFacts({ checked, mode: "size" });
  const close = (given: typeof facts) => {
    const storage = closeCanonicalStorage(checked, given);
    if (storage.kind !== "complete") throw new Error("Missing canonical storage");
    const reference = closeCanonicalReference(storage.value);
    if (reference.kind !== "feasible") throw new Error("Missing canonical reference");
    return reference;
  };
  const first = close(facts);
  const asked: RetryKind[] = [];
  const reference = withRetryReferences(first, (retry) => {
    asked.push(retry);
    return close(Object.freeze({ ...facts, ...RETRY_FACTS[retry] }));
  });
  const { deadHomes, unreadBytes = new Set<string>() } = first.checked;
  const plans = [...sizeSelectionPlans({ checked })];
  const plan = (bundle: "closed" | "direct") =>
    plans.find(
      ({ nonLoopBundle, loopPolicy, startupPolicy }) =>
        nonLoopBundle === bundle && loopPolicy === "original" && startupPolicy === "full",
    )!;
  const build = (
    given: SizeCandidateInput["plan"] = plan("closed"),
    against: SizeCandidateInput["reference"] = reference,
    extra: Partial<typeof facts> = {},
  ) =>
    closeSizeCandidate({
      checked,
      reference: against,
      plan: given,
      optimizationFacts: {
        ...facts,
        ...(deadHomes === undefined ? {} : { deadHomes }),
        unreadBytes,
        ...extra,
      },
    });
  return { first, reference, asked, plan, build };
}

/** The accepted build, or an error that names the refusal. */
function accepted(result: ReturnType<typeof closeSizeCandidate>) {
  if (result.kind !== "complete")
    throw new Error(result.kind === "rejected" ? result.reason : JSON.stringify(result.failure));
  return result.value;
}

/** Leave out the conflicts that keep private values apart, so that the wish has no effect. */
function withoutSeparation(): void {
  const { buildInterference } = interference;
  vi.spyOn(interference, "buildInterference").mockImplementation((inventory, ...rest) => {
    const { separateExposed: _ignored, ...plain } = inventory;
    return buildInterference(plain, ...rest);
  });
}

afterEach(() => vi.restoreAllMocks());

describe("a recipe refused for a private value on the byte of a record", () => {
  it.each([
    { where: "in one function", source: TURNS },
    { where: "before two equal returns", source: RETURNS },
  ])("should be accepted with the two kept apart $where", ({ source }) => {
    const { first, asked, build } = program(source);
    const refused = build(undefined, first);
    expect(refused.kind === "rejected" && REFUSALS.includes(refused.reason)).toBe(true);

    const value = accepted(build());
    expect(retryOf(value.plan)).toBe("separate-reference");
    expect(asked).toEqual(["separate-reference"]);
    expect(protection.sharesExposedByte(value.shared.certificate)).toBe(false);
  });

  it("should be compared with a reference in which two functions share no such byte either", () => {
    const { first, reference } = program(FUNCTIONS);
    expect(protection.sharesExposedByte(first.shared.certificate)).toBe(true);
    if (reference.kind !== "feasible") throw new Error("Missing canonical reference");
    for (const kind of ["separate-reference", "ordered-reference"] as const) {
      const twin = reference.retryReference!(kind);
      if (twin.kind !== "feasible") throw new Error("Missing retry reference");
      expect(protection.sharesExposedByte(twin.shared.certificate)).toBe(false);
    }
  });

  it("should share that reference with every other recipe of the program", () => {
    const { asked, plan, build } = program(TURNS);
    const value = accepted(build());
    // The marked recipe built again, and the other recipe, whatever its verdict is.
    expect(retryOf(accepted(build(value.plan)).plan)).toBe("separate-reference");
    build(plan("direct"));
    expect(asked).toEqual(["separate-reference"]);
  });

  it("should stay refused by the same check when keeping them apart has no effect", () => {
    withoutSeparation();
    const { asked, build } = program(TURNS);
    const result = build();
    expect(asked).toEqual(["separate-reference"]);
    if (result.kind !== "rejected") throw new Error("Expected a refusal");
    expect(REFUSALS).toContain(result.reason);
    expect(retryOf(result.plan)).toBe("separate-reference");
  });

  it("should not be built again when it stands in for a recipe that closed at first", () => {
    const { asked, build } = program(TURNS);
    const result = build(undefined, undefined, { widerLives: true });
    expect(asked).toEqual([]);
    expect(result.kind === "rejected" && REFUSALS.includes(result.reason)).toBe(true);
  });

  it("should not be built again when no private value lies on an exposed byte", () => {
    vi.spyOn(protection, "sharesExposedByte").mockReturnValue(false);
    const { asked, build } = program(TURNS);
    const result = build();
    expect(asked).toEqual([]);
    if (result.kind !== "rejected") throw new Error("Expected a refusal");
    expect(REFUSALS).toContain(result.reason);
    expect(retryOf(result.plan)).toBeUndefined();
  });
});

describe("the two reasons to build a recipe once more", () => {
  it("should keep the order only when the order is refused", () => {
    const { first, asked, build } = program(ORDER);
    const refused = build(undefined, first);
    expect(refused.kind === "rejected" && refused.reason).toBe(PROTECTED_ORDER_REFUSAL);
    expect(retryOf(accepted(build()).plan)).toBe("ordered-reference");
    expect(asked).toEqual(["ordered-reference"]);
  });

  it("should keep values apart as well when the order is kept", () => {
    const { asked, plan, build } = program(TURNS);
    const { id } = plan("closed");
    const value = accepted(build({ ...plan("closed"), id: `${id}:ordered-reference` }));
    expect(asked).toEqual(["ordered-reference"]);
    expect(protection.sharesExposedByte(value.shared.certificate)).toBe(false);
  });

  it("should have a reference of their own each", () => {
    const { reference, asked } = program(TURNS);
    if (reference.kind !== "feasible") throw new Error("Missing canonical reference");
    const kinds = ["separate-reference", "ordered-reference", "separate-reference"] as const;
    const [separate, ordered, again] = kinds.map((kind) => reference.retryReference!(kind));
    expect(asked).toEqual(["separate-reference", "ordered-reference"]);
    expect(again).toBe(separate);
    expect(ordered).not.toBe(separate);
    expect(separate).toMatchObject({ kind: "feasible", retry: "separate-reference" });
    expect(ordered).toMatchObject({ kind: "feasible", retry: "ordered-reference" });
  });
});
