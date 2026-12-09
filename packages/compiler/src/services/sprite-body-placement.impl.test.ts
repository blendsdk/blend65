import { describe, expect, it } from "vitest";
import { layoutC64Program } from "../layout/c64-layout.js";
import type { C64LayoutInput } from "../layout/c64-layout.js";
import { createC64Startup, createC64StartupStateData } from "../layout/startup.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineDataObject, MachineFunction } from "../machine/machine-types.js";
import type { StorageClosureCertificate } from "../storage/storage-types.js";
import { selectTargetProfile } from "../target/profile.js";
import { bodiesKeepShape, bodySpriteReservation } from "./shared-storage.js";

const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
if (selected.kind !== "complete") throw new Error("Expected selected profile");
const { profile } = selected;

const certificate: StorageClosureCertificate = Object.freeze({
  inventoryHash: "inventory",
  graphHash: "graph",
  profileId: "c64-pal-prg-kernal-6581",
  homes: Object.freeze([]),
  interference: Object.freeze([]),
  helperCalls: Object.freeze([]),
  staticBytes: Object.freeze({ ram: 0, zeroPage: 0 }),
  peakBytes: Object.freeze({ ram: 0, zeroPage: 0 }),
  hardwareStackPeak: 6,
  closed: true,
});

/** One automatic 256-byte sprite sheet the video chip fetches in four 64-byte frames. */
const sheet: MachineDataObject = Object.freeze({
  id: "sheet",
  kind: "immutable",
  alignment: 64,
  bytes: Object.freeze(new Array<number>(256).fill(0)),
  vicFetch: Object.freeze({
    field: "vic-sprite-block",
    span: { sourceId: "game.blend", start: 0, end: 1 },
    ranges: Object.freeze([0, 64, 128, 192].map((offset) => ({ offset, bytes: 64 }))),
  }),
});

/** A body of `bytes` bytes: one-byte instructions and a closing return. */
function body(id: string, bytes: number, extra: Partial<MachineFunction> = {}): MachineFunction {
  return Object.freeze({
    id,
    blocks: Object.freeze([
      Object.freeze({
        label: `${id}.entry`,
        instructions: Object.freeze(
          Array.from({ length: bytes - 1 }, () =>
            machineInstruction(profile.cpu, "nop", "implied", null),
          ),
        ),
        terminator: Object.freeze({ kind: "return" as const }),
      }),
    ]),
    ...extra,
  });
}

/** Lay out the bodies in the given order, `main` first, with an optional sheet reservation. */
function layout(
  functions: readonly MachineFunction[],
  spriteReservation?: C64LayoutInput["spriteReservation"],
) {
  const configuration = { initializerLabels: [], mainLabel: "main" };
  const startup = createC64Startup({ ...configuration, profile });
  if (startup.kind !== "complete") throw new Error("Expected startup");
  const state = createC64StartupStateData(configuration, profile.machine.ownership);
  const result = layoutC64Program({
    program: Object.freeze({
      functions: Object.freeze(functions),
      data: Object.freeze([sheet, state]),
      startup: startup.startup,
      requiredStorage: Object.freeze([]),
      c64Startup: configuration,
    }),
    certificate,
    profile,
    ...(spriteReservation === undefined ? {} : { spriteReservation }),
  });
  if (result.kind !== "complete") throw new Error(`Expected a layout: ${result.reason}`);
  return result;
}

const origin = (result: ReturnType<typeof layout>, id: string) =>
  result.program.functions.find((fn) => fn.id === id)!.origin!;
const sheetStart = (result: ReturnType<typeof layout>) =>
  result.intervals.find(({ id }) => id === "sheet")!.start;
const fillBefore = (result: ReturnType<typeof layout>) => {
  const start = sheetStart(result);
  const fill = result.intervals.find(({ kind, end }) => kind === "fill" && end === start - 1);
  return fill === undefined ? 0 : fill.end - fill.start + 1;
};

const helpers = () => [body("main", 10), body("a", 50), body("b", 30), body("c", 7)];

/** Smallest fill any subset of the helpers can leave before the aligned sheet. */
function optimum(result: ReturnType<typeof layout>) {
  const start = origin(result, "main") + 10;
  const sizes = [50, 30, 7];
  let best = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 1 << sizes.length; mask += 1) {
    const total = sizes.reduce((sum, size, index) => (mask & (1 << index) ? sum + size : sum), 0);
    best = Math.min(best, (64 - ((start + total) % 64)) % 64);
  }
  return best;
}

describe("bodies chosen to precede a sprite sheet", () => {
  it("places the chosen bodies first and the sheet after the least possible fill", () => {
    const ordinary = layout(helpers());
    const split = bodySpriteReservation(ordinary, profile);
    if (split === undefined) throw new Error("Expected a proposal that shrinks the fill");
    expect(split.currentFill).toBe(fillBefore(ordinary));
    expect(split.fill).toBe(optimum(ordinary));
    expect(split.fill).toBeLessThan(split.currentFill);
    const placed = layout(helpers(), split.reservation);
    expect(sheetStart(placed)).toBe(split.reservation.start);
    expect(fillBefore(placed)).toBe(split.fill);
    for (const id of split.reservation.before ?? [])
      expect(origin(placed, id), `${id} precedes the sheet`).toBeLessThan(sheetStart(placed));
    expect(origin(placed, "main"), "main stays first after entry").toBe(origin(ordinary, "main"));
  });

  it("offers nothing once the fill is already the least possible", () => {
    const ordinary = layout(helpers());
    const placed = layout(helpers(), bodySpriteReservation(ordinary, profile)!.reservation);
    expect(bodySpriteReservation(placed, profile)).toBeUndefined();
  });

  it("declines a layout with a body fixed at an address", () => {
    const fixed = { at: 0x3000, align: 1, noCross: null, region: null };
    const result = layout([
      body("main", 10),
      body("a", 50),
      body("b", 30),
      body("pinned", 7, { placement: fixed }),
    ]);
    expect(bodySpriteReservation(result, profile)).toBeUndefined();
  });
});

describe("whole-body placement guard", () => {
  const ordinary = layout(helpers());
  const placed = layout(helpers(), bodySpriteReservation(ordinary, profile)!.reservation);
  const before = ordinary.program.functions;
  const after = placed.program.functions;
  const changed = (id: string, change: (fn: MachineFunction) => MachineFunction) =>
    after.map((fn) => (fn.id === id ? change(fn) : fn));

  it("accepts bodies that only moved as wholes", () => {
    expect(after.some((fn) => fn.origin !== before.find(({ id }) => id === fn.id)!.origin)).toBe(
      true,
    );
    expect(bodiesKeepShape(before, after, "main")).toBe(true);
  });

  it("refuses a moved main, a resized body and a shifted block", () => {
    const shifted = (fn: MachineFunction): MachineFunction => ({
      ...fn,
      origin: fn.origin! + 64,
      blocks: fn.blocks.map((block) => ({ ...block, origin: block.origin! + 64 })),
    });
    expect(bodiesKeepShape(before, changed("main", shifted), "main"), "main moved whole").toBe(
      false,
    );
    expect(
      bodiesKeepShape(
        before,
        changed("a", (fn) => body("a", 51, { origin: fn.origin! })),
        "main",
      ),
    ).toBe(false);
    expect(
      bodiesKeepShape(
        before,
        changed("b", (fn) => ({
          ...fn,
          blocks: fn.blocks.map((block) => ({ ...block, origin: block.origin! + 1 })),
        })),
        "main",
      ),
    ).toBe(false);
    expect(bodiesKeepShape(before, after.slice(1), "main")).toBe(false);
  });
});
