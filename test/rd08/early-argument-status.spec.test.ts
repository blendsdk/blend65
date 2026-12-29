import { describe, expect, it } from "vitest";
import { buildProfileSource } from "../rd05/profile-fixture.js";
import {
  expectLibraryAccounting,
  libraryBytes,
  libraryEntry,
  libraryFunctionBytes,
  libraryStartup,
} from "../rd05/source-library-fixture.js";
import { expectOnlyClosingJumpGone } from "./closing-jump-support.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const MARSHAL_BYTES = 16;
const RECEIVER_BYTES = 18;
const BALANCED_MARSHAL_BYTES = 21;
const BALANCED_RECEIVER_BYTES = 21;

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
  it.each(["size", "speed"] as const)(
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

  it("balanced delivers to RAM without changing the status observed by entry PHP", async () => {
    const artifacts = await buildProfileSource(SOURCE, PROFILE, "balanced");
    expectLibraryAccounting(artifacts);
    const mainName = "src/game.blend::Game.main";
    const main = libraryEntry(artifacts, mainName);
    const deliver = libraryEntry(artifacts, "src/game.blend::Game.deliver");
    const restore = libraryStartup(artifacts, "startup.restore");

    // Locate the call in main's own range, regardless of where the receiver is placed.
    const caller = libraryFunctionBytes(artifacts, mainName);
    expect(libraryBytes(artifacts, main, caller.length)).toEqual(caller);
    const jumpToRestore = absolute(0x4c, restore);
    const endsWithJump = jumpToRestore.every(
      (byte, offset) => caller.at(offset - jumpToRestore.length) === byte,
    );
    const marshalEnd = caller.length - (endsWithJump ? jumpToRestore.length : 0);
    expect(marshalEnd).toBeGreaterThan(BALANCED_MARSHAL_BYTES);
    const marshal = caller.slice(marshalEnd - BALANCED_MARSHAL_BYTES, marshalEnd);
    const receiver = libraryBytes(artifacts, deliver, BALANCED_RECEIVER_BYTES);

    // Read the stage addresses from marshaling and the formal addresses from the receiver loads.
    const marshalOperands = new DataView(Uint8Array.from(marshal).buffer);
    const receiverOperands = new DataView(Uint8Array.from(receiver).buffer);
    const secondStage = marshalOperands.getUint16(4, true);
    const firstStage = marshalOperands.getUint16(7, true);
    const firstFormal = receiverOperands.getUint16(8, true);
    const secondFormal = receiverOperands.getUint16(14, true);

    // The last LDA sets N and Z. Both STA and JSR preserve them on the way to PHP.
    expect(marshal, "main delivers the last stage through a real JSR").toEqual([
      ...absolute(0xad, 0xc102),
      ...absolute(0x8d, secondStage),
      ...absolute(0xad, firstStage),
      ...absolute(0x8d, firstFormal),
      ...absolute(0xad, secondStage),
      ...absolute(0x8d, secondFormal),
      ...absolute(0x20, deliver),
    ]);
    expect(receiver).toEqual([
      0x08,
      ...absolute(0xad, 0x01f6),
      ...absolute(0x8d, 0xc122),
      ...absolute(0xad, firstFormal),
      ...absolute(0x8d, 0xc120),
      ...absolute(0xad, secondFormal),
      ...absolute(0x8d, 0xc121),
      0x28,
      0x60,
    ]);

    // RTS resumes at restoration itself or at a direct jump to its published label.
    const resume = main + marshalEnd;
    if (resume !== restore) {
      expect(libraryBytes(artifacts, resume, jumpToRestore.length)).toEqual(jumpToRestore);
    }

    const homes = [firstStage, secondStage, firstFormal, secondFormal];
    expect(new Set(homes).size).toBe(homes.length);
    for (const home of homes) {
      const ordinaryRam = (home >= 0x0200 && home < 0xa000) || (home >= 0xc000 && home < 0xd000);
      expect(ordinaryRam).toBe(true);
      expect([0xc100, 0xc102, 0xc120, 0xc121, 0xc122]).not.toContain(home);
      expect(home < main || home >= main + caller.length).toBe(true);
      expect(home < deliver || home >= deliver + BALANCED_RECEIVER_BYTES).toBe(true);
    }
  });

  it("balanced emits the full PRG of none for this call, without its closing jump", async () => {
    const balanced = await buildProfileSource(SOURCE, PROFILE, "balanced");
    const none = await buildProfileSource(SOURCE, PROFILE, "none");
    expectOnlyClosingJumpGone(balanced, none);
  });
});
