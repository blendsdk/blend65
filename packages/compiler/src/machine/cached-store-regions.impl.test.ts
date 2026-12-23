import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "./machine-types.js";
import { applyFoundationCleanup } from "./optimization-cleanup.js";
import { deriveOptimizationFacts } from "./optimization-facts.js";
import {
  bindStoreRegion,
  labelCachedStoreRegions,
  refreshCachedStoreRegions,
  requiresStoreRegion,
  storeRegion,
} from "./result-store-proofs.js";
import { refreshStoreFormations } from "./store-formation-cleanup.js";

/**
 * A read-modify-write through an index masked to the buffer's length. The
 * store reuses the pointer its read formed, so its envelope rests on a region
 * captured over the whole lowered body.
 */
const MASKED = `module Game;
place(at: $4000) let buffer: byte[4096];
function plot(mask: byte): void {
  let index: word = (word(peek($C100)) | (word(peek($C101)) << 8)) & 4095;
  buffer[index] |= mask;
}
function main(): void {
  asm_sei();
  plot(1);
  while (true) { plot(2); }
}
`;

const input = effectFixture(MASKED, "none", false);
const draft = input.candidate.lowered.program;
const facts = deriveOptimizationFacts({ checked: input.checked, mode: "speed" });
/** The closed-bundle lowering an optimized build selects; its cleanup removes the stage store. */
const closed = effectFixture(MASKED, "size", false, "original");
const closedFacts = deriveOptimizationFacts({ checked: closed.checked, mode: "speed" });

/** The one store whose proved range depends on a captured region. */
function cachedStore(fn: MachineFunction): MachineInstruction | undefined {
  return fn.blocks
    .flatMap((block) => block.instructions)
    .find((i) => i.storeLabel?.range !== undefined && requiresStoreRegion(i.storeLabel.range));
}

/** The lowered function that owns the cached store. */
function owner(functions: readonly MachineFunction[]): MachineFunction {
  const found = functions.filter((fn) => cachedStore(fn) !== undefined);
  expect(found, "exactly one function owns the cached store").toHaveLength(1);
  return found[0]!;
}

/** Bind like the storage binder: a step naming a home the body no longer uses cannot bind. */
function survivingHomes(fn: MachineFunction) {
  const used = new Set(
    fn.blocks.flatMap((block) =>
      block.instructions.flatMap((i) =>
        i.operand !== null && "requestId" in i.operand ? [i.operand.requestId] : [],
      ),
    ),
  );
  return (step: MachineInstruction) =>
    step.operand !== null && "requestId" in step.operand && !used.has(step.operand.requestId)
      ? null
      : step;
}

/** Rebind a store's region over the surviving homes and return what a consumer would read. */
function boundRegion(store: MachineInstruction, body: MachineFunction) {
  const formation = store.storeLabel?.formation;
  if (formation === undefined) return undefined;
  const bound = Object.freeze([...formation]);
  bindStoreRegion(formation, bound, survivingHomes(body), new Map());
  return storeRegion(bound, []);
}

/** Encoded steps per block, ignoring evidence metadata. */
function encoded(blocks: readonly MachineBlock[]) {
  return blocks.map((block) => ({
    label: block.label,
    steps: block.instructions.map((i) => `${i.opcode} ${i.mode} ${JSON.stringify(i.operand)}`),
  }));
}

/** Whether a consumer's region is exactly this body, as final placement requires. */
function describes(region: ReturnType<typeof boundRegion>, fn: MachineFunction): boolean {
  return (
    region !== undefined &&
    JSON.stringify(encoded(region.blocks)) === JSON.stringify(encoded(fn.blocks))
  );
}

/**
 * The program as adjacent forwarding alone used to leave it: each reload that
 * directly follows its own store is gone, so the store is unread and only a
 * dead-store rule can remove it. Copy forwarding now removes both at once, so
 * this is the input on which the dead-store rules still do their own work.
 */
function preForwarded(program: MachineProgram): MachineProgram {
  const body = owner(program.functions);
  const same = (store: MachineInstruction, reload: MachineInstruction | undefined) =>
    store.opcode === "sta" &&
    reload?.opcode === "lda" &&
    store.operand?.kind === "storage" &&
    reload.operand?.kind === "storage" &&
    store.operand.requestId === reload.operand.requestId &&
    (store.operand.offset ?? 0) === (reload.operand.offset ?? 0);
  const blocks = body.blocks.map((block) => ({
    ...block,
    instructions: block.instructions.filter(
      (instruction, index) => index === 0 || !same(block.instructions[index - 1]!, instruction),
    ),
  }));
  expect(encoded(blocks)).not.toEqual(encoded(body.blocks));
  // Refresh the capture as cleanup does, so the input is a consistent body.
  const changed = refreshCachedStoreRegions(body, { ...body, blocks });
  return {
    ...program,
    functions: program.functions.map((fn) => (fn === body ? changed : fn)),
  };
}

describe("cached-address store regions across proved cleanup", () => {
  it.each([
    [
      "copy forwarding",
      draft,
      { ...facts, unreadBytes: new Set<string>() },
      ["cleanup.copy-forward"],
    ],
    // Copy forwarding removes each parked store with its reload, so the
    // dead-store rules find nothing left on these two inputs.
    [
      "copy forwarding with dead byte-store removal enabled",
      draft,
      facts,
      ["cleanup.copy-forward"],
    ],
    [
      "copy forwarding with dead stage-store removal enabled",
      closed.candidate.lowered.program,
      closedFacts,
      ["cleanup.copy-forward"],
    ],
    ["dead byte-store removal", preForwarded(draft), facts, ["cleanup.dead-byte-store"]],
    [
      "dead stage-store removal",
      preForwarded(closed.candidate.lowered.program),
      // Byte-level removal runs first; without it the stage rule does the work.
      { ...closedFacts, unreadBytes: new Set<string>() },
      ["cleanup.dead-stage-store"],
    ],
  ] as const)("should keep the store's region after %s", (_name, lowered, ruleFacts, rules) => {
    const before = owner(lowered.functions);
    const original = cachedStore(before)!;
    const cleaned = applyFoundationCleanup(ruleFacts, lowered);
    expect(cleaned.applied.map((rule) => rule.ruleId)).toEqual(rules);
    const after = owner(cleaned.functions);
    const store = cachedStore(after)!;
    expect(encoded(after.blocks)).not.toEqual(encoded(before.blocks));
    // The lowering's capture names steps cleanup removed, so it no longer describes the body.
    expect(describes(boundRegion(original, after), after)).toBe(false);
    expect(store.storeLabel!.range).toBe(original.storeLabel!.range);
    expect(describes(boundRegion(store, after), after)).toBe(true);
  });

  it("should leave an unchanged body and its capture untouched", () => {
    const fn = owner(draft.functions);
    expect(refreshCachedStoreRegions(fn, fn)).toBe(fn);
  });

  /** Remove the first step of the store's block before the store itself. */
  function withoutFirstStep(fn: MachineFunction): MachineFunction {
    const store = cachedStore(fn)!;
    return {
      ...fn,
      blocks: fn.blocks.map((block) =>
        block.instructions.includes(store)
          ? { ...block, instructions: block.instructions.slice(1) }
          : block,
      ),
    };
  }

  it.each(["copied label", "moved block", "stale original", "other function"] as const)(
    "should not re-capture a region for a %s",
    (change) => {
      let before = owner(draft.functions);
      if (change === "stale original")
        before = {
          ...before,
          blocks: before.blocks.map((block, index) =>
            index === 0
              ? { ...block, instructions: [block.instructions[0]!, ...block.instructions] }
              : block,
          ),
        };
      let after = withoutFirstStep(owner(draft.functions));
      if (change === "copied label" || change === "moved block")
        after = {
          ...after,
          blocks: after.blocks.map((block) => ({
            ...block,
            label: change === "moved block" ? `${block.label}.moved` : block.label,
            instructions: block.instructions.map((i) =>
              change === "copied label" && i.storeLabel
                ? { ...i, storeLabel: { ...i.storeLabel } }
                : i,
            ),
          })),
        };
      if (change === "other function") after = { ...after, id: `${after.id}.other` };
      const result = refreshCachedStoreRegions(before, after);
      expect(result).toBe(after);
      expect(describes(boundRegion(cachedStore(result)!, result), result)).toBe(false);
    },
  );

  it("should re-capture only the authenticated block when one label object sits in two blocks", () => {
    const before = owner(draft.functions);
    const store = cachedStore(before)!;
    const cleaned = withoutFirstStep(before);
    const home = cleaned.blocks.find((block) =>
      block.instructions.some((i) => i.storeLabel === store.storeLabel),
    )!;
    const copy: MachineBlock = {
      label: `${home.label}.copy`,
      instructions: [store],
      terminator: { kind: "return", opcode: "rts" },
    };
    const after = { ...cleaned, blocks: [...cleaned.blocks, copy] };
    const result = refreshCachedStoreRegions(before, after);
    const inBlock = (label: string) =>
      result.blocks
        .find((block) => block.label === label)!
        .instructions.find((i) => i.storeLabel?.range === store.storeLabel!.range)!;
    expect(describes(boundRegion(inBlock(home.label), result), result)).toBe(true);
    // The unauthenticated occurrence keeps the very label object and its stale capture.
    const other = inBlock(copy.label);
    expect(other.storeLabel).toBe(store.storeLabel);
    expect(describes(boundRegion(other, result), result)).toBe(false);
  });

  it("should keep a region-owned formation for a store that starts its block", () => {
    // Split the store into its own block, then let the real producer capture it.
    const lowered = owner(draft.functions);
    const store = cachedStore(lowered)!;
    const { formation: _formation, ...label } = store.storeLabel!;
    const blocks = lowered.blocks.flatMap((block): MachineBlock[] => {
      const at = block.instructions.indexOf(store);
      if (at < 0) return [block];
      const label = `${block.label}.store`;
      return [
        {
          label: block.label,
          instructions: block.instructions.slice(0, at),
          terminator: { kind: "fallthrough", target: label },
        },
        { ...block, label, instructions: block.instructions.slice(at) },
      ];
    });
    const before = labelCachedStoreRegions({
      ...lowered,
      blocks: blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((i) =>
          i === store ? { ...i, storeLabel: label } : i,
        ),
      })),
    });
    const split = cachedStore(before)!;
    expect(before.blocks.find((block) => block.instructions[0] === split)).toBeDefined();
    const after = {
      ...before,
      blocks: before.blocks.map((block, index) =>
        index === 0 ? { ...block, instructions: block.instructions.slice(1) } : block,
      ),
    };
    const [result] = refreshStoreFormations([before], [after]);
    const refreshed = cachedStore(result!)!;
    expect(refreshed.storeLabel!.range).toBe(split.storeLabel!.range);
    expect(describes(boundRegion(refreshed, result!), after)).toBe(true);
  });
});
