import { describe, expect, it } from "vitest";

import { buildProfileSource, profileRecord, profileRecords } from "../rd05/profile-fixture.js";
import {
  libraryBytes,
  libraryEntry,
  libraryFunctionBytes,
  libraryGlobalAddress,
} from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const ANSWER = "let answer: byte = 0;";
const SOURCE = `module Game;
${ANSWER}
function work(): void {
  for (let i: word = 0; i < 4; i += 1) {
    answer += byte(i);
  }
}
function main(): void { work(); }
`;

/** Official 6502 instruction widths by opcode nibble; a dot marks an unofficial opcode. */
const WIDTHS = [
  "12.. .22. 121. .33.",
  "22.. .22. 13.. .33.",
  "32.. 222. 121. 333.",
  "22.. .22. 13.. .33.",
  "12.. .22. 121. 333.",
  "22.. .22. 13.. .33.",
  "12.. .22. 121. 333.",
  "22.. .22. 13.. .33.",
  ".2.. 222. 1.1. 333.",
  "22.. 222. 131. .3..",
  "222. 222. 121. 333.",
  "22.. 222. 131. 333.",
  "22.. 222. 121. 333.",
  "22.. .22. 13.. .33.",
  "22.. 222. 121. 333.",
  "22.. .22. 13.. .33.",
]
  .join("")
  .replaceAll(" ", "");

/** Decode on instruction boundaries so an address or branch operand cannot count as a store. */
function instructions(bytes: readonly number[]): number[][] {
  const decoded: number[][] = [];
  for (let offset = 0; offset < bytes.length; ) {
    const opcode = bytes[offset]!;
    const width = Number(WIDTHS[opcode]);
    if (!Number.isInteger(width) || offset + width > bytes.length)
      throw new Error(`Invalid 6502 instruction $${opcode.toString(16)} at work+${offset}`);
    decoded.push(bytes.slice(offset, offset + width));
    offset += width;
  }
  return decoded;
}

/** All STA/STX/STY forms, plus PHA, which could snapshot the counter through the accumulator. */
const REGISTER_STORES = new Set([
  0x48, 0x81, 0x84, 0x85, 0x86, 0x8c, 0x8d, 0x8e, 0x91, 0x94, 0x95, 0x96, 0x99, 0x9d,
]);

describe("Byte addition from a register-held loop counter", () => {
  it("uses the selected counter directly and closes without a function frame", async () => {
    const artifacts = await buildProfileSource(SOURCE, PROFILE, "size");
    const answer = libraryGlobalAddress(artifacts, SOURCE, ANSWER, 1, "src/game.blend");
    const work = "src/game.blend::Game.work";
    const bytes = libraryFunctionBytes(artifacts, work);
    const code = instructions(bytes);
    const stores = code.flatMap(([opcode], index) =>
      opcode !== undefined && REGISTER_STORES.has(opcode) ? [index] : [],
    );
    expect(stores).not.toHaveLength(0);

    // Both memory-addressing forms can access a zero-page answer; only absolute can access high RAM.
    const operand = [answer & 0xff, answer >> 8];
    const legalAdc = [[0x6d, ...operand], ...(answer < 0x100 ? [[0x65, answer]] : [])];
    const legalSta = [[0x8d, ...operand], ...(answer < 0x100 ? [[0x85, answer]] : [])];
    for (const index of stores) {
      const transfer = code[index - 2];
      expect([[0x8a], [0x98]], "transfer the held ordinal to A").toContainEqual(transfer);
      const usesX = transfer?.[0] === 0x8a;
      expect(index - 4, "counter initialization starts at the assembled work entry").toBe(0);
      expect(libraryBytes(artifacts, libraryEntry(artifacts, work), bytes.length)).toEqual(bytes);
      expect(code[index - 4], "initialize the selected counter to zero").toEqual([
        usesX ? 0xa2 : 0xa0,
        0,
      ]);
      expect(code[index - 3], "clear carry before entering the loop").toEqual([0x18]);
      expect(legalAdc, "read answer with ADC").toContainEqual(code[index - 1]);
      expect(legalSta, "store the result directly in answer").toContainEqual(code[index]);
      expect(code[index + 1], "increment the selected counter").toEqual([usesX ? 0xe8 : 0xc8]);
      expect(code[index + 2], "compare the selected counter with four").toEqual([
        usesX ? 0xe0 : 0xc0,
        4,
      ]);
      const branch = code[index + 3];
      expect(branch?.[0], "repeat while the selected counter is below four").toBe(0x90);
      const displacement = branch![1]!;
      const signedDisplacement = displacement < 0x80 ? displacement : displacement - 0x100;

      // The branch measures from the byte after BCC, so include BCC in the distance to the transfer.
      const loopBytes = code
        .slice(index - 2, index + 4)
        .reduce((length, instruction) => length + instruction.length, 0);
      expect(signedDisplacement, "branch back to the transfer, bypassing CLC").toBe(-loopBytes);
    }

    expect(artifacts.memory).toMatchObject({ profileId: PROFILE, acmeReconciled: true });
    expect(profileRecords(artifacts.memory.intervals).filter(({ kind }) => kind === "sfa")).toEqual(
      [],
    );
  });

  it("admits a compact candidate under either index-register policy", async () => {
    const { costs } = await buildProfileSource(SOURCE, PROFILE, "size");
    const decisions = profileRecords(costs.decisions).filter(
      ({ id }) => id === "size.whole-program",
    );
    expect(decisions).toHaveLength(1);
    const candidates = profileRecords(decisions[0]!.candidates);
    for (const policy of ["x-first", "y-first"]) {
      const compact = candidates.filter(
        ({ id }) => typeof id === "string" && id.endsWith(`:${policy}:compact-unrolled`),
      );
      expect(
        compact.map(({ feasibility }) => profileRecord(feasibility).kind),
        policy,
      ).toContain("feasible");
    }
  });
});
