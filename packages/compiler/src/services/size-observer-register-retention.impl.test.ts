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

  it.each([false, true])(
    "pairs a shifted repeated store only after a proved earlier cut (reversed %s)",
    (reversed) => {
      const { before, after, cpu } = views("adjacent-repeated-store");
      const block = before.items.find(({ source }) => source.opcode === "ldy")!.block;
      const original = reversed ? after : before;
      const other = reversed ? before : after;
      const first = original.items.find((item) => item.block === block)!;
      const nop = machineInstruction(cpu, "nop", "implied", null);
      const removed = first.key;
      const shifted = {
        ...original,
        items: [
          ...original.items.filter((item) => item.block !== block),
          { ...first, instruction: nop, source: nop },
          ...original.items
            .filter((item) => item.block === block)
            .map((item) => ({
              ...item,
              index: item.index + 1,
              key: key(original.actual, block, item.index + 1),
            })),
        ],
      };
      expect(foldedRegisterReloads(shifted, other, cpu).reference.size).toBe(0);
      const folds = foldedRegisterReloads(shifted, other, cpu, new Set([removed]));
      expect(folds.reference.size).toBe(1);
      const [fold] = folds.reference.values();
      if (fold === undefined) throw new Error("Expected the shifted pair");
      expect(fold.originalStore.index - fold.store.index).toBe(reversed ? -1 : 1);
      const [leftStore, rightStore] = reversed
        ? [fold.store, fold.originalStore]
        : [fold.originalStore, fold.store];
      const leftUse = shifted.items.find(
        (item) => item.block === block && item.index === leftStore.index + 2,
      )!;
      const rightUse = other.items.find(
        (item) => item.block === block && item.index === rightStore.index + 2,
      )!;
      const replacements = new Map([[leftUse.key, rightUse.key]]);
      expect(
        unchanged(
          shifted,
          other,
          new Set([removed]),
          replacements,
          false,
          undefined,
          undefined,
          undefined,
          undefined,
          folds,
        ),
      ).toBe(true);
      expect(
        unchanged(
          shifted,
          other,
          new Set([removed, leftStore.key]),
          replacements,
          false,
          undefined,
          undefined,
          undefined,
          undefined,
          folds,
        ),
      ).toBe(false);
    },
  );

  it("rejects an equal reload and transfer key when the two stores do not pair", () => {
    const { before, after, cpu } = views("exact");
    const reload = before.items.find(({ source }) => source.opcode === "ldy")!;
    const { block } = reload;
    const store = before.items.find(
      (item) => item.block === block && item.index === reload.index - 2,
    )!;
    const suffix = before.items.find(
      (item) => item.block === block && item.index === reload.index + 1,
    )!;
    const transfer = after.items.find(({ source }) => source.opcode === "tay")!;
    /** Insert a real instruction form at an independently indexed occurrence. */
    const immediate = (opcode: "lda" | "cmp", value: number): Item => {
      const instruction = machineInstruction(cpu, opcode, "immediate", {
        kind: "immediate",
        value,
      });
      return { ...store, source: instruction, instruction };
    };
    const zero = immediate("lda", 0);
    const one = immediate("lda", 1);
    const compare = immediate("cmp", 0);
    const differentStore = { ...store, source: { ...store.source, source: null } };
    const byOccurrence = (body: Body, window: readonly Item[]): Body => ({
      ...body,
      items: [
        ...body.items.filter((item) => item.block !== block),
        ...window.map((item, index) => ({ ...item, index, key: key(body.actual, block, index) })),
      ],
    });
    // Both reload/transfer endpoints are at index 4, but the surviving store
    // at index 2 in the reference corresponds to index 1, not 3, in selection.
    const original = byOccurrence(before, [
      zero,
      differentStore,
      store,
      one,
      reload,
      compare,
      differentStore,
      one,
      compare,
      suffix,
    ]);
    const candidate = byOccurrence(after, [
      zero,
      store,
      one,
      store,
      transfer,
      one,
      compare,
      suffix,
    ]);
    const removed = new Set([key(before.actual, block, 1), key(before.actual, block, 5)]);
    const folds = foldedRegisterReloads(original, candidate, cpu, removed);
    expect(folds.reference.size).toBe(1);
    expect(folds.selected.size).toBe(1);
    expect(
      unchanged(
        original,
        candidate,
        removed,
        new Map(),
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        folds,
      ),
    ).toBe(false);
  });

  it.each([
    "exact",
    "reversed-x",
    "different-a",
    "declared",
    "surviving-address",
    "numeric-alias",
    "double-credit",
  ] as const)("checks the private stage which disappears entirely: %s", (variant) => {
    const { before, after, cpu } = views("exact");
    const reload = before.items.find(({ source }) => source.opcode === "ldy")!;
    const { block } = reload;
    const store = before.items.find(
      (item) => item.block === block && item.index === reload.index - 2,
    )!;
    const transfer = after.items.find(({ source }) => source.opcode === "tay")!;
    const operand = store.source.operand;
    if (operand?.kind !== "storage") throw new Error("Expected the stage's symbolic operand");
    const physical = store.instruction.operand;
    if (physical?.kind !== "absolute") throw new Error("Expected the stage's physical address");
    const request = before.view.requests.get(operand.requestId);
    if (request === undefined) throw new Error("Expected a bound byte demand");
    const requests = new Map(before.view.requests);
    if (variant !== "declared")
      requests.set(request.id, { ...request, storageClass: "temporary", binding: null });
    const lda = (value: number) =>
      machineInstruction(cpu, "lda", "immediate", { kind: "immediate", value });
    const producer = lda(6);
    const selectedProducer = variant === "different-a" ? lda(7) : producer;
    const positions = (body: Body, items: readonly Item[]): Body => ({
      ...body,
      items: [
        ...body.items.filter((item) => item.block !== block),
        ...items.map((item, index) => ({ ...item, index, key: key(body.actual, block, index) })),
      ],
    });
    const nop = machineInstruction(cpu, "nop", "implied", null);
    const extra =
      variant === "numeric-alias" ? machineInstruction(cpu, "lda", "absolute", physical) : nop;
    const cut = { ...store, source: extra, instruction: extra };
    const stageLoad =
      variant === "reversed-x"
        ? {
            ...reload,
            source: { ...reload.source, opcode: "ldx" },
            instruction: { ...reload.instruction, opcode: "ldx" },
          }
        : reload;
    const call = before.items.find(({ source }) => source.opcode === "jsr")!;
    const globalStore = machineInstruction(cpu, "sta", "absolute", {
      kind: "absolute",
      value: 0x3500,
    });
    const leadingStore = { ...store, instruction: globalStore, source: globalStore };
    const reference = positions({ ...before, view: { ...before.view, requests } }, [
      cut,
      { ...store, source: producer, instruction: producer },
      store,
      stageLoad,
      ...(variant === "reversed-x" ? [leadingStore, call] : []),
    ]);
    const address = {
      ...transfer,
      source: { ...producer, operand: { ...operand, addressByte: "high" as const } },
      instruction: producer,
    };
    const tax = machineInstruction(cpu, "tax", "implied", null);
    const selected = positions(after, [
      ...(variant === "reversed-x" ? [cut] : []),
      { ...transfer, source: selectedProducer, instruction: selectedProducer },
      variant === "reversed-x" ? { ...transfer, source: tax, instruction: tax } : transfer,
      ...(variant === "reversed-x" ? [leadingStore, cut, cut, call] : []),
      ...(variant === "surviving-address" ? [address] : []),
    ]);
    const reversed = variant === "reversed-x";
    const removed = new Set(
      (reversed ? [4, 5] : [0]).map((index) => key(before.actual, block, index)),
    );
    if (variant === "double-credit") removed.add(key(before.actual, block, 1));
    const [left, right] = reversed ? [selected, reference] : [reference, selected];
    const proof = foldedRegisterReloads(left, right, cpu, removed);
    const matched = new Map<Item, Item>();
    expect(
      unchanged(
        left,
        right,
        removed,
        new Map(),
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        proof,
        matched,
      ),
    ).toBe(variant === "exact" || reversed);
    if (reversed) {
      // Removing the delivery leaves a call. The selected stream has an
      // extra stage reload, so plain rank 4 lands on the observable STA.
      const prefix = left.items.find((item) => item.block === block && item.index === 3)!;
      const callAfterDelivery = left.items.find(
        (item) => item.block === block && item.index === 6,
      )!;
      expect(matched.get(prefix)?.index).toBe(4);
      expect(matched.get(callAfterDelivery)?.index).toBe(5);
    }
  });
});
