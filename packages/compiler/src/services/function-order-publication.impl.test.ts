import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { tryC64FunctionOrder } from "../layout/c64-function-order.js";
import {
  functionOrderTimingSafe,
  tryPlacedFunctionOrder,
  validSharedStorageProvenance,
} from "./shared-storage.js";
import { validateFinalRepresentation } from "./final-representation-proof.js";
import { validateSizeObservers } from "./size-observers.js";
import { sizeCostVector } from "./evidence.js";
import * as paths from "./entry-path-cycles.js";

afterEach(() => vi.restoreAllMocks());

/** Real source with one movable hot loop and ordinary independent filler bodies. */
function source(front: number) {
  const stores = (base: number, n: number) =>
    Array.from({ length: n }, (_, i) => `poke($${(base + i).toString(16)}, ${i + 1});`).join(" ");
  return `module Game;
place(at: $C000) let buffer: byte[256];
function front():void { ${stores(0xc200, front)} }
function hot():void { for(let i:byte=0;i<200;i+=1) {
 if(buffer[i]<128){buffer[i]=buffer[i]+3;}else{buffer[i]=buffer[i]-1;} } }
function a():void{${stores(0xc300, 1)}}
function b():void{${stores(0xc310, 2)}}
function c():void{${stores(0xc320, 3)}}
function main():void{front();hot();a();b();c();}`;
}

let fixture: ReturnType<typeof effectFixture>;
beforeAll(() => {
  for (let count = 0; count < 52; count++) {
    const candidate = effectFixture(source(count), "size", false, "original");
    if (tryC64FunctionOrder(candidate.candidate.shared.layout, candidate.checked.profile)) {
      fixture = candidate;
      return;
    }
  }
  throw new Error("Missing real source placement improvement; the fixture must not be vacuous");
}, 120000);

describe("placement publication owner", () => {
  it("refuses solely on a worsening known path before any later acceptance check", () => {
    const { candidate, checked } = fixture;
    expect(tryC64FunctionOrder(candidate.shared.layout, checked.profile)).toBeDefined();
    const measurements = vi
      .spyOn(paths, "deriveProgramPathCycles")
      .mockImplementation((program) => [
        {
          pathId: "entry",
          cycles: { kind: "exact", value: program === candidate.shared.layout.program ? 10 : 11 },
        },
      ]);
    const accept = vi.fn(() => true);
    const result = tryPlacedFunctionOrder(
      candidate.shared,
      candidate.lowered.program,
      candidate.lowered.binder,
      checked.profile,
      accept,
    );
    expect(measurements).toHaveBeenCalledTimes(2);
    expect(accept).not.toHaveBeenCalled();
    expect(result).toBeUndefined();
  });
  it("keeps the original certificate and reattests the actual changed layout", () => {
    const { candidate, checked } = fixture;
    const result = tryPlacedFunctionOrder(
      candidate.shared,
      candidate.lowered.program,
      candidate.lowered.binder,
      checked.profile,
      () => true,
    );
    expect(result).toBeDefined();
    expect(result!.shared.certificate).toBe(candidate.shared.certificate);
    const before = sizeCostVector(
      candidate.shared.layout,
      candidate.shared.certificate.certificate,
    );
    const after = sizeCostVector(result!.shared.layout, result!.shared.certificate.certificate);
    expect(after.programBytes).toBe(before.programBytes);
    expect(after.resources).toEqual(before.resources);
    expect(
      validSharedStorageProvenance(
        candidate.lowered.program,
        candidate.lowered.binder,
        result!.shared,
        checked.profile,
      ),
    ).toBe(true);
  });

  it("keeps the incumbent when an existing acceptance check refuses", () => {
    const { candidate, checked } = fixture;
    let checkedTrial = false;
    expect(
      tryPlacedFunctionOrder(
        candidate.shared,
        candidate.lowered.program,
        candidate.lowered.binder,
        checked.profile,
        () => {
          checkedTrial = true;
          return false;
        },
      ),
    ).toBeUndefined();
    expect(checkedTrial).toBe(true);
  });

  it("passes the real observers and final-address check, not only geometry", () => {
    const { candidate, checked, reference } = fixture;
    const result = tryPlacedFunctionOrder(
      candidate.shared,
      candidate.lowered.program,
      candidate.lowered.binder,
      checked.profile,
      (shared) =>
        validateSizeObservers({
          checked,
          reference,
          candidate: { lowered: candidate.lowered, shared },
        }).kind === "complete" &&
        validateFinalRepresentation(
          checked.program,
          checked.profile,
          shared.layout,
          shared.certificate,
        ).kind === "valid",
    );
    expect(result).toBeDefined();
  });
});

describe("published timing preservation", () => {
  it("leaves an unknown path unknown", () => {
    expect(
      functionOrderTimingSafe(
        [{ pathId: "entry", cycles: { kind: "unknown" } }],
        [{ pathId: "entry", cycles: { kind: "unknown" } }],
      ),
    ).toBe(true);
    expect(
      functionOrderTimingSafe(
        [{ pathId: "entry", cycles: { kind: "unknown" } }],
        [{ pathId: "entry", cycles: { kind: "exact", value: 1 } }],
      ),
    ).toBe(false);
  });

  it("refuses a known path becoming worse or unknown", () => {
    const before = [{ pathId: "entry", cycles: { kind: "exact" as const, value: 10 } }];
    expect(
      functionOrderTimingSafe(before, [{ pathId: "entry", cycles: { kind: "exact", value: 11 } }]),
    ).toBe(false);
    expect(
      functionOrderTimingSafe(before, [{ pathId: "entry", cycles: { kind: "unknown" } }]),
    ).toBe(false);
    expect(
      functionOrderTimingSafe(before, [{ pathId: "entry", cycles: { kind: "exact", value: 9 } }]),
    ).toBe(true);
  });

  it("matches paths by identity and checks both range endpoints", () => {
    const before = [
      { pathId: "entry", cycles: { kind: "range" as const, minimum: 10, maximum: 20 } },
    ];
    expect(
      functionOrderTimingSafe(before, [
        { pathId: "entry", cycles: { kind: "range", minimum: 11, maximum: 19 } },
      ]),
    ).toBe(false);
    expect(
      functionOrderTimingSafe(before, [{ pathId: "other", cycles: { kind: "exact", value: 1 } }]),
    ).toBe(false);
  });
});
