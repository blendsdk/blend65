import { expect, it } from "vitest";
import {
  routeProgram,
  routePair,
  routeBranchSource,
  routeInstructions,
} from "../../test-support/route-input-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { selectTargetProfile } from "../target/profile.js";

it("should count an entry value when only one incoming arm writes the byte", () => {
  const direct = routeProgram(
    routeBranchSource(
      "place(at: $C100) let choice: byte;",
      "choice != 0",
      "if (peek($D012) != 0) { choice = 7; }",
    ),
  );
  const paired = routePair(direct, direct);
  const read = [...paired.left.inputs.reads].find(
    ([instruction, input]) => instruction.opcode === "lda" && input.address === 0xc100,
  )!;
  expect(read).toBeDefined();
  expect(read[1]).toMatchObject({ entry: true, earlierWrite: true });
  const decision = paired.pairs?.find((pair) => pair.baseline.instructions.includes(read[0]));
  expect(decision?.inputPairs.has(read[0])).toBe(false);
  expect(decision?.uncorrelated).toBe(true);
});

it("should keep an unresolved indirect ordinary-RAM read unpaired under the fallback", () => {
  const program = routeProgram(routeBranchSource("", "peek($C100) != 0", "poke(peekw($C110), 1);"));
  const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (selected.kind !== "complete") throw new Error("Missing indirect fixture target");
  const request = program.certifiedStorage!.find(
    (item) => item.storageClass === "pointer" && item.bytes === 2,
  )!;
  expect(request).toBeDefined();
  const pointer = program.cycleStorage!.homes.find((item) => item.requestId === request.id)!;
  const condition = program.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
    .find(
      (instruction) =>
        instruction.opcode === "lda" &&
        instruction.operand?.kind === "absolute" &&
        instruction.operand.value === 0xc100,
    )!;
  expect(condition).toBeDefined();
  const direct = routeInstructions(program, (instruction) =>
    instruction !== condition
      ? [instruction]
      : [
          {
            ...machineInstruction(selected.profile.cpu, "lda", "indirect-indexed-y", {
              kind: "absolute",
              value: pointer.address,
            }),
            source: condition.source,
          },
        ],
  );
  const paired = routePair(direct, direct);
  const read = [...paired.left.inputs.reads].find(
    ([instruction, input]) =>
      instruction.mode === "indirect-indexed-y" && input.address === undefined,
  )!;
  expect(read).toBeDefined();
  expect(read[1].entry).toBe(true);
  expect(
    paired.pairs?.some((pair) => pair.inputReads.has(read[0]) && !pair.inputPairs.has(read[0])),
  ).toBe(true);
  expect(paired.pairs?.some((pair) => pair.uncorrelated)).toBe(true);
});

it("should count an overlaid home as an input even after a dominating write", () => {
  const program = routeProgram(
    routeBranchSource("", "value != 0", "let value: byte = peek($D012);"),
  );
  const request = program.certifiedStorage!.find((item) => item.storageClass === "local")!;
  const home = program.cycleStorage!.homes.find((item) => item.requestId === request.id)!;
  const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (selected.kind !== "complete") throw new Error("Missing overlay fixture target");
  const withReload = routeInstructions(program, (instruction) =>
    instruction.opcode === "sta" &&
    instruction.operand?.kind === "absolute" &&
    instruction.operand.value === home.address
      ? [
          instruction,
          {
            ...machineInstruction(selected.profile.cpu, "lda", "absolute", {
              kind: "absolute",
              value: home.address,
            }),
            source: instruction.source,
          },
        ]
      : [instruction],
  );
  const direct = {
    ...withReload,
    cycleStorage: {
      ...withReload.cycleStorage!,
      homes: [...withReload.cycleStorage!.homes, { ...home, requestId: "another-source-variable" }],
    },
  };
  const paired = routePair(direct, direct);
  const read = [...paired.left.inputs.reads].find(
    ([instruction, input]) => instruction.opcode === "lda" && input.address === home.address,
  )!;
  expect(read).toBeDefined();
  expect(paired.left.inputs.initialized.has(read[0])).toBe(true);
  expect(read[1]).toMatchObject({ entry: true, earlierWrite: true });
  expect(
    paired.pairs?.some(
      (pair) => pair.inputReads.has(read[0]) && !pair.inputPairs.has(read[0]) && pair.uncorrelated,
    ),
  ).toBe(true);
});
