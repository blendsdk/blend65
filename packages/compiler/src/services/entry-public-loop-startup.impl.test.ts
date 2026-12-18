import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "../machine/machine-types.js";
import { machineInstruction } from "../machine/lower-control.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";
import { guardedLoopWrites } from "./entry-loop-write-proofs.js";
import { closedLoopInterrupts, loopMemoryMapping } from "./entry-loop-environment.js";

/** Lower both loops and actual startup, without filesystem or specification-test helpers. */
function fixture(mode: "none" | "size") {
  const input = effectFixture(
    `module Game;
place(at: $4000) let pixels: byte[8000];
let color: byte;
function fill(): void {
  for(let offset:word=0; offset<8000; offset+=1) {
    color=0;
    pixels[offset]=color;
  }
  for(let row:word=0; row<8000; row+=320) { pixels[row]=7; }
}
function main(): void { asm_sei(); fill(); }`,
    mode,
    false,
    mode === "size" ? "original" : undefined,
  );
  const program =
    mode === "size" ? input.candidate.shared.layout.program : input.reference.shared.layout.program;
  const fact = program.cycleLoops?.[1];
  if (!fact) throw new Error("Expected both independently derived counted regions");
  const worker = program.functions.find((fn) => fn.sourceFunction === fact.function.id);
  const labels = worker?.cycleBlocks?.find(([source]) => source.id === fact.header.id)?.[1];
  const header = worker?.blocks.find((block) => block.label === labels?.[0]);
  if (!header || !worker) throw new Error("Expected the second physical guard");
  const low = header.instructions[0]?.operand;
  if (low?.kind !== "absolute") throw new Error("Expected the materialized word counter");
  const body = worker.cycleBlocks?.find(([source]) => source.id === fact.body.id)?.[1]?.[0];
  if (!body) throw new Error("Expected the second guarded body");
  return { input, program, worker, header, body, low: low.value };
}

it.each(["none", "size"] as const)(
  "should price a public-style word-loop worker with real startup in %s",
  (mode) => {
    const { input, program } = fixture(mode);
    const blocks = new Map<string, MachineBlock>();
    for (const fn of [program.startup, ...program.functions]) {
      for (const block of fn.blocks) blocks.set(block.label, block);
      if (fn.blocks[0]) blocks.set(fn.id, fn.blocks[0]);
    }
    let remaining = 2_000_000;
    const charge = (amount: number) => (remaining -= amount) >= 0;
    const guarded = guardedLoopWrites(program, blocks, charge);
    expect(guarded?.writes.size).toBe(2);
    expect(loopMemoryMapping(program, new Set(), charge, guarded?.writes)).toBe(6);
    expect(closedLoopInterrupts(input.checked.program, program, charge, guarded?.writes)).toBe(
      true,
    );
    expect(program.startup.blocks.length).toBeGreaterThan(0);
    expect(deriveEntryPathCycles(program).kind).toBe("exact");
    expect(remaining).toBeGreaterThan(0);
  },
);

it.each(
  (["none", "size"] as const).flatMap((mode) =>
    (
      [
        "changed bound",
        "counter alias",
        "pointer mismatch",
        "unguarded entry",
        "guard code write",
      ] as const
    ).map((fault) => ({ mode, fault })),
  ),
)("should reject $fault in another object-writing loop in $mode", ({ mode, fault }) => {
  const { input, program, worker, header, body, low } = fixture(mode);
  let changed = false;
  const replace = (block: MachineBlock): MachineBlock => {
    if (fault === "changed bound" && block === header)
      return {
        ...block,
        instructions: block.instructions.map((i) =>
          i.opcode === "cmp" ? { ...i, operand: { kind: "immediate", value: 65 } } : i,
        ),
      };
    if (!block.label.startsWith(body)) return block;
    return {
      ...block,
      instructions: block.instructions.map((i) => {
        if (changed) return i;
        if (
          fault === "counter alias" &&
          i.opcode === "lda" &&
          i.mode === "absolute" &&
          i.operand?.kind === "absolute" &&
          i.operand.value === low
        ) {
          changed = true;
          return machineInstruction(input.checked.profile.cpu, "inc", "absolute", i.operand);
        }
        if (
          fault === "pointer mismatch" &&
          i.operand?.kind === "label" &&
          i.operand.addressByte === "high"
        ) {
          changed = true;
          return { ...i, operand: { ...i.operand, offset: (i.operand.offset ?? 0) + 1 } };
        }
        return i;
      }),
    };
  };
  const foreign: MachineFunction = {
    id: "foreign",
    blocks: [
      {
        label: "foreign.entry",
        origin: 0xc800,
        instructions: [],
        terminator: {
          kind: "jump",
          opcode: "jmp",
          target: body,
          cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
        },
      },
    ],
  };
  const codeWriter: MachineFunction = {
    id: "code-writer",
    blocks: [
      {
        label: "code-writer.entry",
        origin: 0xc800,
        instructions: [
          machineInstruction(input.checked.profile.cpu, "sta", "absolute", {
            kind: "absolute",
            value: header.origin! + 1,
          }),
        ],
        terminator: {
          kind: "return",
          opcode: "rts",
          cost: { bytes: 1, minCycles: 6, maxCycles: 6 },
        },
      },
    ],
  };
  const target: MachineProgram = {
    ...program,
    functions: [
      ...program.functions.map((fn) =>
        fn === worker ? { ...fn, blocks: fn.blocks.map(replace) } : fn,
      ),
      ...(fault === "unguarded entry"
        ? [foreign]
        : fault === "guard code write"
          ? [codeWriter]
          : []),
    ],
  };
  if (fault === "counter alias" || fault === "pointer mismatch") expect(changed).toBe(true);
  const blocks = new Map(
    target.functions.flatMap((fn) => fn.blocks.map((block) => [block.label, block] as const)),
  );
  for (const block of target.startup.blocks) blocks.set(block.label, block);
  let remaining = 2_000_000;
  const guarded = guardedLoopWrites(target, blocks, (amount) => (remaining -= amount) >= 0);
  expect(guarded?.writes.size).toBe(fault === "guard code write" ? 2 : 1);
  expect(deriveEntryPathCycles(target)).toEqual({ kind: "unknown" });
});
