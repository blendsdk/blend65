import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  functionOrderSource,
  withFunctionOrderBuild,
} from "../../test-support/function-order-public-fixture.js";
import * as serialization from "../artifacts/acme-serializer.js";
import { tryC64FunctionOrder } from "../layout/c64-function-order.js";
import { orderProfile } from "../layout/function-order-test-support.js";
import * as evidence from "./evidence.js";
import * as sharedStorage from "./shared-storage.js";

afterEach(() => vi.restoreAllMocks());

it("keeps the selected object-only direct order even when placement could improve it", async () => {
  const vectors = vi.spyOn(evidence, "sizeCostVector");
  const encode = vi.spyOn(serialization, "serializeAcme");
  const placement = vi.spyOn(sharedStorage, "tryPlacedFunctionOrder");
  await withFunctionOrderBuild(functionOrderSource(26, "object"), "balanced", async (built) => {
    expect(built.kind, JSON.stringify(built.diagnostics)).toBe("success");
    if (built.kind !== "success") throw new Error("Expected valid direct object-only publication");
    const costs = JSON.parse(
      await readFile(join(built.generation.directory, ".costs.json"), "utf8"),
    );
    expect(costs.decisions[0].selectedCandidateId).toMatch(/:none$/u);
    expect(costs.decisions[0].functionOrder).toBeUndefined();
    const direct = vectors.mock.calls.find(
      ([layout]) => layout.program.storageSelection?.sourceFacts.objectOnly === true,
    )?.[0];
    if (direct === undefined) throw new Error("Missing actual object-only direct candidate");
    expect(tryC64FunctionOrder(direct, orderProfile())).toBeDefined();
    const published = encode.mock.calls.at(-1)?.[0].layout;
    expect(published?.program.storageSelection?.sourceFacts.objectOnly).toBe(true);
    expect(published?.program.functions.map(({ id }) => id)).toEqual(
      direct.program.functions.map(({ id }) => id),
    );
    expect(placement).not.toHaveBeenCalled();
  });
}, 120000);
