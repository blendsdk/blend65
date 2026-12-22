import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { loopBodyDisjoint } from "./entry-loop-memory.js";
import { guardedLoopWrites } from "./entry-loop-write-proofs.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";
import { changeLoopBlock } from "../../test-support/entry-loop-control-fixture.js";
import { closedExecutionContext } from "./entry-execution-context.js";

/** Move only the staged addend, keeping code, counter and final object in unbanked RAM. */
function fixture(temporary: number, port: number) {
  const input = effectFixture(
    `module Game;
struct Pixel { value: byte; }
place(at:$4000) let pixels:Pixel[8000];
function main():void { poke($01,$36); for(let i:word=0;i<8000;i+=1) { pixels[i]={value:0}; } }`,
    "none",
    false,
  );
  const original = input.reference.shared.layout.program;
  const fact = original.cycleLoops![0]!;
  const fn = original.functions.find((candidate) => candidate.sourceFunction === fact.function.id)!;
  const labels = (id: string) => fn.cycleBlocks?.find(([source]) => source.id === id)?.[1] ?? [id];
  const body = fn.blocks.find((block) => block.label === labels(fact.body.id)[0])!;
  const old = body.instructions[5]?.operand;
  const counter = fn.blocks.find((block) => block.label === labels(fact.header.id)[0])!
    .instructions[0]!.operand;
  if (old?.kind !== "absolute" || counter?.kind !== "absolute")
    throw new Error("Expected real staged and counter homes");
  expect(counter.value).toBeLessThan(0xa000);
  const moved = changeLoopBlock(original, body.label, (block) => ({
    ...block,
    instructions: block.instructions.map((i) =>
      i.operand?.kind === "absolute" &&
      (i.operand.value === old.value || i.operand.value === old.value + 1)
        ? { ...i, operand: { ...i.operand, value: temporary + i.operand.value - old.value } }
        : i,
    ),
  }));
  const program = changeLoopBlock(moved, labels(fact.preheader.id).at(-1)!, (block) => ({
    ...block,
    instructions: block.instructions.map((i) =>
      i.opcode === "lda" && i.operand?.kind === "immediate" && i.operand.value === 0x36
        ? machineInstruction(input.checked.profile.cpu, "lda", "immediate", {
            kind: "immediate",
            value: port,
          })
        : i,
    ),
  }));
  const blocks = new Map(
    [program.startup, ...program.functions].flatMap((owner) =>
      owner.blocks.map((block) => [block.label, block] as const),
    ),
  );
  return { program, blocks, body: body.label, low: counter.value, cpu: input.checked.profile.cpu };
}

it.each([0xa000, 0x9fff])(
  "should require RAM visibility for both staged addend bytes at %i",
  (temporary) => {
    const exposed = fixture(temporary, 0x37);
    const normal = fixture(temporary, 0x36);
    expect(deriveEntryPathCycles(exposed.program)).toEqual({ kind: "unknown" });
    expect(deriveEntryPathCycles(normal.program).kind).toBe("exact");
  },
);

it.each([undefined, 7, 6])(
  "should use mapping %s for local and shared banked-pointer envelopes",
  (mapping) => {
    const f = fixture(0xa000, mapping === 7 ? 0x37 : 0x36);
    expect(
      loopBodyDisjoint(
        new Set([f.body]),
        f.blocks,
        f.program,
        f.low,
        2,
        8000,
        [],
        undefined,
        mapping,
      ),
    ).toBe(mapping === 6);
    let remaining = 2_000_000;
    const guarded = guardedLoopWrites(
      f.program,
      f.blocks,
      (amount) => (remaining -= amount) >= 0,
      mapping,
    );
    expect(guarded?.writes.size).toBe(mapping === 6 ? 1 : 0);
  },
);

it("should keep ordinary unbanked pointer formation known with BASIC exposed", () => {
  const f = fixture(0xc200, 0x37);
  expect(deriveEntryPathCycles(f.program).kind).toBe("exact");
});

it("should not expose provisional envelopes when an omitted body rewrites the CPU port", () => {
  const f = fixture(0xa000, 0x36);
  const changed = changeLoopBlock(f.program, f.body, (block) => ({
    ...block,
    instructions: [
      machineInstruction(f.cpu, "lda", "immediate", { kind: "immediate", value: 0x37 }),
      machineInstruction(f.cpu, "sta", "zero-page", { kind: "absolute", value: 1 }),
      ...block.instructions,
    ],
  }));
  expect(closedExecutionContext(changed)).toBeNull();
  expect(deriveEntryPathCycles(changed)).toEqual({ kind: "unknown" });
});
