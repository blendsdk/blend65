import { expect, it } from "vitest";
import {
  routeProgram,
  routeInstructions,
  routePair,
  routeBranchSource,
  routeDuplicateInput,
} from "../../test-support/route-input-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { selectTargetProfile } from "../target/profile.js";
import { equivalentInputs } from "./route-input-equivalence.js";
import { routeCertifiedRead } from "./route-memory.js";
import { proveRouteAdmission } from "./route-admission.js";

it("should refuse a certified local index written from an unpaired read", () => {
  const program = routeProgram(`module Game;
let table: byte[8] = [1,2,3,4,5,6,7,8];
function main(): void {
  let index: byte = 0;
  if (peek($DC00) != 0) { index = peek($D012); } else { index = 1; }
  poke($C200, table[index]);
}`);
  const request = program.certifiedStorage!.find((item) => item.storageClass === "local")!;
  const home = program.cycleStorage!.homes.find((item) => item.requestId === request.id)!;
  const table = program.data.find((item) => item.sourceName === "Game.table")!;
  const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (selected.kind !== "complete") throw new Error("Missing target");
  const reload = program.functions[0]!.blocks.flatMap((block) => block.instructions).find(
    (instruction) =>
      ["lda", "ldx", "ldy"].includes(instruction.opcode) &&
      instruction.operand?.kind === "absolute" &&
      instruction.operand.value === home.address,
  )!;
  expect(reload).toBeDefined();
  const direct = routeInstructions(program, (instruction) =>
    instruction !== reload
      ? [instruction]
      : [
          {
            ...machineInstruction(selected.profile.cpu, "ldx", "absolute", {
              kind: "absolute",
              value: home.address,
            }),
            source: reload.source,
          },
          {
            ...machineInstruction(selected.profile.cpu, "lda", "absolute-x", {
              kind: "label",
              label: table.id,
            }),
            source: reload.source,
          },
        ],
  );
  const paired = routePair(direct, routeDuplicateInput(direct, 0xd012));
  const pair = paired.pairs?.find((part) =>
    part.candidate.instructions.some(
      (instruction) =>
        instruction.mode === "absolute-x" &&
        instruction.operand?.kind === "label" &&
        instruction.operand.label === table.id,
    ),
  )!;
  expect(pair).toBeDefined();
  const position = pair.candidate.instructions.findIndex(
    (instruction) => instruction.mode === "absolute-x",
  );
  const read = pair.candidate.instructions[position - 1]!;
  expect(
    routeCertifiedRead(read, paired.right.program, paired.right.inputs.initialized.has(read)),
  ).toBe(true);
  expect(
    equivalentInputs(pair, position, ["r:x"], paired.left, paired.right, { remaining: 200_000 }),
  ).toBe(false);
});

it("should retain admission when an unpaired value ends only in save bytes", () => {
  const direct = routeProgram(
    routeBranchSource(
      "let saved: byte = 0; let choice: byte = 0;",
      "choice != 0",
      "saved = peek($D012);",
    ),
  );
  const changed = routeDuplicateInput(direct, 0xd012);
  const candidate = routeInstructions(changed, (instruction) =>
    instruction.opcode === "nop" ? [] : [instruction],
  );
  const paired = routePair(direct, candidate);
  expect(paired.pairs).toBeDefined();
  expect(
    paired.pairs?.filter((pair) => pair.edges.length === 2).every((pair) => !pair.uncorrelated),
  ).toBe(true);
  const proof = proveRouteAdmission(direct, candidate);
  expect(proof).toBeDefined();
  expect(proof?.paths.every((path) => path.maxDelta <= 0)).toBe(true);
});
