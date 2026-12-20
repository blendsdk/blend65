import { describe, expect, it } from "vitest";
import { C64_FIRMWARE_EFFECTS } from "./c64-firmware-effects.js";
import { selectTargetProfile } from "./profile.js";

describe("reachable C64 firmware effect publication", () => {
  it("should publish only inventoried emitted entries and selected stock predecessors", () => {
    expect(C64_FIRMWARE_EFFECTS.map((effect) => effect.address)).toEqual([
      0xea31, 0xea81, 0xfe47, 0xffba, 0xffbd, 0xffd5,
    ]);
  });

  it("should seal every effect and physical range against consumer mutation", () => {
    expect(Object.isFrozen(C64_FIRMWARE_EFFECTS)).toBe(true);
    for (const effect of C64_FIRMWARE_EFFECTS) {
      expect(Object.isFrozen(effect)).toBe(true);
      for (const ranges of [effect.writes, effect.routingState]) {
        expect(Object.isFrozen(ranges)).toBe(true);
        for (const range of ranges) {
          expect(Object.isFrozen(range)).toBe(true);
          expect(range.start).toBeGreaterThanOrEqual(0);
          expect(range.end).toBeLessThan(65536);
          expect(range.end).toBeGreaterThanOrEqual(range.start);
        }
      }
    }
  });

  it("should bind stock service identities only on cooperative KERNAL profiles", () => {
    const cooperative = selectTargetProfile("c64-pal-prg-kernal-6581");
    const takeover = selectTargetProfile("c64-pal-prg-takeover-6581");
    expect(cooperative.kind).toBe("complete");
    expect(takeover.kind).toBe("complete");
    if (cooperative.kind !== "complete" || takeover.kind !== "complete")
      throw new Error("Missing selected profile");
    expect(cooperative.profile.firmwareEffects).toBe(C64_FIRMWARE_EFFECTS);
    expect(
      cooperative.profile.interrupts.variants.find(
        (variant) => variant.id === "c64_kernal_cinv_chain",
      )?.stockServiceAddress,
    ).toBe(0xea31);
    // Unknown or non-KERNAL profiles can never acquire this firmware table.
    expect(takeover.profile.firmwareEffects).toEqual([]);
    expect(takeover.profile.firmwareEntryState).toBeNull();
  });

  it("should seal and publish the explicit stock-BASIC IRQ and NMI entry conditions", () => {
    const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
    if (selected.kind !== "complete") throw new Error("Missing cooperative profile");
    const entry = selected.profile.firmwareEntryState!;
    expect(entry).toMatchObject({
      kind: "stock-basic",
      irq: {
        serviceAddress: 0xea31,
        indirections: "stock",
        screen: { start: 0x0400, end: 0x07ff },
        editorPointers: "within-selected-screen",
        cursorBlink: "basic-entry",
        keyboardQueueCapacity: 10,
      },
      nmi: {
        serviceAddress: 0xfe47,
        enabl: 0,
        cia2Sources: "disabled",
        cartridgeSignature: "absent",
      },
    });
    for (const value of [entry, entry.irq, entry.irq.screen, entry.nmi])
      expect(Object.isFrozen(value)).toBe(true);
  });
});
