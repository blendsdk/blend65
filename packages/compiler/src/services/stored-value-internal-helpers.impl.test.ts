import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { storedTransferLabel } from "../machine/control-walk.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineProgram } from "../machine/machine-types.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { guardedLoopWrites } from "./entry-loop-write-proofs.js";

/** Force a real runtime word-arithmetic routine inside main's emitted body. */
function placed(operator = "/"): MachineProgram {
  return effectFixture(
    `module Game;
place(at: $4000) let pixels: byte[64];
let lane: byte = 1;
let left: word = 300;
let right: word = 7;
let answer: word = 0;
function main(): void {
  asm_sei();
  left = peekw($C100);
  right = word(peek($C102) | 1);
  answer = left ${operator} right;
  pixels[lane] = 9;
}`,
    "none",
    false,
  ).reference.shared.layout.program;
}

/** Identify the actual same-body JSR target, not a separately callable function. */
function internalRoutine(program: MachineProgram) {
  const fn = program.functions.find((body) => body.sourceName === "Game.main");
  expect(fn).toBeDefined();
  const targets = fn!.blocks.flatMap((block) =>
    block.instructions.filter((i) => i.opcode === "jsr").map(storedTransferLabel),
  );
  const block = fn!.blocks.find((block) => targets.includes(block.label));
  expect(block).toBeDefined();
  expect(block).not.toBe(fn!.blocks[0]);
  return { fn: fn!, block: block! };
}

/** Query only the indexed pixel write using the complete real writer inventory. */
function range(program: MachineProgram) {
  const store = program.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
    .find((i) => i.storeLabel?.place?.path.some((part) => part.kind === "index"));
  expect(store).toBeDefined();
  const blocks = new Map(
    [program.startup, ...program.functions].flatMap((fn) =>
      fn.blocks.map((block) => [block.label, block] as const),
    ),
  );
  let work = 0;
  return guardedLoopWrites(program, blocks, (amount) => (work += amount) <= 2_000_000)?.writes.get(
    store!,
  );
}

describe("stored values across in-body arithmetic routines", () => {
  it.each(["/", "*"])(
    "should preserve program-owned data across an in-body arithmetic %s",
    (op) => {
      const program = placed(op);
      internalRoutine(program);
      expect(range(program)).toBeDefined();
    },
  );

  it("should include an unbounded writer in the in-body arithmetic routine", () => {
    const program = placed();
    const { fn, block } = internalRoutine(program);
    expect(range(program)).toBeDefined();
    const lane = program.data.find((data) => data.sourceName === "Game.lane");
    const address = program.cycleData?.find(([id]) => id === lane?.id)?.[1];
    expect(address).toBeDefined();
    const changed = {
      ...program,
      functions: program.functions.map((body) =>
        body !== fn
          ? body
          : {
              ...body,
              blocks: body.blocks.map((actual) =>
                actual !== block
                  ? actual
                  : {
                      ...actual,
                      instructions: [
                        machineInstruction(
                          NMOS_6510,
                          "lda",
                          "absolute",
                          { kind: "absolute", value: 0xc103 },
                          [
                            {
                              kind: "read",
                              address: { kind: "absolute", value: 0xc103 },
                              width: 1,
                              volatile: true,
                              order: 0,
                            },
                          ],
                        ),
                        machineInstruction(NMOS_6510, "sta", "absolute", {
                          kind: "absolute",
                          value: address!,
                        }),
                        ...actual.instructions,
                      ],
                    },
              ),
            },
      ),
    };
    expect(range(changed)).toBeUndefined();
  });

  it("should lose binary knowledge if an in-body arithmetic routine leaves decimal mode set", () => {
    const program = placed("*");
    const { fn, block } = internalRoutine(program);
    expect(range(program)).toBeDefined();
    const changed = {
      ...program,
      functions: program.functions.map((body) =>
        body !== fn
          ? body
          : {
              ...body,
              blocks: body.blocks.map((actual) =>
                actual !== block
                  ? actual
                  : {
                      ...actual,
                      instructions: [
                        ...actual.instructions,
                        machineInstruction(NMOS_6510, "sed", "implied", null),
                      ],
                    },
              ),
            },
      ),
    };
    expect(range(changed)).toBeUndefined();
  });
});
