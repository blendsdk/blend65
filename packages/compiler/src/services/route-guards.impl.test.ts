import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type {
  MachineFunction,
  MachineProgram,
  MachineTerminator,
} from "../machine/machine-types.js";
import { placedEdges } from "./entry-cycle-edges.js";
import { pairSlices, prices, proveRouteAdmission } from "./route-admission.js";
import { collectRouteSegments } from "./route-segments.js";

/** A real multi-fragment lowering with two gates and a bounded internal countdown. */
function shifted(address?: number) {
  return effectFixture(
    `module Game;
let seed: byte = 7;
let answer: byte = 0;
${address === undefined ? "" : `place(at: $${address.toString(16).padStart(4, "0")}) `}
function main(): void { answer = 1 << seed; }`,
    "none",
    false,
    "original",
  ).candidate.shared.layout.program;
}

/** A valid fixed-time construction isolates metadata checks from anonymous caller-stack inputs. */
function straight(): MachineProgram {
  return effectFixture(
    "module Game; function main(): void { poke($C200, peek($C100)); }",
    "none",
    false,
    "original",
  ).candidate.shared.layout.program;
}

/** Rename actual identities everywhere; no generated-name resemblance should survive. */
function renameLabels(program: MachineProgram): MachineProgram {
  const names = new Map<string, string>();
  for (const fn of [program.startup, ...program.functions]) {
    names.set(fn.id, `opaque-function-${names.size}`);
    for (const block of fn.blocks) names.set(block.label, `opaque-block-${names.size}`);
  }
  const name = (label: string) => names.get(label) ?? label;
  const terminator = (end: MachineTerminator): MachineTerminator => {
    if (end.kind === "branch")
      return {
        ...end,
        target: name(end.target),
        fallthrough: name(end.fallthrough),
      };
    if (end.kind === "long-branch")
      return {
        ...end,
        fallthrough: name(end.fallthrough),
        jump: { ...end.jump, target: name(end.jump.target) },
      };
    return "target" in end ? { ...end, target: name(end.target) } : end;
  };
  const fn = (body: MachineFunction): MachineFunction => ({
    ...body,
    id: name(body.id),
    cycleBlocks: body.cycleBlocks?.map(([source, labels]) => [source, labels.map(name)] as const),
    observerBlocks: body.observerBlocks?.map(
      ([source, labels]) => [source, labels.map(name)] as const,
    ),
    blocks: body.blocks.map((block) => ({
      ...block,
      label: name(block.label),
      terminator: terminator(block.terminator),
      instructions: block.instructions.map((instruction) => ({
        ...instruction,
        operand:
          instruction.operand?.kind === "label"
            ? { ...instruction.operand, label: name(instruction.operand.label) }
            : instruction.operand,
      })),
    })),
  });
  return { ...program, startup: fn(program.startup), functions: program.functions.map(fn) };
}

describe("route correspondence refusal boundaries", () => {
  it("should not depend on generated local label spelling", () => {
    const program = straight();
    expect(proveRouteAdmission(program, renameLabels(program))?.paths[0]?.maxDelta).toBe(0);
  });

  it("should refuse an internal decision whose comparison changed despite an unchanged topology", () => {
    const program = shifted();
    let changed = 0;
    const candidate: MachineProgram = {
      ...program,
      functions: program.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions: block.instructions.map((instruction) => {
            if (
              instruction.opcode !== "cpx" ||
              instruction.operand?.kind !== "immediate" ||
              instruction.operand.value !== 8
            )
              return instruction;
            changed++;
            return { ...instruction, operand: { ...instruction.operand, value: 16 } };
          }),
        })),
      })),
    };
    expect(changed).toBe(1);
    const direct = collectRouteSegments(program)!;
    const other = collectRouteSegments(candidate)!;
    expect(direct).toBeDefined();
    expect(other).toBeDefined();
    expect(pairSlices(direct, direct, { remaining: 200_000 })).toBeDefined();
    expect(pairSlices(direct, other, { remaining: 200_000 })).toBeUndefined();
  });

  it("should refuse a taken branch's newly added physical page clock", () => {
    const baseline = shifted(0x3000);
    const costs = (value: MachineProgram) => {
      const blocks = new Map(
        [value.startup, ...value.functions].flatMap((fn) =>
          fn.blocks.map((block) => [block.label, block] as const),
        ),
      );
      return value.functions.flatMap((fn) =>
        fn.blocks.flatMap((block) =>
          block.terminator.kind === "branch" || block.terminator.kind === "long-branch"
            ? (placedEdges(block, blocks)?.map((edge) => edge.clocks) ?? [])
            : [],
        ),
      );
    };
    expect(costs(baseline)).not.toContain(4);
    let crossing: MachineProgram | undefined;
    for (let low = 0xe0; low <= 0xff; low++) {
      const candidate = shifted(0x3000 + low);
      if (costs(candidate).includes(4)) {
        crossing = candidate;
        break;
      }
    }
    expect(crossing).toBeDefined();
    const direct = collectRouteSegments(baseline)!;
    const other = collectRouteSegments(crossing!)!;
    const pairs = pairSlices(direct, other, { remaining: 200_000 })!;
    const local = prices(pairs, direct, other, { remaining: 200_000 })!;
    expect(local).toBeDefined();
    const crossingPair = pairs.find((pair) =>
      pair.edges.some((edge) => edge.candidateClocks === edge.baselineClocks + 1),
    )!;
    expect(crossingPair).toBeDefined();
    const edge = crossingPair.edges.find(
      (edge) => edge.candidateClocks === edge.baselineClocks + 1,
    )!;
    expect(
      local.edge(crossingPair.baseline.blocks.at(-1)!, edge.baselineTarget, edge.baselineClocks)
        ?.maximum,
    ).toBe(1);
    expect(proveRouteAdmission(baseline, crossing!)).toBeUndefined();
  });

  it("should reject mismatched expanded iteration contexts", () => {
    const program = straight();
    expect(proveRouteAdmission(program, program)?.paths[0]?.maxDelta).toBe(0);
    const candidate = {
      ...program,
      functions: program.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions: block.instructions.map((instruction) => ({
            ...instruction,
            sourceIteration: 1,
          })),
        })),
      })),
    };
    expect(proveRouteAdmission(program, candidate)).toBeUndefined();
  });

  it("should refuse a duplicate source anchor even when all labels still exist", () => {
    const program = shifted();
    const candidate = {
      ...program,
      functions: program.functions.map((fn) => ({
        ...fn,
        cycleBlocks: [...fn.cycleBlocks!, fn.cycleBlocks![0]!],
      })),
    };
    expect(proveRouteAdmission(program, candidate)).toBeUndefined();
  });

  it("should revalidate the cached direct table after a nested anchor collection changes", () => {
    const original = straight();
    const functions = original.functions.map((fn) => ({
      ...fn,
      cycleBlocks: fn.cycleBlocks!.map(([source, labels]) => [source, [...labels]] as const),
    }));
    const program = { ...original, functions };
    expect(proveRouteAdmission(program, original)?.paths[0]?.maxDelta).toBe(0);
    functions[0]!.cycleBlocks[0]![1][0] = "missing-physical-anchor";
    expect(proveRouteAdmission(program, original)).toBeUndefined();
  });
});
