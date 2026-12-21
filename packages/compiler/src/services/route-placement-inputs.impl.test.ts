import { expect, it } from "vitest";
import {
  routeProgram,
  routeLayout,
  routeMoveData,
  routePair,
  routeBranchSource,
} from "../../test-support/route-input-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { selectTargetProfile } from "../target/profile.js";
import { routeInstructionIdentity } from "./route-segments.js";

it.each([
  [0x3100, true],
  [0x31f8, false],
] as const)("should compare a relocated low address byte numerically at %i", (address, opaque) => {
  const raw = routeProgram(routeBranchSource("let buf: byte[8];", "lo(&buf) != 0"));
  const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (selected.kind !== "complete") throw new Error("Missing target");
  const buf = raw.data.find((item) => item.sourceName === "Game.buf")!;
  const branch = raw.functions[0]!.blocks.find((block) => block.terminator.kind === "branch")!;
  const original = branch.instructions.find(
    (instruction) =>
      instruction.operand?.kind === "label" && instruction.operand.addressByte === "low",
  )!;
  expect(original).toBeDefined();
  const program = routeLayout({
    ...raw,
    functions: raw.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) =>
        block !== branch
          ? block
          : {
              ...block,
              instructions: [
                {
                  ...machineInstruction(selected.profile.cpu, "lda", "immediate", {
                    kind: "label",
                    label: buf.id,
                    addressByte: "low",
                  }),
                  source: original.source,
                },
                machineInstruction(selected.profile.cpu, "cmp", "immediate", {
                  kind: "immediate",
                  value: 0,
                }),
              ],
            },
      ),
    })),
  });
  const direct = routeMoveData(program, "Game.buf", 0x30f8);
  const candidate = routeMoveData(program, "Game.buf", address);
  const paired = routePair(direct, candidate);
  expect(paired.pairs).toBeDefined();
  expect(paired.pairs?.some((pair) => pair.edges.length === 2 && pair.uncorrelated)).toBe(opaque);
  const low = direct.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
    .find(
      (instruction) =>
        instruction.operand?.kind === "label" && instruction.operand.addressByte === "low",
    )!;
  const other = candidate.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
    .find(
      (instruction) =>
        instruction.operand?.kind === "label" && instruction.operand.addressByte === "low",
    )!;
  const leftIdentity = routeInstructionIdentity(low, paired.left);
  const rightIdentity = routeInstructionIdentity(other, paired.right);
  if (opaque) expect(leftIdentity).not.toBe(rightIdentity);
  else expect(leftIdentity).toBe(rightIdentity);
});

it("should not treat a relocated address through a pointer increment as an identical internal decision", () => {
  const program = routeProgram(`module Game;
let buf: byte[8]; let ptr: byte = 0; let seed: byte = 2; let answer: byte = 0;
function main(): void { poke($C201, lo(&buf)); poke($C202, lo(&ptr)); answer = 1 << seed; }`);
  const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (selected.kind !== "complete") throw new Error("Missing target");
  const cpu = selected.profile.cpu;
  const buf = program.data.find((item) => item.sourceName === "Game.buf")!;
  const ptr = program.data.find((item) => item.sourceName === "Game.ptr")!;
  const branch = program.functions[0]!.blocks.find(
    (block) => block.terminator.kind === "branch" || block.terminator.kind === "long-branch",
  )!;
  expect(branch).toBeDefined();
  const shaped = routeLayout({
    ...program,
    functions: program.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) =>
        block !== branch
          ? block
          : {
              ...block,
              instructions: [
                ...block.instructions,
                machineInstruction(cpu, "lda", "immediate", {
                  kind: "label",
                  label: buf.id,
                  addressByte: "low",
                }),
                machineInstruction(cpu, "sta", "absolute", { kind: "label", label: ptr.id }),
                machineInstruction(cpu, "inc", "absolute", { kind: "label", label: ptr.id }),
              ],
              terminator:
                block.terminator.kind === "branch"
                  ? { ...block.terminator, opcode: "bne", uses: { registers: [], flags: ["z"] } }
                  : block.terminator,
            },
      ),
    })),
  });
  const direct = routeMoveData(shaped, "Game.buf", 0x30f8);
  const candidate = routeMoveData(shaped, "Game.buf", 0x3100);
  const paired = routePair(direct, candidate);
  expect(
    paired.pairs === undefined ||
      paired.pairs.some(
        (pair) =>
          pair.baseline.blocks.some((block) => block.label === branch.label) && pair.uncorrelated,
      ),
  ).toBe(true);
  const left = direct.functions[0]!.blocks.find(
    (block) => block.label === branch.label,
  )!.instructions.at(-3)!;
  const right = candidate.functions[0]!.blocks.find(
    (block) => block.label === branch.label,
  )!.instructions.at(-3)!;
  expect(routeInstructionIdentity(left, paired.left)).not.toBe(
    routeInstructionIdentity(right, paired.right),
  );
});
