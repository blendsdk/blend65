import { beforeAll, describe, expect, it } from "vitest";
import { routineBody } from "../rd04/routine-reader.js";
import { buildProfileSource } from "../rd05/profile-fixture.js";
import { builtAs } from "../rd05/selection-evidence.js";

/** Keep the loop workload identical when switching the indexed read to an indexed write. */
function sourceWithAccess(access: string): string {
  return `module Game;
place(at: $3400) let answers: byte[80] = [; 0];
let input: byte = 4;
let stop: byte = 0;
let result: byte = 0;
let data: byte[256];

function touch(): void {
  stop += 1;
}

function main(): void {
  let sum: byte = 0;
  let count: byte = 0;
  for (let ordinal: word = 0; ordinal < 8; ordinal += 1) {
    answers[ordinal + 2] = byte(ordinal);
    sum += byte(ordinal);
    count += 1;
  }
  answers[0] = sum;
  answers[1] = count;
  let output: byte = 10;
  for (let column: word = 0; column < 8; column += 1) {
    for (let other: word = column + 1; other < 8; other += 1) {
      answers[output] = byte(column);
      output += 1;
      answers[output] = byte(other);
      output += 1;
    }
  }
  answers[66] = output;
  let index: byte = input >> 3;
  touch();
  ${access}
}
`;
}

/** A write to Y after the transfer would replace the retained index. */
function writesY(instruction: string): boolean {
  return /^(?:ldy|tay|iny|dey)(?:\s|$)/u.test(instruction);
}

describe.each([
  { access: "read", statement: "result = data[index];", opcode: "lda", maxPrgBytes: 1136 },
  { access: "write", statement: "data[index] = 42;", opcode: "sta", maxPrgBytes: 1135 },
])("loop selection with an indexed $access after a call", ({ statement, opcode, maxPrgBytes }) => {
  let artifacts: Awaited<ReturnType<typeof buildProfileSource>>;

  beforeAll(async () => {
    artifacts = await buildProfileSource(
      sourceWithAccess(statement),
      "c64-pal-prg-kernal-6581",
      "size",
    );
  });

  it("selects the full closed low-byte loop construction", () => {
    expect(artifacts.costs.decisions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          selectedCandidateId: expect.stringMatching(builtAs("closed:low-byte:full")),
        }),
      ]),
    );
  });

  it("fits within the serialized PRG byte ceiling, including the load address", () => {
    expect(artifacts.prg.length).toBeLessThanOrEqual(maxPrgBytes);
  });

  it("uses the Y index set before touch without reloading it after the call", () => {
    const body = routineBody(artifacts.assembly, "main");
    const call = body.findIndex((instruction) => /^jsr\s+b65_Game_touch_/u.test(instruction));
    expect(call, "Game.main calls Game.touch").toBeGreaterThanOrEqual(0);
    expect(body.slice(0, call).filter(writesY).at(-1)).toBe("tay");

    // The data access is the only indexed source operation after touch.
    const afterCall = body.slice(call + 1);
    const indexedAccess = new RegExp(`^${opcode}\\s+.+,\\s*y$`, "u");
    const use = afterCall.findIndex((instruction) => indexedAccess.test(instruction));
    expect(use, `expected an indexed ${opcode} using Y after touch`).toBeGreaterThanOrEqual(0);
    expect(afterCall.slice(0, use).filter(writesY)).toEqual([]);
  });
});
