import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

import { buildProfileSource } from "./profile-fixture.js";

/** Normalize ACME instruction spelling without changing the identity of address symbols. */
function normalizeInstruction(line: string): string | undefined {
  const match = /^[ \t]+([a-z]{3})(?:\+[12])?(?:[ \t]+(.+))?$/i.exec(line);
  if (!match) return undefined;

  const opcode = match[1].toLowerCase();
  const operand = match[2]?.replace(/\s/g, "").replace(/,Y$/, ",y");
  if (!operand) return opcode;

  if (/^#(?:\$[\da-f]+|%[01]+|\d+)$/i.test(operand)) {
    const number = operand.slice(1).replace(/^\$/, "0x").replace(/^%/, "0b");
    return `${opcode} #${Number(number)}`;
  }
  return `${opcode} ${operand}`;
}

/** Take the function body up to its interrupt-state save, not a later save in the build. */
function acquisitionThroughPhp(assembly: string): string[] {
  const lines = assembly.split(/\r?\n/).map((line) => line.replace(/;.*/, "").trimEnd());
  const entry = lines.findIndex((line) =>
    /^b65_\w*c64_input_readInputSnapshot_\w+:?$/.test(line.trim()),
  );
  expect(entry, "public input acquisition function entry").toBeGreaterThanOrEqual(0);

  const instructions: string[] = [];
  for (const line of lines.slice(entry + 1)) {
    const instruction = normalizeInstruction(line);
    if (!instruction) continue;
    instructions.push(instruction);
    if (instruction === "php" || instruction === "sei") break;
  }
  expect(instructions.at(-1), "acquisition saves status before disabling interrupts").toBe("php");
  return instructions;
}

/** Recognize instructions that can change the offset or other state without changing A. */
function preservesAccumulator(instruction: string): boolean {
  return (
    /^(?:bit|clc|cld|cli|clv|cmp|cpx|dex|dey|inx|iny|ldx|ldy|nop|sec|sed|sei|stx|sty|tax|tay)(?: |$)/.test(
      instruction,
    ) || /^(?:asl|dec|inc|lsr|rol|ror) (?!a$)\S+$/i.test(instruction)
  );
}

/** Track the A value at each tail store, dropping the proof on possible clobbers. */
function tailStoreValues(instructions: string[]): Array<number | undefined> {
  // The last row store leaves its zero value in A.
  let accumulator: number | undefined = 0;
  const values: Array<number | undefined> = [];
  for (const instruction of instructions) {
    const immediateLoad = /^lda #(\d+)$/.exec(instruction);
    if (/^sta(?: |$)/.test(instruction)) {
      values.push(accumulator);
    } else if (immediateLoad) {
      accumulator = Number(immediateLoad[1]);
    } else if (!preservesAccumulator(instruction)) {
      accumulator = undefined;
    }
  }
  return values;
}

it("constructs the unavailable input snapshot before PHP without a row loop in a 914-byte payload budget", async () => {
  const source = await readFile(new URL("./fixtures/input-caller.blend", import.meta.url), "utf8");
  const { assembly, prg } = await buildProfileSource(source, "c64-pal-prg-kernal-6581", "size");

  // The PRG load address is a two-byte header, not part of the loaded payload.
  expect.soft(prg.length - 2, "complete loaded payload in bytes").toBeLessThanOrEqual(914);

  const instructions = acquisitionThroughPhp(assembly);
  const firstStore = instructions.findIndex((instruction) => /^sta \([^)]+\),y$/.test(instruction));
  expect(firstStore, "first indexed row store").toBeGreaterThanOrEqual(0);
  const store = instructions[firstStore];

  // INY advances the row offset without changing carry.
  const rowStores = [store, ...Array.from({ length: 7 }, () => ["iny", store]).flat()];
  expect(
    instructions.slice(firstStore, firstStore + rowStores.length),
    "eight row stores through the same pointer with only INY between them",
  ).toEqual(rowStores);
  expect(
    instructions.slice(Math.max(0, firstStore - 2), firstStore).sort(),
    "A and Y both start at zero, in either load order",
  ).toEqual(["lda #0", "ldy #0"]);

  const beforePhp = instructions.slice(0, -1);
  expect(
    beforePhp.filter((instruction) =>
      /^(?:bcc|bcs|beq|bmi|bne|bpl|bra|brk|bvc|bvs|cpy|jmp|jsr|pha|php|pla|plp|rti|rts|tsx|txs)(?: |$)/.test(
        instruction,
      ),
    ),
    "no control transfers, stack operations, or CPY before the status save",
  ).toEqual([]);

  // The behavior check owns the offsets. Here, require two zero stores and then UNAVAILABLE
  // without prescribing how those destinations are addressed or whether zero is reloaded.
  const tail = beforePhp.slice(firstStore + rowStores.length);
  expect(tailStoreValues(tail), "values in A at the three stores after the rows").toEqual([
    0, 0, 2,
  ]);
}, 180_000);
