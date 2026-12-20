import { describe, expect, it } from "vitest";
import { deriveOptimizationFacts } from "./optimization-facts.js";
import { applyOptimizationRules } from "./optimization-rules.js";
import { machineInstruction } from "./lower-control.js";
import { selectedProfile, sourceSpan } from "./lowering-test-support.js";
import type { MachineFunction, MachineProgram } from "./machine-types.js";
import { SOURCE, checkedSource, lower, reloadPairs } from "./optimization-cleanup-test-support.js";

/** Copy one function with a different execution context for a discriminating negative. */
function withContext(
  fn: MachineFunction,
  context: NonNullable<MachineFunction["executionContext"]>,
): MachineFunction {
  return Object.freeze({ ...fn, executionContext: context });
}

describe("foundation cleanup", () => {
  it("should remove a proved store/reload pair and keep storage demand unchanged", () => {
    const checked = checkedSource(SOURCE);
    const facts = deriveOptimizationFacts({ checked, mode: "size" });
    const before = lower(checked);
    const result = applyOptimizationRules(facts, before);

    if (result.kind !== "complete") throw new Error(result.reason);
    expect(reloadPairs(before).length).toBeGreaterThan(0);
    expect(reloadPairs(result.program)).toEqual([]);
    expect(result.program.requiredStorage.map(({ id }) => id)).toEqual(
      before.requiredStorage.map(({ id }) => id),
    );
    // Forwarding leaves each pair's store unread, so the byte-level dead-store
    // rule removes it too; the temporary keeps its home either way.
    expect(result.applied.map(({ ruleId }) => ruleId)).toEqual([
      "cleanup.copy-forward",
      "cleanup.dead-byte-store",
    ]);
    expect(result.applied[0]!.changed.length).toBe(reloadPairs(before).length);
    expect(result.applied[0]!.obligations).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "source-equivalence" })]),
    );
  });

  it("should keep the canonical pair when no candidate facts are supplied", () => {
    const checked = checkedSource(SOURCE);
    const canonical = lower(checked);

    expect(reloadPairs(canonical).length).toBeGreaterThan(0);
    expect(reloadPairs(lower(checked)).length).toBe(reloadPairs(canonical).length);
  });

  it("should keep candidate lowering identical when the rules produce no change", () => {
    const checked = checkedSource(SOURCE);
    const facts = deriveOptimizationFacts({ checked, mode: "size" });
    const optimized = lower(checked, facts);

    expect(reloadPairs(optimized)).toEqual([]);
  });

  it("should leave an interrupt-context pair unchanged", () => {
    const checked = checkedSource(SOURCE);
    const facts = deriveOptimizationFacts({ checked, mode: "size" });
    const before = lower(checked);
    expect(reloadPairs(before).length).toBeGreaterThan(0);
    const guarded = Object.freeze({
      ...before,
      functions: Object.freeze([
        withContext(before.functions[0]!, { domain: "irq", irq: 1, nmi: 0 }),
      ]),
    });

    const result = applyOptimizationRules(facts, guarded);
    if (result.kind !== "complete") throw new Error(result.reason);
    expect(reloadPairs(result.program).length).toBe(reloadPairs(guarded).length);
  });

  it("should leave a declared or persistent home unchanged", () => {
    const checked = checkedSource(SOURCE);
    const facts = deriveOptimizationFacts({ checked, mode: "size" });
    const before = lower(checked);
    const pair = reloadPairs(before)[0];
    if (pair === undefined) throw new Error("Expected one store/reload pair");
    const block = before.functions[0]!.blocks.find(({ label }) => label === pair[0])!;
    const requestId = block.instructions[pair[1]]!.operand;
    if (requestId?.kind !== "storage") throw new Error("Expected a storage store");
    const guarded = Object.freeze({
      ...before,
      requiredStorage: Object.freeze(
        before.requiredStorage.map((request) =>
          request.id === requestId.requestId
            ? Object.freeze({ ...request, binding: checked.program.semantic.main })
            : request,
        ),
      ),
    });

    const result = applyOptimizationRules(facts, guarded);
    if (result.kind !== "complete") throw new Error(result.reason);
    expect(result.applied).toEqual([]);
    expect(reloadPairs(result.program).length).toBe(1);
  });

  it("should leave a volatile or non-storage operand unchanged", () => {
    const checked = checkedSource(SOURCE);
    const facts = deriveOptimizationFacts({ checked, mode: "size" });
    const before = lower(checked);
    const pair = reloadPairs(before)[0];
    if (pair === undefined) throw new Error("Expected one store/reload pair");
    const main = before.functions[0]!;
    const block = main.blocks.find(({ label }) => label === pair[0])!;
    const volatile = Object.freeze({
      ...before,
      functions: Object.freeze([
        Object.freeze({
          ...main,
          blocks: Object.freeze(
            main.blocks.map((candidate) =>
              candidate.label !== block.label
                ? candidate
                : Object.freeze({
                    ...candidate,
                    instructions: Object.freeze(
                      candidate.instructions.map((instruction, index) =>
                        index === pair[1]
                          ? Object.freeze({
                              ...instruction,
                              operand: Object.freeze({ kind: "absolute" as const, value: 0xd020 }),
                            })
                          : instruction,
                      ),
                    ),
                  }),
            ),
          ),
        }),
      ]),
    });

    const result = applyOptimizationRules(facts, volatile);
    if (result.kind !== "complete") throw new Error(result.reason);
    expect(result.applied).toEqual([]);
    expect(result.program.functions[0]!.blocks).toEqual(volatile.functions[0]!.blocks);
  });

  it("should remove a fully overwritten flag write and not one that is still read", () => {
    const checked = checkedSource(SOURCE);
    const facts = deriveOptimizationFacts({ checked, mode: "size" });
    const before = lower(checked);
    const main = before.functions[0]!;
    const cpu = selectedProfile().cpu;
    const span = sourceSpan(10);
    const clc = machineInstruction(cpu, "clc", "implied", null, [], span);
    const sec = machineInstruction(cpu, "sec", "implied", null, [], span);
    const adc = machineInstruction(
      cpu,
      "adc",
      "immediate",
      { kind: "immediate", value: 1 },
      [],
      span,
    );

    const withPair = (first: typeof clc, next: typeof sec | typeof adc): MachineProgram =>
      Object.freeze({
        ...before,
        functions: Object.freeze([
          Object.freeze({
            ...main,
            blocks: Object.freeze([
              Object.freeze({
                ...main.blocks[0]!,
                instructions: Object.freeze([first, next]),
              }),
              ...main.blocks.slice(1),
            ]),
          }),
        ]),
      });

    const dead = applyOptimizationRules(facts, withPair(clc, sec));
    if (dead.kind !== "complete") throw new Error(dead.reason);
    expect(dead.program.functions[0]!.blocks[0]!.instructions).toEqual([sec]);
    expect(dead.applied.map(({ ruleId }) => ruleId)).toContain("cleanup.dead-instruction");

    const live = applyOptimizationRules(facts, withPair(clc, adc));
    if (live.kind !== "complete") throw new Error(live.reason);
    expect(live.program.functions[0]!.blocks[0]!.instructions).toEqual([clc, adc]);
  });

  it("should remove only an unreferenced empty fallthrough block", () => {
    const checked = checkedSource(SOURCE);
    const facts = deriveOptimizationFacts({ checked, mode: "size" });
    const before = lower(checked);
    const main = before.functions[0]!;
    const fallthrough = { kind: "fallthrough" as const, target: main.blocks[0]!.label };
    const empty = (label: string) =>
      Object.freeze({ label, instructions: Object.freeze([]), terminator: fallthrough });

    const removable = applyOptimizationRules(
      facts,
      Object.freeze({
        ...before,
        functions: Object.freeze([
          Object.freeze({ ...main, blocks: Object.freeze([...main.blocks, empty("dead")]) }),
        ]),
      }),
    );
    if (removable.kind !== "complete") throw new Error(removable.reason);
    expect(removable.program.functions[0]!.blocks.some(({ label }) => label === "dead")).toBe(
      false,
    );

    const referenced = applyOptimizationRules(
      facts,
      Object.freeze({
        ...before,
        functions: Object.freeze([
          Object.freeze({
            ...main,
            blocks: Object.freeze([
              Object.freeze({
                ...main.blocks[0]!,
                terminator: Object.freeze({
                  kind: "fallthrough" as const,
                  target: "dead",
                }),
              }),
              ...main.blocks.slice(1),
              empty("dead"),
            ]),
          }),
        ]),
      }),
    );
    if (referenced.kind !== "complete") throw new Error(referenced.reason);
    expect(referenced.program.functions[0]!.blocks.some(({ label }) => label === "dead")).toBe(
      true,
    );
  });

  // Conditional representation proofs no longer suppress cleanup: the composed
  // observers consume the same removals on both layouts. The proofs themselves
  // must survive untouched so no rule can silently unpin a representation.
  it("should keep conditional representation proof fields through cleanup", () => {
    const checked = checkedSource(SOURCE);
    const facts = deriveOptimizationFacts({ checked, mode: "size" });
    const before = lower(checked);
    const main = before.functions[0]!;
    const proofs = Object.freeze([]);
    const guarded = Object.freeze({
      ...before,
      functions: Object.freeze([Object.freeze({ ...main, fixedLoopProofs: proofs })]),
    });

    const result = applyOptimizationRules(facts, guarded);
    if (result.kind !== "complete") throw new Error(result.reason);
    expect(result.applied.map(({ ruleId }) => ruleId)).toEqual([
      "cleanup.copy-forward",
      "cleanup.dead-byte-store",
    ]);
    expect(reloadPairs(result.program)).toEqual([]);
    expect(result.program.functions[0]!.fixedLoopProofs).toBe(proofs);
  });
});
