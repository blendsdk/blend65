import { describe, expect, it } from "vitest";
import { buildProfileSource } from "../rd05/profile-fixture.js";
import {
  expectLibraryAccounting,
  libraryBytes,
  libraryEntry,
} from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const MARSHAL_BYTES = 16;
const RECEIVER_BYTES = 18;

/** The receiver saves the incoming status before observing either argument. */
const SOURCE = `
module Game;

function deliver(first: byte, second: byte): void {
  asm_php();
  poke($C122, peek($01F6));
  poke($C120, first);
  poke($C121, second);
  asm_plp();
}

function adjust(value: byte): byte {
  return value + 1;
}

function main(): void {
  deliver(adjust(byte(peek($C100))), byte(peek($C102)));
}
`;

/** Encode the low byte of a 6510 absolute operand first. */
function absolute(opcode: number, address: number): number[] {
  return [opcode, address & 0xff, address >>> 8];
}

describe("late argument delivery to a status-reading receiver", () => {
  it.each(["size", "speed", "balanced"] as const)(
    "%s keeps the second argument's N and Z live through entry PHP",
    async (optimization) => {
      const artifacts = await buildProfileSource(SOURCE, PROFILE, optimization);
      expectLibraryAccounting(artifacts);
      const main = libraryEntry(artifacts, "src/game.blend::Game.main");
      const deliver = libraryEntry(artifacts, "src/game.blend::Game.deliver");

      // Check the exact suffix of main, leaving the nested adjustment free to vary.
      const entry = deliver - main;
      expect(entry).toBeGreaterThan(MARSHAL_BYTES);
      const count = entry + RECEIVER_BYTES;
      const code = libraryBytes(artifacts, main, count);
      expect(code).toHaveLength(count);
      const marshal = code.slice(entry - MARSHAL_BYTES, entry);
      const receiver = code.slice(entry);

      // Read the second stage from its store and the first from its reload.
      const operands = new DataView(Uint8Array.from(marshal).buffer);
      const secondStage = operands.getUint16(4, true);
      const firstStage = operands.getUint16(7, true);
      expect(firstStage).not.toBe(secondStage);
      for (const stage of [firstStage, secondStage]) {
        const ordinaryRam =
          (stage >= 0x0200 && stage < 0xa000) || (stage >= 0xc000 && stage < 0xd000);
        expect(ordinaryRam).toBe(true);
        expect([0xc100, 0xc102, 0xc120, 0xc121, 0xc122]).not.toContain(stage);
        expect(stage < main || stage >= deliver + RECEIVER_BYTES).toBe(true);
      }

      // Identify each formal by the receiver load feeding its observable output.
      const firstFormal = receiver[8];
      const secondFormal = receiver[13];
      expect(firstFormal).not.toBe(secondFormal);
      expect(firstFormal).toBeGreaterThan(1);
      expect(secondFormal).toBeGreaterThan(1);

      // For this call only, the last LDA supplies N and Z to PHP. STA preserves both.
      // This checks the existing delivery order, not a general flag-passing ABI.
      expect(marshal).toEqual([
        ...absolute(0xad, 0xc102),
        ...absolute(0x8d, secondStage),
        ...absolute(0xad, firstStage),
        0x85,
        firstFormal,
        ...absolute(0xad, secondStage),
        0x85,
        secondFormal,
      ]);
      expect(receiver).toEqual([
        0x08,
        ...absolute(0xad, 0x01f6),
        ...absolute(0x8d, 0xc122),
        0xa5,
        firstFormal,
        ...absolute(0x8d, 0xc120),
        0xa5,
        secondFormal,
        ...absolute(0x8d, 0xc121),
        0x28,
      ]);
    },
  );
});
