import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  functionOrderSource,
  withFunctionOrderBuild,
} from "../../test-support/function-order-public-fixture.js";
import * as sharedStorage from "./shared-storage.js";
import * as observers from "./size-observers.js";
import * as finalProof from "./final-representation-proof.js";
import * as evidence from "./evidence.js";
import * as shape from "./final-shape.js";
import * as routes from "./route-admission.js";
import * as selection from "./whole-program-selection.js";

afterEach(() => vi.restoreAllMocks());

/**
 * Observe the real attestor and restrict fault injection to its final acceptance
 * callback. Earlier construction/selection proofs keep their real behavior.
 * The step before it would leave no branch across a page here, and so no other
 * order to accept; it has its own tests.
 */
function trackPlacement() {
  vi.spyOn(shape, "finalShape").mockReturnValue(undefined);
  const original = sharedStorage.tryPlacedFunctionOrder;
  const state = {
    accepting: false,
    entered: 0,
    completed: 0,
    layouts: new WeakSet<Parameters<typeof evidence.sizeCostVector>[0]>(),
  };
  vi.spyOn(sharedStorage, "tryPlacedFunctionOrder").mockImplementation((...args) => {
    const accept = args[4];
    const result = original(args[0], args[1], args[2], args[3], (candidate) => {
      state.entered++;
      state.accepting = true;
      try {
        return accept(candidate);
      } finally {
        state.accepting = false;
      }
    });
    if (result !== undefined) {
      state.completed++;
      state.layouts.add(result.shared.layout);
    }
    return result;
  });
  return state;
}

it.each(["error", "rejected"] as const)(
  "propagates an observer %s only according to its terminal/refusal contract",
  async (kind) => {
    const state = trackPlacement();
    const original = observers.validateSizeObservers;
    vi.spyOn(observers, "validateSizeObservers").mockImplementation((input) =>
      state.accepting
        ? { kind, reason: "Injected final observer result", source: null, objectId: null }
        : original(input),
    );
    await withFunctionOrderBuild(
      functionOrderSource(14),
      "size",
      async (built) => {
        expect(state.entered).toBe(1);
        if (kind === "error") {
          expect(built.kind).toBe("failure");
          expect(built.diagnostics.some(({ code }) => code === "COMPILER_LAYOUT")).toBe(true);
        } else {
          expect(built.kind).toBe("success");
          if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
          const costs = JSON.parse(
            await readFile(join(built.generation.directory, ".costs.json"), "utf8"),
          );
          expect(costs.decisions[0].functionOrder).toBeUndefined();
        }
      },
      true,
    );
  },
  120000,
);

it.each(["invariant", "invalid"] as const)(
  "propagates a final representation %s only according to its terminal/refusal contract",
  async (kind) => {
    const state = trackPlacement();
    const original = finalProof.validateFinalRepresentation;
    vi.spyOn(finalProof, "validateFinalRepresentation").mockImplementation((...args) =>
      !state.accepting
        ? original(...args)
        : kind === "invariant"
          ? { kind: "invariant", reason: "Injected final representation result" }
          : { kind: "invalid", diagnostics: [] },
    );
    await withFunctionOrderBuild(
      functionOrderSource(14),
      "size",
      async (built) => {
        expect(state.entered).toBe(1);
        if (kind === "invariant") {
          expect(built.kind).toBe("failure");
          expect(built.diagnostics.some(({ code }) => code === "COMPILER_LAYOUT")).toBe(true);
        } else {
          expect(built.kind).toBe("success");
          if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
          const costs = JSON.parse(
            await readFile(join(built.generation.directory, ".costs.json"), "utf8"),
          );
          expect(costs.decisions[0].functionOrder).toBeUndefined();
        }
      },
      true,
    );
  },
  120000,
);

it.each(["bytes", "resources"] as const)(
  "retains the incumbent if placement changes %s",
  async (field) => {
    const state = trackPlacement();
    const original = evidence.sizeCostVector;
    let repriced = false;
    vi.spyOn(evidence, "sizeCostVector").mockImplementation((...args) => {
      const vector = original(...args);
      if (!state.layouts.has(args[0])) return vector;
      repriced = true;
      return field === "bytes"
        ? { ...vector, programBytes: vector.programBytes + 1 }
        : {
            ...vector,
            resources: vector.resources.map((resource, index) =>
              index === 0 ? { ...resource, value: resource.value + 1 } : resource,
            ),
          };
    });
    await withFunctionOrderBuild(
      functionOrderSource(14),
      "size",
      async (built) => {
        expect(state.completed).toBe(1);
        expect(repriced).toBe(true);
        expect(built.kind).toBe("success");
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const costs = JSON.parse(
          await readFile(join(built.generation.directory, ".costs.json"), "utf8"),
        );
        expect(costs.decisions[0].functionOrder).toBeUndefined();
      },
      true,
    );
  },
  120000,
);

it("refuses relocation when a required route proof cannot be refreshed", async () => {
  const state = trackPlacement();
  const select = selection.selectWholeProgram;
  let routeRequired = false;
  // Isolate the publication guard from ranking: supply a closed, known-cost
  // incumbent with an earlier admission record, then refuse only its renewal.
  vi.spyOn(selection, "selectWholeProgram").mockImplementation((input) => {
    const outcome = select({ ...input, mode: "size" });
    if (outcome.kind !== "decided") return outcome;
    const chosen = outcome.decision.candidates.find(
      ({ id }) => id === outcome.decision.selectedCandidateId,
    );
    if (
      chosen?.feasibility.kind !== "feasible" ||
      chosen.feasibility.vector.pathCycles.some(
        ({ cycles }) => cycles.kind !== "exact" && cycles.kind !== "range",
      )
    )
      throw new Error("The route guard requires a real known-cost closed incumbent");
    expect(outcome.decision.selectedCandidateId).not.toBe(input.directId);
    routeRequired = true;
    return {
      ...outcome,
      decision: {
        ...outcome.decision,
        mode: "balanced",
        baselineCandidateId: input.directId,
        routeProof: {
          inputModel: "per-input-value",
          paths: chosen.feasibility.vector.pathCycles.map(({ pathId }) => ({
            pathId,
            maxDelta: 0,
            leaves: [
              {
                kind: "matched",
                delta: 0,
                sourceSites: [{ path: "src/game.blend", startByte: 0, endByte: 1 }],
              },
            ],
          })),
        },
      },
    };
  });
  const prove = routes.proveRouteAdmission;
  let renewalRefused = false;
  vi.spyOn(routes, "proveRouteAdmission").mockImplementation((...args) => {
    if (state.completed > 0) {
      renewalRefused = true;
      return undefined;
    }
    return prove(...args);
  });
  const publish = vi.spyOn(evidence, "laterBuildDecision");
  await withFunctionOrderBuild(functionOrderSource(22, "route"), "balanced", async (built) => {
    expect(routeRequired).toBe(true);
    expect(state.completed).toBe(1);
    expect(renewalRefused).toBe(true);
    expect(publish).not.toHaveBeenCalled();
    expect(built.kind).toBe("success");
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const costs = JSON.parse(
      await readFile(join(built.generation.directory, ".costs.json"), "utf8"),
    );
    expect(costs.decisions[0].routeProof).toBeDefined();
    expect(costs.decisions[0].functionOrder).toBeUndefined();
  });
}, 120000);
