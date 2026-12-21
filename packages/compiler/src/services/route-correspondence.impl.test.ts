import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { layoutC64Program } from "../layout/c64-layout.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineBlock, MachineProgram } from "../machine/machine-types.js";
import { selectTargetProfile } from "../target/profile.js";
import { pairSlices, prices, proveRouteAdmission } from "./route-admission.js";
import { collectRouteSegments, routeSlice } from "./route-segments.js";
import type { RouteSegmentTable } from "./route-segments.js";

/**
 * Give graph-level fragments disjoint physical addresses and one real source owner.
 * These test pairing metadata, not semantic equivalence or an executable optimization.
 */
function graph(diamond = true, sharedFragmentLoops = false): RouteSegmentTable {
  const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (selected.kind !== "complete") throw new Error("Missing CPU");
  const original = effectFixture(
    "module Game; function main(): void { poke($C200, 7); }",
    "none",
    false,
    "original",
  ).candidate.shared.layout.program;
  const fn = original.functions[0]!;
  const entry = fn.blocks[0]!.label;
  const source = fn.cycleBlocks![0]![0];
  const nop = () => machineInstruction(selected.profile.cpu, "nop", "implied", null);
  const jump = (target: string) =>
    ({
      kind: "jump",
      opcode: "jmp",
      target,
      cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
    }) as const;
  const blocks: MachineBlock[] = [
    {
      label: entry,
      instructions: [
        machineInstruction(
          selected.profile.cpu,
          "lda",
          "absolute",
          { kind: "absolute", value: 0xc100 },
          [
            {
              kind: "read",
              address: { kind: "absolute", value: 0xc100 },
              width: 1,
              volatile: true,
              order: 0,
            },
          ],
        ),
      ],
      terminator: diamond
        ? {
            kind: "branch",
            opcode: "bne",
            target: "fragment-c",
            fallthrough: "fragment-b",
            uses: { registers: [], flags: ["z"] },
            cost: { bytes: 2, minCycles: 2, maxCycles: 3 },
          }
        : jump("fragment-b"),
    },
    { label: "fragment-b", instructions: [nop()], terminator: jump("fragment-c") },
    {
      label: "fragment-c",
      instructions: [nop()],
      terminator: jump(sharedFragmentLoops ? "fragment-c" : "fragment-d"),
    },
    { label: "fragment-d", instructions: [nop()], terminator: { kind: "return", opcode: "rts" } },
  ];
  let origin = 0x5000;
  const placed = blocks.map((block) => {
    const result = { ...block, origin };
    origin +=
      block.instructions.reduce((sum, i) => sum + i.cost.bytes, 0) +
      (block.terminator.kind === "return" ? 1 : block.terminator.kind === "branch" ? 2 : 3);
    return result;
  });
  const program = {
    ...original,
    startup: {
      ...original.startup,
      origin: 0x4000,
      blocks: [
        {
          label: original.startup.blocks[0]!.label,
          origin: 0x4000,
          instructions: [machineInstruction(selected.profile.cpu, "cld", "implied", null)],
          terminator: jump(entry),
        },
      ],
    },
    functions: [
      {
        ...fn,
        origin: 0x5000,
        blocks: placed,
        cycleBlocks: [[source, blocks.map((b) => b.label)] as const],
      },
    ],
  };
  const table = collectRouteSegments(program);
  if (table === undefined) throw new Error("Expected complete graph anchors");
  // Keep the intended fragment boundaries explicit when this test exercises
  // the pairing layer independently of the slice collector.
  return {
    ...table,
    incoming: new Map([...table.blocks.values()].map((block) => [block.label, 2])),
  };
}

describe("one-to-one route occurrences", () => {
  it("should refuse a candidate merging two direct fragments already paired separately", () => {
    // Visit C before the B+C merge. B's entry is still unused, so only checking
    // entries would miss that the merged fragment contains an already paired C.
    // C loops to itself so the continuation shape does not independently reveal
    // the overlap. This isolates physical coverage from endpoint matching.
    const direct = graph(true, true);
    expect(pairSlices(direct, direct, { remaining: 200_000 })).toBeDefined();
    const candidate = { ...direct, incoming: new Map(direct.incoming).set("fragment-c", 1) };
    expect(routeSlice(candidate, "fragment-b")?.blocks.map((block) => block.label)).toEqual([
      "fragment-b",
      "fragment-c",
    ]);
    expect(pairSlices(direct, candidate, { remaining: 200_000 })).toBeUndefined();
  });

  it("should refuse one candidate fragment paired twice to different direct occurrences", () => {
    const direct = graph(true, true);
    expect(pairSlices(direct, direct, { remaining: 200_000 })).toBeDefined();
    const first = direct.program.functions[0]!.blocks[0]!;
    if (first.terminator.kind !== "branch") throw new Error("Expected root decision");
    const block: MachineBlock = {
      ...first,
      terminator: { ...first.terminator, target: "fragment-b" },
    };
    const fragment = direct.blocks.get("fragment-b")!;
    if (fragment.terminator.kind !== "jump") throw new Error("Expected fragment continuation");
    // Both direct occurrences continue at C. Giving the reused candidate its
    // own loop keeps that endpoint shape compatible, isolating entry reuse.
    const reused = {
      ...fragment,
      terminator: { ...fragment.terminator, target: fragment.label },
    };
    const blocks = new Map(direct.blocks).set(first.label, block).set(fragment.label, reused);
    const candidate = { ...direct, blocks };
    expect(pairSlices(direct, candidate, { remaining: 200_000 })).toBeUndefined();
  });

  it("should refuse a repeated walker boundary in the middle of a slice", () => {
    const direct = graph(false);
    const incoming = new Map(direct.incoming).set("fragment-b", 1);
    const table = { ...direct, incoming };
    const pairs = pairSlices(table, table, { remaining: 200_000 })!;
    expect(pairs).toBeDefined();
    expect(pairs.some((pair) => pair.baseline.blocks.length > 1)).toBe(true);
    expect(prices(pairs, table, table, { remaining: 200_000 })).toBeDefined();
    const boundary = { ...table, loopBoundaries: new Set(["fragment-b"]) };
    expect(prices(pairs, boundary, boundary, { remaining: 200_000 })).toBeUndefined();
  });

  it("should refuse a callee cloned per call site without unique source occurrences", () => {
    const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
    if (selected.kind !== "complete") throw new Error("Missing CPU");
    const direct = effectFixture(
      `module Game;
function work(): void { asm_nop(); }
function main(): void { work(); work(); }`,
      "none",
      false,
      "original",
    ).candidate.shared.layout.program;
    expect(collectRouteSegments(direct)).toBeDefined();
    const work = direct.functions.find((fn) => fn.sourceName?.endsWith("work"))!;
    expect(work).toBeDefined();
    const renamed = new Map(work.blocks.map((block, index) => [block.label, `clone-${index}`]));
    const clone = {
      ...work,
      id: "cloned-callee",
      blocks: work.blocks.map((block) => ({
        ...block,
        label: renamed.get(block.label)!,
        terminator:
          "target" in block.terminator
            ? {
                ...block.terminator,
                target: renamed.get(block.terminator.target) ?? block.terminator.target,
              }
            : block.terminator,
      })),
      cycleBlocks: work.cycleBlocks!.map(
        ([source, labels]) => [source, labels.map((label) => renamed.get(label)!)] as const,
      ),
    };
    let seen = 0;
    const functions = direct.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((instruction) =>
          instruction.opcode === "jsr" &&
          instruction.operand?.kind === "label" &&
          instruction.operand.label === work.id &&
          ++seen === 2
            ? { ...instruction, operand: { ...instruction.operand, label: clone.id } }
            : instruction,
        ),
      })),
    }));
    expect(seen).toBe(2);
    let origin = 0x6000;
    const cloneBlocks = clone.blocks.map((block) => {
      const placed = { ...block, origin };
      origin +=
        block.instructions.reduce((sum, i) => sum + i.cost.bytes, 0) +
        (block.terminator.kind === "return" ? 1 : block.terminator.kind === "fallthrough" ? 0 : 3);
      return placed;
    });
    expect(
      collectRouteSegments({
        ...direct,
        functions: [...functions, { ...clone, origin: 0x6000, blocks: cloneBlocks }],
      }),
    ).toBeUndefined();
  });

  it("should refuse a control loop with different trips even when its candidate body saves clocks", () => {
    const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
    if (selected.kind !== "complete") throw new Error("Missing CPU");
    const direct = effectFixture(
      `module Game; function main(): void {
      asm_sei(); for (let i: byte = 0; i < 3; i += 1) { ${"asm_nop();".repeat(20)} }
    }`,
      "none",
      false,
      "original",
    ).candidate.shared.layout.program;
    const loops = direct.cycleLoops!.map((loop) => ({
      ...loop,
      bound: 4,
      exactIterations: 4,
      tripDomain: { minimum: 4, maximum: 4 },
    }));
    const candidate: MachineProgram = {
      ...direct,
      cycleLoops: loops,
      functions: direct.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions: block.instructions
            .filter((i) => i.opcode !== "nop")
            .map((i) =>
              i.opcode === "cmp" && i.operand?.kind === "immediate" && i.operand.value === 3
                ? { ...i, operand: { ...i.operand, value: 4 } }
                : i,
            ),
        })),
      })),
    };
    const layout = layoutC64Program({
      program: candidate,
      certificate: direct.cycleStorage!,
      profile: selected.profile,
    });
    if (layout.kind !== "complete") throw new Error("Expected candidate loop placement");
    expect(
      [...collectRouteSegments(direct)!.controls.values()].map((control) => control.trips),
    ).toContain(3);
    expect(
      [...collectRouteSegments(layout.program)!.controls.values()].map((control) => control.trips),
    ).toContain(4);
    // Isolate control pricing as well as the complete refusal below. Unrelated
    // layout or input guards must not hide a missing trip-count comparison.
    const pricing = graph(false);
    const header = pricing.program.functions[0]!.blocks[0]!.label;
    const control = [...collectRouteSegments(direct)!.controls.values()][0]!;
    const otherControl = [...collectRouteSegments(layout.program)!.controls.values()][0]!;
    const pairs = pairSlices(pricing, pricing, { remaining: 200_000 })!;
    const equal = { ...pricing, controls: new Map([[header, control]]) };
    const unequal = { ...pricing, controls: new Map([[header, otherControl]]) };
    const same = prices(pairs, pricing, equal, { remaining: 200_000 })!;
    const different = prices(pairs, pricing, unequal, { remaining: 200_000 })!;
    expect(same).toBeDefined();
    expect(different).toBeDefined();
    expect(same.control(header, control, "normal")?.maximum).toBe(0);
    expect(different.control(header, control, "normal")).toBeNull();
    expect(proveRouteAdmission(direct, layout.program)).toBeUndefined();
  });
});
