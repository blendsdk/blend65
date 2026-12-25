import { afterEach, describe, expect, it, vi } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { analyzeProject } from "../frontend/service.js";
import { projectDiagnostic } from "../project/diagnostics.js";
import { deriveOptimizationFacts } from "../machine/optimization-facts.js";
import { collectSourceLoopNesting } from "../semantic/fixed-loop-facts.js";
import { PROTECTED_ORDER_REFUSAL } from "./size-observer-protected-writes.js";
import { protectedWriteFailure } from "../../test-support/observer-fill-proofs.js";
import * as layout from "../layout/c64-layout.js";
import * as observers from "./size-observers.js";
import { validateSizeObservers } from "./size-observers.js";
import { tryKnownYCandidate } from "./size-known-y.js";
import {
  closeCanonicalReference,
  closeCanonicalStorage,
  closeSizeCandidate,
  RETRY_UNAVAILABLE,
  proofReference,
  sizeSelectionPlans,
  tryDeadRestoreCandidate,
  trySuffixSpriteCandidate,
  retryOf,
  withRetryReferences,
  type CanonicalReferenceOutcome,
  type ClosedSizeCandidate,
  type SizeCandidateInput,
} from "./size-selection.js";

/**
 * Both values of `p` are read from fixed addresses, then a read through a
 * run-time pointer is compared against every store to protected memory before
 * `p` is passed on. The cleaned reference computes `p.y` straight into its
 * home ahead of the store to `p.x`, while an unrestricted recipe computes
 * `p.x` ahead of the read of `$C301`. Neither order matches the other.
 */
const SOURCE = `module Game;
struct T{x:byte;y:byte;}
function show(s:T):void{poke($C200,s.x);poke($C201,s.y);}
function main():void{
let p:T={x:peek($C300),y:peek($C301)};poke($C204,peek(peekw($C110)));show(p);
}`;

type Facts = ReturnType<typeof deriveOptimizationFacts>;
type Feasible = Extract<CanonicalReferenceOutcome, { readonly kind: "feasible" }>;

/** Check the source once and give the closures every case builds from. */
function program() {
  const { checked: fixture } = effectFixture(SOURCE, "size", false);
  const analyzed = analyzeProject(fixture.snapshot);
  if (analyzed.kind !== "complete") throw new Error("Missing checked source");
  const checked = {
    ...fixture,
    loopNesting: collectSourceLoopNesting(fixture.program, analyzed.program),
  };
  const facts = deriveOptimizationFacts({ checked, mode: "size" });
  const kept: Facts = Object.freeze({ ...facts, keepDestinationOrder: true as const });
  const close = (given: Facts): Feasible => {
    const storage = closeCanonicalStorage(checked, given);
    if (storage.kind !== "complete") throw new Error("Missing canonical storage");
    const reference = closeCanonicalReference(storage.value);
    if (reference.kind !== "feasible") throw new Error("Missing canonical reference");
    return reference;
  };
  const plan = (bundle: "closed" | "direct") => {
    const found = [...sizeSelectionPlans({ checked })].find(
      ({ nonLoopBundle, loopPolicy, startupPolicy }) =>
        nonLoopBundle === bundle && loopPolicy === "original" && startupPolicy === "full",
    );
    if (found === undefined) throw new Error(`Missing ${bundle} recipe`);
    return found;
  };
  /** The reference's own dead homes and unread bytes, as every recipe receives them. */
  const recipeFacts = (reference: Feasible, base: Facts = facts): Facts =>
    Object.freeze({
      ...base,
      ...(reference.checked.deadHomes === undefined
        ? {}
        : { deadHomes: reference.checked.deadHomes }),
      unreadBytes: reference.checked.unreadBytes ?? new Set<string>(),
    });
  return { checked, facts, kept, close, plan, recipeFacts };
}

/** A reference, the program's by default, with a counted kept-order twin. */
function counted(
  subject: ReturnType<typeof program>,
  options: { readonly base?: Feasible; readonly twin?: () => CanonicalReferenceOutcome } = {},
) {
  const { twin } = options;
  const first = options.base ?? subject.close(subject.facts);
  const state = { closes: 0 };
  const reference = withRetryReferences(first, () => {
    state.closes += 1;
    return twin === undefined ? subject.close(subject.kept) : twin();
  });
  if (reference.kind !== "feasible") throw new Error("Missing canonical reference");
  return { first, reference, state };
}

function complete(result: ReturnType<typeof closeSizeCandidate>): ClosedSizeCandidate {
  if (result.kind !== "complete")
    throw new Error(result.kind === "rejected" ? result.reason : JSON.stringify(result.failure));
  return result.value;
}

/** The reference a recipe is proved against, which must be there. */
function proofOf(plan: SizeCandidateInput["plan"], reference: SizeCandidateInput["reference"]) {
  const proof = proofReference(plan, reference);
  if (proof.kind !== "reference") throw new Error(`No proof reference: ${proof.kind}`);
  return proof.reference;
}

/** The marked recipe a retry produces for this program. */
function markedPlan(
  subject: ReturnType<typeof program>,
  reference: SizeCandidateInput["reference"],
  first: Feasible,
) {
  return complete(
    closeSizeCandidate({
      checked: subject.checked,
      reference,
      plan: subject.plan("closed"),
      optimizationFacts: subject.recipeFacts(first),
    }),
  ).plan;
}

/** A refusal for resources, standing in for a reference that did not fit. */
function resourceRejected(): CanonicalReferenceOutcome {
  return {
    kind: "resource-rejected",
    stage: "storage",
    failure: { kind: "failure", category: "source", diagnostics: [] },
    facts: {},
  };
}

/** An internal failure while closing a reference. */
const INTERNAL: CanonicalReferenceOutcome = {
  kind: "failure",
  failure: {
    kind: "failure",
    category: "compiler",
    diagnostics: [projectDiagnostic("COMPILER_INCOMPLETE", "Injected reference fault", null)],
  },
};

const marker = (id: string) => id.split(":").filter((segment) => segment === "ordered-reference");

describe("the retry against the reference that kept the order", () => {
  it("should retry a refused recipe once, marked, and close the twin once", () => {
    const subject = program();
    const { first, reference, state } = counted(subject);
    expect(first.checked.lowered.destinationMoves).toEqual({ moved: 1, crossings: 1 });
    const plan = subject.plan("closed");
    const input = {
      checked: subject.checked,
      reference,
      plan,
      optimizationFacts: subject.recipeFacts(first),
    };
    const retried = complete(closeSizeCandidate(input));
    expect(retried.plan.id).toBe(plan.id.replace(/:full$/u, ":full:ordered-reference"));
    expect(retryOf(retried.plan)).toBe("ordered-reference");
    expect(retried.cost.programBytes).toBe(694);
    expect(state.closes).toBe(1);
    // A second recipe of the same program reuses the twin.
    complete(closeSizeCandidate(input));
    expect(state.closes).toBe(1);
  });

  it("should not retry a refusal other than the order check", () => {
    const subject = program();
    const { first, reference, state } = counted(subject);
    const result = closeSizeCandidate({
      checked: subject.checked,
      reference,
      plan: subject.plan("direct"),
      optimizationFacts: subject.recipeFacts(first),
    });
    expect(result.kind).toBe("rejected");
    if (result.kind === "rejected") {
      expect(result.reason).not.toBe(PROTECTED_ORDER_REFUSAL);
      expect(retryOf(result.plan)).toBeUndefined();
    }
    expect(state.closes).toBe(0);
  });

  it("should not retry an order refusal when neither side moved a protected store", () => {
    const subject = program();
    const first = subject.close(subject.facts);
    // The same reference, reporting no move, and a recipe that keeps the order.
    const { destinationMoves: _moves, ...lowered } = first.checked.lowered;
    const { reference, state } = counted(subject, {
      base: { ...first, checked: { ...first.checked, lowered } },
    });
    const result = closeSizeCandidate({
      checked: subject.checked,
      reference,
      plan: subject.plan("closed"),
      optimizationFacts: subject.recipeFacts(first, subject.kept),
    });
    expect(result.kind === "rejected" && result.reason).toBe(PROTECTED_ORDER_REFUSAL);
    expect(state.closes).toBe(0);
  });

  it("should retry when only the reference moved a protected store", () => {
    const subject = program();
    const { first, reference, state } = counted(subject);
    // The recipe keeps the order itself, so only the reference has moved.
    const retried = complete(
      closeSizeCandidate({
        checked: subject.checked,
        reference,
        plan: subject.plan("closed"),
        optimizationFacts: subject.recipeFacts(first, subject.kept),
      }),
    );
    expect(retryOf(retried.plan)).toBe("ordered-reference");
    expect(state.closes).toBe(1);
  });

  it("should retry when only the recipe moved a protected store", () => {
    const subject = program();
    // The program's reference here keeps the order, so only the recipe moves.
    const ordered = subject.close(subject.kept);
    expect(ordered.checked.lowered.destinationMoves?.crossings ?? 0).toBe(0);
    const { reference, state } = counted(subject, { base: ordered });
    const retried = complete(
      closeSizeCandidate({
        checked: subject.checked,
        reference,
        plan: subject.plan("closed"),
        optimizationFacts: subject.recipeFacts(ordered),
      }),
    );
    expect(retryOf(retried.plan)).toBe("ordered-reference");
    expect(state.closes).toBe(1);
  });

  it("should keep the first refusal when no twin is attached", () => {
    const subject = program();
    const first = subject.close(subject.facts);
    const result = closeSizeCandidate({
      checked: subject.checked,
      reference: first,
      plan: subject.plan("closed"),
      optimizationFacts: subject.recipeFacts(first),
    });
    expect(result.kind === "rejected" && result.reason).toBe(PROTECTED_ORDER_REFUSAL);
    if (result.kind === "rejected") expect(retryOf(result.plan)).toBeUndefined();
  });

  it("should refuse for good when the marked recipe is refused as well", () => {
    const subject = program();
    // A twin that did not keep the order: the marked recipe still disagrees with it.
    const { first, reference, state } = counted(subject, {
      twin: () => subject.close(subject.facts),
    });
    const result = closeSizeCandidate({
      checked: subject.checked,
      reference,
      plan: subject.plan("closed"),
      optimizationFacts: subject.recipeFacts(first),
    });
    expect(result.kind === "rejected" && result.reason).toBe(PROTECTED_ORDER_REFUSAL);
    if (result.kind === "rejected") expect(marker(result.plan.id)).toHaveLength(1);
    expect(state.closes).toBe(1);
  });
});

describe("when the reference that kept the order is not there", () => {
  it("should stop the build when closing that reference fails internally", () => {
    const subject = program();
    const { first, reference, state } = counted(subject, { twin: () => INTERNAL });
    const result = closeSizeCandidate({
      checked: subject.checked,
      reference,
      plan: subject.plan("closed"),
      optimizationFacts: subject.recipeFacts(first),
    });
    expect(result.kind).toBe("failure");
    if (result.kind === "failure" && INTERNAL.kind === "failure")
      expect(result.failure).toBe(INTERNAL.failure);
    expect(state.closes).toBe(1);
  });

  it("should keep the first refusal when that reference does not fit", () => {
    const subject = program();
    const { first, reference, state } = counted(subject, {
      twin: () => resourceRejected(),
    });
    const result = closeSizeCandidate({
      checked: subject.checked,
      reference,
      plan: subject.plan("closed"),
      optimizationFacts: subject.recipeFacts(first),
    });
    expect(result.kind === "rejected" && result.reason).toBe(PROTECTED_ORDER_REFUSAL);
    if (result.kind === "rejected") expect(retryOf(result.plan)).toBeUndefined();
    expect(state.closes).toBe(1);
  });

  it("should refuse a marked recipe instead of proving it against the first reference", () => {
    const subject = program();
    const first = subject.close(subject.facts);
    const { reference: unfit } = counted(subject, { twin: () => resourceRejected() });
    const { reference: broken } = counted(subject, { twin: () => INTERNAL });
    const { reference } = counted(subject);
    const plan = markedPlan(subject, reference, first);
    expect(proofReference(plan, first).kind).toBe("unavailable");
    expect(proofReference(plan, unfit).kind).toBe("unavailable");
    expect(proofReference(plan, broken).kind).toBe("failure");
    const close = (given: SizeCandidateInput["reference"], facts?: Facts) =>
      closeSizeCandidate({
        checked: subject.checked,
        reference: given,
        plan,
        ...(facts === undefined ? {} : { optimizationFacts: facts }),
      });
    for (const result of [
      close(first, subject.recipeFacts(first)),
      close(unfit, subject.recipeFacts(first)),
      // Without facts to extend there is nothing to keep the order with.
      close(reference),
    ]) {
      expect(result.kind === "rejected" && result.reason).toBe(RETRY_UNAVAILABLE);
      if (result.kind === "rejected") expect(result.plan).toBe(plan);
    }
    expect(close(broken, subject.recipeFacts(first)).kind).toBe("failure");
  });
});

describe("a retried recipe keeps its reference", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** One retried recipe with the input every later step starts from. */
  function retried() {
    const subject = program();
    const { first, reference, state } = counted(subject);
    const input: SizeCandidateInput = {
      checked: subject.checked,
      reference,
      plan: subject.plan("closed"),
      optimizationFacts: subject.recipeFacts(first),
    };
    const value = complete(closeSizeCandidate(input));
    return { subject, first, reference, state, input, value };
  }

  it("should prove only against the reference that kept the order", () => {
    const { subject, first, reference, value } = retried();
    const candidate = { lowered: value.pipeline.lowered, shared: value.shared };
    const proof = proofOf(value.plan, reference);
    expect(proof).not.toBe(reference);
    expect(proof.kind === "feasible" && proof.checked.lowered.destinationMoves).toBeUndefined();
    const own = validateSizeObservers({ checked: subject.checked, reference: proof, candidate });
    expect(own.kind).toBe("complete");
    const other = validateSizeObservers({ checked: subject.checked, reference: first, candidate });
    expect(other.kind === "rejected" && other.reason).toBe(PROTECTED_ORDER_REFUSAL);
  });

  it("should build a later step against the same reference without closing it again", () => {
    const { input, value, state } = retried();
    const sibling = tryKnownYCandidate({ ...input, plan: value.plan });
    expect(sibling).not.toBeNull();
    if (sibling!.kind === "complete") {
      expect(sibling!.value.plan.id).toBe(`${value.plan.id}:known-y`);
    } else {
      expect(sibling!.kind).toBe("rejected");
      if (sibling!.kind === "rejected") {
        expect(sibling!.plan.id).toBe(`${value.plan.id}:known-y`);
        expect(sibling!.reason).not.toBe(PROTECTED_ORDER_REFUSAL);
      }
    }
    expect(state.closes).toBe(1);
  });

  it("should carry the mark into a construction that builds on the retried incumbent", () => {
    const { input, value, state } = retried();
    const trial = tryDeadRestoreCandidate(input, value);
    const id = trial.kind === "complete" ? trial.value.plan.id : trial.plan.id;
    expect(id).toBe(`${value.plan.id}:dead-restore`);
    if (trial.kind === "rejected") expect(trial.reason).not.toBe(PROTECTED_ORDER_REFUSAL);
    expect(trial.kind).not.toBe("failure");
    expect(state.closes).toBe(1);
  });

  it("should prove a placement built on the retried incumbent against the same reference", () => {
    const { input, reference, value, state } = retried();
    // The program has no sprite sheet, so the layout is asked to ignore the
    // offered slot; what matters is the reference the placement is proved against.
    const place = layout.layoutC64Program;
    vi.spyOn(layout, "layoutC64Program").mockImplementation(
      ({ spriteReservation: _ignored, ...rest }) => place(rest),
    );
    const validate = observers.validateSizeObservers;
    const proved: unknown[] = [];
    vi.spyOn(observers, "validateSizeObservers").mockImplementation((given) => {
      proved.push(given.reference);
      return validate(given);
    });
    const trial = trySuffixSpriteCandidate(input, value, { id: "sheet", start: 0x3000 }, "suffix");
    const id = trial.kind === "complete" ? trial.value.plan.id : trial.plan.id;
    expect(id).toBe(`${value.plan.id}:sprite-before-suffix`);
    expect(proved.length).toBeGreaterThan(0);
    expect(new Set(proved)).toEqual(new Set([proofOf(value.plan, reference)]));
    if (trial.kind === "rejected") expect(trial.reason).not.toBe(PROTECTED_ORDER_REFUSAL);
    expect(state.closes).toBe(1);
  });

  it("should refuse a retried recipe whose protected stores are put out of order", () => {
    const { subject, reference, value } = retried();
    const proof = proofOf(value.plan, reference);
    const program = value.shared.layout.program;
    const main = program.functions.find(({ sourceName }) => sourceName === "Game.main");
    const block = main?.blocks[0];
    if (main === undefined || block === undefined) throw new Error("Missing main");
    const code = block.instructions;
    // Main parks both values, then copies x and then y into the home of `p`.
    const homes = code
      .map((instruction, at) => ({ instruction, at }))
      .filter(({ instruction }) => instruction.opcode === "sta")
      .slice(2, 4);
    expect(homes).toHaveLength(2);
    const [x, y] = homes as [(typeof homes)[number], (typeof homes)[number]];
    expect(y.at - x.at).toBe(2);
    const faulted = [
      ...code.slice(0, x.at - 1),
      ...code.slice(y.at - 1, y.at + 1),
      ...code.slice(x.at - 1, x.at + 1),
      ...code.slice(y.at + 1),
    ];
    const shared = {
      ...value.shared,
      layout: {
        ...value.shared.layout,
        program: {
          ...program,
          functions: program.functions.map((fn) =>
            fn === main
              ? { ...main, blocks: [{ ...block, instructions: faulted }, ...main.blocks.slice(1)] }
              : fn,
          ),
        },
      },
    };
    // The order proof is asked directly: a hand-edited layout no longer belongs to
    // its producers, which the full observer refuses before any order is compared.
    const reads = new Set(
      subject.checked.program.semantic.functions.flatMap(({ blocks }) =>
        blocks.flatMap(({ operations }) =>
          operations.filter(
            (operation) =>
              operation.kind === "memory-read" &&
              SOURCE.slice(operation.span.start, operation.span.end).startsWith("peek(peekw"),
          ),
        ),
      ),
    );
    expect(reads.size).toBe(1);
    const lowered = value.pipeline.lowered;
    const checked = subject.checked;
    const intact = { checked, reference: proof, candidate: { lowered, shared: value.shared } };
    expect(protectedWriteFailure(intact, reads)).toBeNull();
    const result = protectedWriteFailure({ ...intact, candidate: { lowered, shared } }, reads);
    expect(result?.reason).toBe(PROTECTED_ORDER_REFUSAL);
    // The full observer refuses the edited layout as well, before it gets to the order.
    const full = validateSizeObservers({ ...intact, candidate: { lowered, shared } });
    expect(full.kind).not.toBe("complete");
  });
});
