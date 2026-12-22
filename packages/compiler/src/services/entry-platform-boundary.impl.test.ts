import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineProgram } from "../machine/machine-types.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";
import { machineInstruction } from "../machine/lower-control.js";
import { NMOS_6510 } from "../target/nmos6510.js";

/** A source-free instruction graph describes CPU clocks, not a selected platform. */
const bare: MachineProgram = {
  startup: {
    id: "fixture.return",
    blocks: [
      {
        label: "fixture.return.entry",
        origin: 0x1000,
        instructions: [],
        terminator: { kind: "return", opcode: "rts" },
      },
    ],
  },
  functions: [],
  data: [],
  requiredStorage: [],
};
const lowered = effectFixture("module Game; function main():void {}", "none", false);
const real = lowered.reference.shared.layout.program;

describe("selected-platform boundary for cycle accounting", () => {
  it("should price a wholly bare instruction graph without inventing a platform", () => {
    expect(deriveEntryPathCycles(bare)).toEqual({ kind: "exact", value: 6 });
  });

  it.each([1, 2, 3, 4, 5, 6])(
    "should refuse incomplete platform evidence with presence mask %i",
    (mask) => {
      const partial: MachineProgram = {
        ...bare,
        ...(mask & 1 ? { cycleSource: real.cycleSource! } : {}),
        ...(mask & 2 ? { storageProfileId: real.storageProfileId! } : {}),
        ...(mask & 4 ? { storageProfile: real.storageProfile! } : {}),
      };
      expect(deriveEntryPathCycles(partial)).toEqual({ kind: "unknown" });
    },
  );

  it.each([0x1000, 0x0318, 0x0100])(
    "should retain ordinary bare-graph write obligations at %i",
    (address) => {
      const first = bare.startup.blocks[0]!;
      expect(
        deriveEntryPathCycles({
          ...bare,
          startup: {
            ...bare.startup,
            blocks: [
              {
                ...first,
                instructions: [
                  machineInstruction(NMOS_6510, "sta", "absolute", {
                    kind: "absolute",
                    value: address,
                  }),
                ],
              },
            ],
          },
        }),
      ).toEqual({ kind: "unknown" });
    },
  );

  it("should still refuse bare instruction fetches from an unproved ROM window", () => {
    expect(
      deriveEntryPathCycles({
        ...bare,
        startup: {
          ...bare.startup,
          blocks: [{ ...bare.startup.blocks[0]!, origin: 0xe000 }],
        },
      }),
    ).toEqual({ kind: "unknown" });
  });

  it("should retain the profile through real lowering and final layout", () => {
    for (const program of [lowered.candidate.lowered.program, real]) {
      expect(program.cycleSource).toBeDefined();
      expect(program.storageProfileId).toBe(lowered.checked.profile.id);
      expect(program.storageProfile).toBeDefined();
    }
    expect(deriveEntryPathCycles(real).kind).not.toBe("unknown");
    const { storageProfileId: _profile, ...missing } = real;
    expect(deriveEntryPathCycles(missing)).toEqual({ kind: "unknown" });
  });
});
