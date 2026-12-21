import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { selectTargetProfile } from "../target/profile.js";
import { collectRouteSegments, routeInstructionIdentity } from "./route-segments.js";

/** Real certified source frame, with explicit scratch and overlay counterexamples below. */
function fixture() {
  const program = effectFixture(
    `module Game;
function main(): void { let value: byte = 7; poke($C200, value); }`,
    "none",
    false,
    "original",
  ).candidate.shared.layout.program;
  const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (selected.kind !== "complete") throw new Error("Missing fixture CPU");
  return { program, cpu: selected.profile.cpu };
}

describe("memory input identities", () => {
  it("should refuse overlaid-frame equality instead of falling back to the raw address", () => {
    const { program, cpu } = fixture();
    const home = program.cycleStorage!.homes[0]!;
    const overlaid = {
      ...program,
      cycleStorage: {
        ...program.cycleStorage!,
        homes: [...program.cycleStorage!.homes, { ...home, requestId: "another-source-frame" }],
      },
    };
    const table = collectRouteSegments(overlaid)!;
    expect(table).toBeDefined();
    const read = machineInstruction(cpu, "lda", "absolute", {
      kind: "absolute",
      value: home.address,
    });
    expect(routeInstructionIdentity(read, table)).not.toBe(routeInstructionIdentity(read, table));
  });

  it("should refuse anonymous shared scratch with no source-variable home", () => {
    const { program, cpu } = fixture();
    const table = collectRouteSegments(program)!;
    const read = machineInstruction(cpu, "lda", "absolute", { kind: "absolute", value: 0xc300 });
    expect(program.cycleStorage!.homes.some((home) => home.address === 0xc300)).toBe(false);
    expect(routeInstructionIdentity(read, table)).not.toBe(routeInstructionIdentity(read, table));
  });

  it("should never use a device read as a reusable input even with a claimed store witness", () => {
    const { program, cpu } = fixture();
    const table = collectRouteSegments(program)!;
    const read = machineInstruction(cpu, "lda", "absolute", { kind: "absolute", value: 0xd012 });
    expect(routeInstructionIdentity(read, table, true)).not.toBe(
      routeInstructionIdentity(read, table, true),
    );
  });
});
