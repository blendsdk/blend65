import { describe, expect, it } from "vitest";
import type { MachineDataObject } from "../machine/machine-types.js";
import { selectTargetProfile } from "../target/profile.js";
import { layoutC64Bss } from "./c64-layout-bss.js";
import type { C64LayoutInterval } from "./c64-layout.js";

/** Two small VIC objects fit below character ROM if they are placed first. */
const spriteDemand = {
  span: { sourceId: "game.blend", start: 0, end: 1 },
  ranges: [{ offset: 0, bytes: 64 }],
};

describe("C64 trailing BSS layout", () => {
  it("replays the draft VIC order when a closed function home blocks the usual order", () => {
    const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
    if (selected.kind !== "complete") throw new Error("Missing PAL profile");
    const { profile } = selected;
    const data: MachineDataObject[] = [
      { id: "a-ordinary", kind: "bss", alignment: 1, bytes: new Array<number>(0x06bf).fill(0) },
      {
        id: "c-ordinary",
        kind: "bss",
        alignment: 64,
        bytes: new Array<number>(0xbf00).fill(0),
        placement: { at: null, align: 64, noCross: null, region: null },
      },
      ...["b-sprite", "d-sprite"].map(
        (id): MachineDataObject => ({
          id,
          kind: "bss",
          alignment: 64,
          bytes: new Array<number>(64).fill(0),
          vicFetch: spriteDemand,
        }),
      ),
    ];
    const firstBss = 0x0901;
    const draft = layoutC64Bss(data, [], firstBss, profile);
    if (draft.kind !== "complete") throw new Error(`Draft failed: ${draft.reason}`);

    const home: C64LayoutInterval = {
      id: "parameter",
      kind: "sfa",
      start: firstBss,
      end: firstBss,
      bytes: null,
    };
    const final = layoutC64Bss(data, [home], firstBss, profile, draft.order);
    expect(final).toMatchObject({
      kind: "complete",
      intervals: [home, ...draft.intervals],
    });
  });
});
