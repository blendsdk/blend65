import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { unchanged } from "./size-observer-complement-field-correspondence.js";
import { body, key, side } from "./size-observer-complement-field-layout.js";
import type { Body, Item } from "./size-observer-complement-field-layout.js";
import { foldedRegisterReloads } from "./size-observer-register-retention.js";
import { deriveRuntimeStoreGuards } from "./size-observer-runtime-store-guards.js";

const source = `module Game;
let seed: byte = 6;
let stop: byte = 0;
let answer: byte = 0;
let data: byte[256];
function touch(): void { stop += 1; }
function main(): void {
  let index: byte = seed >> 2;
  touch();
  answer = data[index];
}
`;

/**
 * Start from actual checked and bound instructions. Change only one independent
 * comparison view to exercise exact matcher boundaries, without claiming a new
 * compiler or storage certificate for these hypothetical instruction sequences.
 */
function views(
  variant:
    | "exact"
    | "late-transfer"
    | "wrong-byte"
    | "callee-clobber"
    | "live-flags"
    | "indexed-store"
    | "indexed-reload"
    | "callee-alias"
    | "common-clobber"
    | "adjacent-repeated-store",
) {
  const input = effectFixture(
    variant === "common-clobber"
      ? source.replace("answer = data[index]", "data[index] = 42")
      : source,
    "size",
    false,
  );
  const { reference, checked } = input;
  const { program } = reference.checked.lowered;
  const before = body(side(reference.shared, program.functions), checked.program.semantic.main);
  if (before === null) throw new Error("Expected the independently bound main routine");
  const call = before.items.find((item) => item.source.opcode === "jsr");
  if (call === undefined) throw new Error("Expected the preserving call in main");
  const items = before.items.filter((item) => item.block === call.block);
  const store = items[call.index - 1]!;
  const reload = items[call.index + 1]!;
  const successor = items[call.index + 2]!;
  expect([store.source.opcode, reload.source.opcode, successor.source.opcode]).toEqual([
    "sta",
    "ldy",
    "lda",
  ]);
  if (
    store.source.operand?.kind !== "storage" ||
    store.instruction.operand?.kind !== "absolute" ||
    call.source.operand?.kind !== "label"
  )
    throw new Error("Expected direct store and call operands");
  const destination = call.source.operand.label;
  const cpu = checked.profile.cpu;
  const adjacent = variant === "adjacent-repeated-store";
  const sourceStore: Item = adjacent
    ? { ...store, source: { ...store.source, source: null } }
    : store;
  const tay = machineInstruction(cpu, "tay", "implied", null, [], sourceStore.source.source);
  const lda = machineInstruction(cpu, "lda", "immediate", { kind: "immediate", value: 7 }, []);
  const php = machineInstruction(cpu, "php", "implied", null, []);
  const clobber = machineInstruction(cpu, "ldy", "immediate", { kind: "immediate", value: 7 }, []);
  const alias = machineInstruction(cpu, "sta", "absolute", store.instruction.operand, []);
  const iny = machineInstruction(cpu, "iny", "implied", null, []);
  const transfer: Item = { ...store, source: tay, instruction: tay };
  const intervening: Item = { ...store, source: lda, instruction: lda };
  const flagObserver: Item = { ...successor, source: php, instruction: php };
  const indexedStore: Item = {
    ...store,
    source: { ...store.source, mode: "absolute-y" },
    instruction: { ...store.instruction, mode: "absolute-y" },
  };
  const retainedStore = variant === "indexed-store" ? indexedStore : sourceStore;
  const suffix = [
    successor,
    ...(variant === "common-clobber" ? [reload, { ...reload, source: iny, instruction: iny }] : []),
    ...items.slice(successor.index + 1),
  ];
  const positions = (list: readonly Item[]) =>
    list.map((item, index) => ({ ...item, index, key: key(before.actual, call.block, index) }));
  const otherBlocks = before.items.filter((item) => item.block !== call.block);
  const prefix = [...items.slice(0, store.index), ...(adjacent ? [retainedStore] : [])];
  const afterItems = positions([
    ...prefix,
    retainedStore,
    ...(variant === "late-transfer" ? [intervening] : []),
    transfer,
    ...(adjacent ? [] : [call]),
    ...(variant === "live-flags" ? [flagObserver] : []),
    ...(adjacent ? [intervening, ...suffix.slice(1)] : suffix),
  ]);
  const { shared } = before.view;
  const physical = shared.layout.program;
  const after: Body = {
    ...before,
    items: [...otherBlocks, ...afterItems],
    view: {
      ...before.view,
      shared:
        variant !== "callee-alias"
          ? shared
          : {
              ...shared,
              layout: {
                ...shared.layout,
                program: {
                  ...physical,
                  functions: physical.functions.map((fn) =>
                    fn.id !== destination
                      ? fn
                      : {
                          ...fn,
                          blocks: fn.blocks.map((block, index) =>
                            index === 0
                              ? { ...block, instructions: [alias, ...block.instructions] }
                              : block,
                          ),
                        },
                  ),
                },
              },
            },
      functions: before.view.functions.map((fn) =>
        variant !== "callee-clobber" || fn.id !== destination
          ? fn
          : {
              ...fn,
              blocks: fn.blocks.map((block, index) =>
                index === 0 ? { ...block, instructions: [clobber, ...block.instructions] } : block,
              ),
            },
      ),
    },
  };
  const operand = store.source.operand;
  const plainItems = positions(
    [...prefix, store, ...(adjacent ? [] : [call]), reload, ...suffix].map((item) => {
      if (item === store) return retainedStore;
      if (variant === "wrong-byte" && item === reload)
        return { ...item, source: { ...item.source, operand: { ...operand, offset: 1 } } };
      if (variant === "live-flags" && item === successor) return flagObserver;
      if (variant === "indexed-reload" && item === reload)
        return {
          ...item,
          source: { ...item.source, mode: "absolute-x" },
          instruction: { ...item.instruction, mode: "absolute-x" },
        };
      return item;
    }),
  );
  return {
    input,
    cpu,
    before: { ...before, items: [...otherBlocks, ...plainItems] },
    after,
    reload: reload.key,
    transfer: afterItems.find((item) => item.source === tay)!.key,
  };
}

describe("retained-register observer correspondence", () => {
  it("matches only the reload and transfer in either comparison direction", () => {
    const { before, after, reload, transfer, cpu } = views("exact");
    for (const [left, right, leftKey, rightKey] of [
      [before, after, reload, transfer],
      [after, before, transfer, reload],
    ] as const) {
      const fold = foldedRegisterReloads(left, right, cpu);
      expect([...fold.reference.keys()]).toEqual([leftKey]);
      expect([...fold.selected.keys()]).toEqual([rightKey]);
    }
  });

  it("pairs the adjacent reload with the second identical store even if the successor differs", () => {
    const { before, after, reload, transfer, cpu } = views("adjacent-repeated-store");
    for (const [left, right, leftKey, rightKey] of [
      [before, after, reload, transfer],
      [after, before, transfer, reload],
    ] as const) {
      const fold = foldedRegisterReloads(left, right, cpu);
      expect([...fold.reference.keys()]).toEqual([leftKey]);
      expect([...fold.selected.keys()]).toEqual([rightKey]);
      const proof = fold.reference.get(leftKey);
      if (proof === undefined) throw new Error("Expected the adjacent fold");
      expect(proof.store.index).toBe(proof.transfer.index - 1);
      expect(proof.originalStore.index).toBe(proof.store.index);
      const leftStore = leftKey === proof.transfer.key ? proof.store : proof.originalStore;
      const rightStore = leftKey === proof.transfer.key ? proof.originalStore : proof.store;
      const leftNext = left.items.find(
        (item) => item.block === leftStore.block && item.index === leftStore.index + 2,
      )!;
      const rightNext = right.items.find(
        (item) => item.block === rightStore.block && item.index === rightStore.index + 2,
      )!;
      const replacements = new Map([[leftNext.key, rightNext.key]]);
      expect(
        unchanged(
          left,
          right,
          new Set(),
          replacements,
          false,
          undefined,
          undefined,
          undefined,
          undefined,
          fold,
        ),
      ).toBe(true);
      // A second proof cannot delete the store whose value the transfer uses.
      expect(
        unchanged(
          left,
          right,
          new Set([leftStore.key]),
          replacements,
          false,
          undefined,
          undefined,
          undefined,
          undefined,
          fold,
        ),
      ).toBe(false);
    }
  });

  it.each([
    "late-transfer",
    "wrong-byte",
    "callee-clobber",
    "live-flags",
    "indexed-store",
    "indexed-reload",
    "callee-alias",
  ] as const)("refuses a fold with %s", (variant) => {
    const { before, after, cpu } = views(variant);
    for (const [left, right] of [
      [before, after],
      [after, before],
    ] as const) {
      const fold = foldedRegisterReloads(left, right, cpu);
      expect(fold.reference.size).toBe(0);
      expect(fold.selected.size).toBe(0);
    }
  });

  it("rejects a common index clobber even when an earlier fold matches", () => {
    const { input, before, after, cpu } = views("common-clobber");
    const fn = input.checked.program.semantic.functions.find(
      ({ id }) => id === input.checked.program.semantic.main,
    )!;
    const folds = foldedRegisterReloads(before, after, cpu);
    expect(folds.reference.size).toBe(1);
    expect(deriveRuntimeStoreGuards(input, fn, before, after, folds)).toBe(
      "Runtime store guard has no index load",
    );
  });
});
