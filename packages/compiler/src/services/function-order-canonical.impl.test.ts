import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import {
  functionOrderSource,
  withFunctionOrderBuild,
} from "../../test-support/function-order-public-fixture.js";
import { tryC64FunctionOrder } from "../layout/c64-function-order.js";
import * as sharedStorage from "./shared-storage.js";
import { tryBorrowedFill } from "./borrowed-fill-selection.js";
import * as evidence from "./evidence.js";
import { orderProfile } from "../layout/function-order-test-support.js";

afterEach(() => vi.restoreAllMocks());

it.each(["canonical", "fill"] as const)(
  "keeps a valid %s build outside placement when the selected lowering has no source facts",
  async (kind) => {
    // Find a genuine geometric opportunity first: a no-op search cannot expose
    // the missing-facts failure or prove the publication entry guard.
    let text: string | undefined = kind === "canonical" ? functionOrderSource(5, kind) : undefined;
    for (let count = 0; text === undefined && count < 52; count++) {
      const source = functionOrderSource(count, kind);
      const { reference, checked } = effectFixture(source, "none", false);
      const candidate = kind === "fill" ? tryBorrowedFill(reference) : reference;
      if (candidate.kind !== "feasible") continue;
      expect(candidate.checked.lowered.program.storageSelection?.sourceFacts).toBeUndefined();
      if (tryC64FunctionOrder(candidate.shared.layout, checked.profile)) {
        text = source;
        break;
      }
    }
    if (!text) throw new Error("Missing actual improving no-facts placement");
    const placement = vi.spyOn(sharedStorage, "tryPlacedFunctionOrder");
    const vectors = vi.spyOn(evidence, "sizeCostVector");
    await withFunctionOrderBuild(
      text,
      kind === "canonical" ? "size" : "balanced",
      async (built) => {
        expect(built.kind, JSON.stringify(built.diagnostics)).toBe("success");
        if (built.kind !== "success") throw new Error("Expected valid fallback publication");
        const costs = JSON.parse(
          await readFile(join(built.generation.directory, ".costs.json"), "utf8"),
        );
        expect(costs.decisions[0].functionOrder).toBeUndefined();
        expect(costs.decisions[0].selectedCandidateId).toMatch(
          kind === "canonical" ? /:canonical(?::register-values)?$/u : /:none$/u,
        );
        expect(placement).not.toHaveBeenCalled();
        expect(
          vectors.mock.calls.some(
            ([layout]) =>
              layout.program.storageSelection?.sourceFacts === undefined &&
              tryC64FunctionOrder(layout, orderProfile()) !== undefined,
          ),
        ).toBe(true);
      },
    );
  },
  120000,
);
