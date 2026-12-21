import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { layoutC64Program } from "../layout/c64-layout.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineProgram } from "../machine/machine-types.js";
import { selectTargetProfile } from "../target/profile.js";
import { deriveProgramPathCycles } from "./entry-path-cycles.js";
import { pairSlices, proveRouteAdmission } from "./route-admission.js";
import { collectRouteSegments } from "./route-segments.js";

/** Unequal arms distinguish paired per-input routes from an independent opaque envelope. */
function branching(
  condition: string,
  count: number,
  setup = "",
  placed = false,
  helper = "",
): MachineProgram {
  const nops = (n: number) => "asm_nop();".repeat(n);
  return effectFixture(
    `module Game;
${placed ? "place(at: $C100) " : ""}let choice: byte = 0;
function main(): void {
  asm_sei();
  ${setup}
  asm_nop();
  if (${condition}) { ${nops(count)} poke($C200, 1); }
  else { ${nops(count + 8)} poke($C200, 2); }
  asm_nop();
}
${helper}`,
    "none",
    false,
    "original",
  ).candidate.shared.layout.program;
}

/** Remove inert work from each arm, retaining the actual source and ABI anchors. */
function faster(program: MachineProgram, all: boolean, count = 2): MachineProgram {
  const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (selected.kind !== "complete") throw new Error("Missing fixture target");
  const nops = program.functions
    .flatMap((fn) =>
      fn.blocks.flatMap((block) =>
        block.instructions.filter((instruction) => instruction.opcode === "nop"),
      ),
    )
    .sort((a, b) => a.source!.start - b.source!.start);
  const removed = new Set(all ? nops : [nops[1], nops[1 + count]]);
  const functions = program.functions.map((fn) => ({
    ...fn,
    blocks: fn.blocks.map((block) => {
      return {
        ...block,
        instructions: block.instructions.filter((instruction) => !removed.has(instruction)),
      };
    }),
  }));
  const layout = layoutC64Program({
    program: { ...program, functions },
    certificate: program.cycleStorage!,
    profile: selected.profile,
  });
  if (layout.kind !== "complete") throw new Error("Expected placed candidate");
  return layout.program;
}

/** Change only input observations, then recompute real instruction placement. */
function changedInput(program: MachineProgram, change: string): MachineProgram {
  const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (selected.kind !== "complete") throw new Error("Missing fixture target");
  const reads = program.functions.flatMap((fn) =>
    fn.blocks.flatMap((block) =>
      block.instructions.filter((i) => i.opcode === "lda" && i.memory.some((m) => m.volatile)),
    ),
  );
  const read = reads.at(-1)!;
  const write = program.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
    .find(
      (i) => i.opcode === "sta" && i.operand?.kind === "absolute" && i.operand.value === 0xc201,
    );
  expect(read).toBeDefined();
  const functions = program.functions.map((fn) => ({
    ...fn,
    blocks: fn.blocks.map((block) => ({
      ...block,
      instructions: block.instructions.flatMap((i) => {
        if (change === "write-order" && i === write) return [read];
        if (change === "write-order" && i === read) return [write!];
        if (change === "reorder" && reads.includes(i))
          return [reads[reads.length - 1 - reads.indexOf(i)]!];
        if (i !== read) return [i];
        if (change === "duplicate") return [i, i];
        if (change === "remove") return [];
        if (change === "source")
          return [{ ...i, source: { ...i.source!, start: i.source!.start + 1 } }];
        if (change === "address") {
          expect(i.operand?.kind).toBe("absolute");
          return [{ ...i, operand: { kind: "absolute" as const, value: 0xd013 } }];
        }
        return [i];
      }),
    })),
  }));
  const layout = layoutC64Program({
    program: { ...program, functions },
    certificate: program.cycleStorage!,
    profile: selected.profile,
  });
  if (layout.kind !== "complete") throw new Error("Expected placed input mutation");
  return layout.program;
}

/** Project a real IRQ store onto the ordinary route fixture, without qualifying an IRQ runtime. */
function interruptShared(program: MachineProgram): MachineProgram {
  const original = effectFixture(
    `module Game;
let choice: byte = 0;
import { setIRQ, restoreIRQ } from c64.system;
interrupt function onIRQ(): void { choice = 1; }
function main(): void { setIRQ(&onIRQ); restoreIRQ(); }`,
    "none",
    false,
    "original",
  ).candidate.shared.layout.program;
  const writer = original.functions.find((fn) => fn.executionContext?.domain === "irq")!;
  const target = program.data.find((data) => data.sourceName === "Game.choice")!;
  const source = original.data.find((data) => data.sourceName === "Game.choice")!;
  const block = writer.blocks.find((block) =>
    block.instructions.some(
      (i) => i.opcode === "sta" && i.operand?.kind === "label" && i.operand.label === source.id,
    ),
  )!;
  const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (selected.kind !== "complete") throw new Error("Missing fixture target");
  const store = machineInstruction(selected.profile.cpu, "sta", "absolute", {
    kind: "label",
    label: target.id,
  });
  const body = original.cycleSource!.semantic.functions.find(
    (fn) => bindingIdentityKey(fn.id) === bindingIdentityKey(writer.sourceFunction!),
  )!;
  const irq = {
    ...writer,
    blocks: [
      {
        ...block,
        instructions: [
          machineInstruction(selected.profile.cpu, "lda", "immediate", {
            kind: "immediate",
            value: 1,
          }),
          store,
        ],
        terminator: { kind: "return" as const, opcode: "rts" as const },
      },
    ],
    cycleBlocks: [[body.blocks[0]!, [block.label]] as const],
  };
  const layout = layoutC64Program({
    program: { ...program, functions: [...program.functions, irq] },
    certificate: program.cycleStorage!,
    profile: selected.profile,
  });
  if (layout.kind !== "complete") throw new Error("Expected placed asynchronous writer");
  return layout.program;
}

describe("per-input-value routes", () => {
  it.each(["peek($D012) != 0", "peek($DC04) != 0", "peek($C100) != 0"])(
    "should admit per-arm savings for the paired input condition %s",
    (condition) => {
      const direct = branching(condition, 2);
      expect(deriveProgramPathCycles(direct)[0]?.cycles.kind).toBe("range");
      const proof = proveRouteAdmission(direct, faster(direct, false));
      expect(proof?.inputModel).toBe("per-input-value");
      expect(proof?.paths[0]?.maxDelta).toBeLessThan(0);
    },
  );

  it("should publish one opaque governed region for a duplicated read and retain surrounding work", () => {
    const direct = branching("peek($D012) != 0", 30);
    const proof = proveRouteAdmission(direct, changedInput(faster(direct, true), "duplicate"));
    expect(proof?.paths[0]?.maxDelta).toBeLessThan(0);
    const opaque = proof?.paths[0]?.leaves.filter((leaf) => leaf.kind === "opaque");
    expect(opaque).toHaveLength(1);
    expect(opaque?.[0]?.delta).toBeLessThan(0);
    expect(proof?.paths[0]?.leaves.some((leaf) => leaf.kind === "exact")).toBe(true);
  });

  it("should trace a paired input transitively through a stored source variable", () => {
    const direct = branching("choice != 0", 2, "choice = peek($D012);");
    expect(proveRouteAdmission(direct, faster(direct, false))?.paths[0]?.maxDelta).toBeLessThan(0);
  });

  it("should keep a source decision opaque when a helper returns an unpaired volatile read", () => {
    const direct = branching(
      "choice != 0",
      2,
      "choice = readChoice();",
      false,
      "function readChoice(): byte { return peek($D012); }",
    );
    const paired = faster(direct, false);
    expect(proveRouteAdmission(direct, paired)?.paths[0]?.maxDelta).toBeLessThan(0);
    const unpaired = changedInput(paired, "duplicate");
    const pairs = pairSlices(collectRouteSegments(direct)!, collectRouteSegments(unpaired)!, {
      remaining: 200_000,
    });
    expect(pairs).toBeDefined();
    expect(pairs?.some((pair) => pair.edges.length === 2 && pair.uncorrelated)).toBe(true);
    expect(proveRouteAdmission(direct, unpaired)).toBeUndefined();
  });

  it("should retain correlation for a plain source variable", () => {
    const direct = branching("choice != 0", 2);
    expect(proveRouteAdmission(direct, faster(direct, false))?.paths[0]?.maxDelta).toBeLessThan(0);
  });

  it.each(["duplicate", "remove", "reorder", "write-order", "source", "address"])(
    "should make the governing region opaque for an input %s",
    (change) => {
      const setup =
        change === "reorder"
          ? "choice = peek($D012);"
          : change === "write-order"
            ? "poke($C201, 3);"
            : "choice = peek($DC04);";
      const direct = branching("peek($D012) != 0", 2, setup);
      const other = changedInput(faster(direct, false), change);
      const pairs = pairSlices(collectRouteSegments(direct)!, collectRouteSegments(other)!, {
        remaining: 200_000,
      })!;
      expect(pairs).toBeDefined();
      const readPair = pairs.find((pair) =>
        pair.baseline.instructions.some(
          (i) => i.opcode === "lda" && i.operand?.kind === "absolute" && i.operand.value === 0xd012,
        ),
      )!;
      expect(readPair).toBeDefined();
      expect(readPair.inputPairs.size).toBe(0);
      expect(pairs.some((pair) => pair.uncorrelated)).toBe(true);
      expect(proveRouteAdmission(direct, other)).toBeUndefined();
    },
  );

  it("should admit paired interrupt-shared input but make an unpaired occurrence opaque", () => {
    const direct = interruptShared(branching("choice != 0", 2, "", true));
    const other = faster(direct, false);
    expect(deriveProgramPathCycles(direct)[0]?.cycles.kind).toBe("range");
    const left = collectRouteSegments(direct);
    const right = collectRouteSegments(other);
    expect(left).toBeDefined();
    expect(right).toBeDefined();
    const pairs = pairSlices(left!, right!, { remaining: 200_000 });
    expect(pairs).toBeDefined();
    expect(
      pairs
        ?.filter((pair) => pair.uncorrelated)
        .map((pair) => ({
          source: pair.baseline.segment.source?.id,
          reads: [...pair.inputReads].map((i) => ({
            opcode: i.opcode,
            operand: i.operand,
            source: i.source,
          })),
          paired: pair.inputPairs.size,
        })),
    ).toEqual([]);
    expect(proveRouteAdmission(direct, other)?.paths[0]?.maxDelta).toBeLessThan(0);
    const data = direct.data.find((data) => data.sourceName === "Game.choice")!;
    const candidate = {
      ...other,
      functions: other.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions: block.instructions.map((i) =>
            i.opcode === "lda" && i.operand?.kind === "label" && i.operand.label === data.id
              ? { ...i, source: { ...i.source!, start: i.source!.start + 1 } }
              : i,
          ),
        })),
      })),
    };
    expect(proveRouteAdmission(direct, candidate)).toBeUndefined();
  });
});
