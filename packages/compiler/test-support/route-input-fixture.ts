import { effectFixture } from "./size-observer-effects-fixture.js";
import { layoutC64Program } from "../src/layout/c64-layout.js";
import type { MachineInstruction, MachineProgram } from "../src/machine/machine-types.js";
import { pairSlices } from "../src/services/route-admission.js";
import { collectRouteSegments } from "../src/services/route-segments.js";
import { selectTargetProfile } from "../src/target/profile.js";
import { machineInstruction } from "../src/machine/lower-control.js";
import { bindingIdentityKey } from "../src/frontend/semantic-types.js";
import { findMachineProgramDefect } from "../src/machine/bind.js";

/** Lower a real checked program with retained source and ABI correspondence. */
export function routeProgram(source: string): MachineProgram {
  return effectFixture(source, "none", false, "original").candidate.shared.layout.program;
}

/** Recompute actual placement after a controlled instruction or data change. */
export function routeLayout(program: MachineProgram): MachineProgram {
  const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (selected.kind !== "complete") throw new Error("Missing route fixture target");
  // Final layout can remove a jump between functions. Restore that explicit
  // transfer before changing bytes, so each function can be laid out afresh.
  const functions = program.functions.map((fn) => ({
    ...fn,
    blocks: fn.blocks.map((block) =>
      block.terminator.kind !== "fallthrough" ||
      fn.blocks.some(
        (own) =>
          own.label === (block.terminator.kind === "fallthrough" ? block.terminator.target : ""),
      )
        ? block
        : {
            ...block,
            terminator: {
              kind: "jump" as const,
              opcode: "jmp" as const,
              target: block.terminator.target,
              cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
              continuation: true as const,
            },
          },
    ),
  }));
  const result = layoutC64Program({
    program: { ...program, functions },
    certificate: program.cycleStorage!,
    profile: selected.profile,
  });
  if (result.kind !== "complete")
    throw new Error(
      "Route fixture placement: " +
        result.reason +
        "; " +
        (findMachineProgramDefect(program)?.reason ?? "no instruction defect"),
    );
  return result.program;
}

/** Apply one physical instruction mutation without replacing source associations. */
export function routeInstructions(
  program: MachineProgram,
  change: (instruction: MachineInstruction) => readonly MachineInstruction[],
): MachineProgram {
  return routeLayout({
    ...program,
    functions: program.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.flatMap(change),
      })),
    })),
  });
}

/** Add exactly one duplicate occurrence of an existing device read. */
export function routeDuplicateInput(program: MachineProgram, address: number): MachineProgram {
  const read = program.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
    .find(
      (instruction) =>
        instruction.opcode === "lda" &&
        instruction.operand?.kind === "absolute" &&
        instruction.operand.value === address,
    );
  if (read === undefined) throw new Error("Missing device read in route fixture");
  return routeInstructions(program, (instruction) =>
    instruction === read ? [read, read] : [instruction],
  );
}

/** Keep all addresses except the selected source data object's placement. */
export function routeMoveData(
  program: MachineProgram,
  name: string,
  address: number,
): MachineProgram {
  return routeLayout({
    ...program,
    data: program.data.map((data) =>
      data.sourceName !== name
        ? data
        : {
            ...data,
            placement: { at: address, align: 1, noCross: null, region: null },
          },
    ),
  });
}

/** Pair the actual final constructions and expose their closed input facts. */
export function routePair(baseline: MachineProgram, candidate: MachineProgram) {
  const left = collectRouteSegments(baseline);
  const right = collectRouteSegments(candidate);
  if (left === undefined || right === undefined) throw new Error("Missing fixture correspondence");
  return { left, right, pairs: pairSlices(left, right, { remaining: 200_000 }) };
}

/** Distinct arms prevent an unpaired decision's independent envelope from passing as a tie. */
export function routeBranchSource(
  declarations: string,
  condition: string,
  setup = "",
  helper = "",
): string {
  return `module Game;
${declarations}
${helper}
function main(): void {
  asm_sei(); ${setup}
  if (${condition}) { asm_nop(); asm_nop(); poke($C200, 1); }
  else { ${"asm_nop();".repeat(10)} poke($C200, 2); }
}`;
}

/** Project a real IRQ writer onto a fixture's source byte; no emulator or installed IRQ is implied. */
export function routeIRQShared(program: MachineProgram, name: string): MachineProgram {
  const original = routeProgram(`module Game;
let choice: byte = 0;
import { setIRQ, restoreIRQ } from c64.system;
interrupt function onIRQ(): void { choice = 1; }
function main(): void { setIRQ(&onIRQ); restoreIRQ(); }`);
  const writer = original.functions.find((fn) => fn.executionContext?.domain === "irq")!;
  const data = program.data.find((item) => item.sourceName === name)!;
  const originalData = original.data.find((item) => item.sourceName === "Game.choice")!;
  const block = writer.blocks.find((item) =>
    item.instructions.some(
      (i) =>
        i.opcode === "sta" && i.operand?.kind === "label" && i.operand.label === originalData.id,
    ),
  )!;
  const source = original.cycleSource!.semantic.functions.find(
    (fn) => bindingIdentityKey(fn.id) === bindingIdentityKey(writer.sourceFunction!),
  )!.blocks[0]!;
  const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (selected.kind !== "complete") throw new Error("Missing IRQ fixture target");
  return routeLayout({
    ...program,
    functions: [
      ...program.functions,
      {
        ...writer,
        blocks: [
          {
            ...block,
            instructions: [
              machineInstruction(selected.profile.cpu, "lda", "immediate", {
                kind: "immediate",
                value: 1,
              }),
              machineInstruction(selected.profile.cpu, "sta", "absolute", {
                kind: "label",
                label: data.id,
              }),
            ],
            terminator: { kind: "return", opcode: "rts" },
          },
        ],
        cycleBlocks: [[source, [block.label]]],
      },
    ],
  });
}
