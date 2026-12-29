import { afterEach, expect, it, vi } from "vitest";
import * as serializer from "../artifacts/acme-serializer.js";
import * as costs from "../machine/optimization-cost.js";
import * as acme from "../tools/acme.js";
import {
  buildBoingBall,
  canonicalSelection,
  wholeProgramDecision,
} from "./boing-ball-output-test-support.js";

afterEach(() => vi.restoreAllMocks());

it("keeps the chosen build when a shorter shape of it cannot be written", async () => {
  // The rule may prefer another construction. This one has code to share and a far branch.
  vi.spyOn(costs, "selectOptimizationCandidate").mockImplementation(
    canonicalSelection(costs.selectOptimizationCandidate),
  );
  const serialize = serializer.serializeAcme;
  const assemble = vi.spyOn(acme, "runAcme");
  const kept = new Set<string>();
  let refused = 0;
  vi.spyOn(serializer, "serializeAcme").mockImplementation((input) => {
    const result = serialize(input);
    const { blocks } = input.layout.program.functions[0]!;
    if (blocks.every(({ terminator }) => terminator.kind !== "long-branch")) {
      // Only the last check says no, after every proof of the moved code.
      expect(result.kind).toBe("complete");
      refused += 1;
      return { kind: "error", reason: "invalid-layout", diagnostic: "Refused by this test" };
    }
    if (result.kind === "complete") kept.add(result.source);
    return result;
  });
  const built = await buildBoingBall("size");
  expect(refused).toBeGreaterThan(0);
  // What gets assembled is the program from before the refused shape, once and unchanged.
  expect(assemble).toHaveBeenCalledTimes(1);
  expect(kept.has(assemble.mock.calls[0]![0].serialization.source)).toBe(true);
  const { selectedCandidateId } = wholeProgramDecision(built.costs, "size");
  expect(String(selectedCandidateId)).toMatch(/:canonical$/u);
}, 120_000);
