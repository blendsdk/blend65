import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { profileRecord, profileRecords, withProfileProject } from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const BASES = [0x4001, 0x6803] as const;
const CASES = [
  // 31 full runs and a 64-byte tail. Page-first costs 88,563 on-page; at $09E3
  // only its 30 taken outer branches cross. Tail-first costs 88,453 on-page,
  // but crosses on 7,968 taken inner and 31 taken outer branches here: 96,452.
  { length: 8000, address: "$09E3", entry: 0x09e3, bytes: 40, cycles: 88_593 },
  // Two bytes earlier, the tail-first inner branch stays on-page. Only the
  // 31 taken outer branches cross, so the shorter routine is also faster.
  { length: 8000, address: "$09E1", entry: 0x09e1, bytes: 38, cycles: 88_484 },
  // For 514 bytes, page-first costs 5,716 on-page. At $09E9 its 510 taken inner
  // branches and one taken outer branch cross (6,227 total). Biasing the
  // pointer to start with the two-byte run keeps both tail-first branches on-page:
  // 30 setup + (514 × 11 − 3 wraps) + (3 × 14 − 1) loop control + 8 return.
  { length: 514, address: "$09E9", entry: 0x09e9, bytes: 38, cycles: 5_730 },
];

/** Resolve the linked function span, charging any gaps between its published ranges. */
function linkedSpan(debug: Record<string, unknown>, functionName: string) {
  const name = `src/game.blend::Game.${functionName}`;
  const functions = profileRecords(debug.functions).filter((entry) => entry.qualifiedName === name);
  expect(functions, `Published function ${name}`).toHaveLength(1);
  const { rangeIndexes } = functions[0]!;
  const { ranges } = debug;
  if (!Array.isArray(rangeIndexes) || rangeIndexes.length === 0 || !Array.isArray(ranges)) {
    throw new Error(`Missing published code ranges for ${name}`);
  }
  const spans = rangeIndexes.map((index: unknown) => {
    if (typeof index !== "number" || !Number.isInteger(index)) {
      throw new Error(`Invalid code range index for ${name}`);
    }
    const { start, end } = profileRecord(profileRecord(ranges[index]).machine);
    if (
      typeof start !== "number" ||
      typeof end !== "number" ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      end <= start
    ) {
      throw new Error(`Invalid linked code range for ${name}`);
    }
    return { start, end };
  });
  return {
    start: Math.min(...spans.map((span) => span.start)),
    end: Math.max(...spans.map((span) => span.end)),
  };
}

type Mode = "implied" | "immediate" | "zp" | "absolute" | "relative" | "indirectY";
type Register = "a" | "x" | "y";
type Instruction = readonly [mode: Mode, cycles: number, run: (address: number) => void];

/**
 * Follow the live caller into clear without assuming the parameter's storage location.
 * Charge entry through RTS, excluding JSR. An incomplete fill, unknown instruction,
 * or control outside the attributed spans cannot produce a passing cycle count.
 */
function linkedCycles(
  prg: Buffer,
  main: ReturnType<typeof linkedSpan>,
  clear: ReturnType<typeof linkedSpan>,
  length: number,
  selection: 0 | 1,
): number {
  const ram = Buffer.alloc(0x10000);
  prg.copy(ram, prg.readUInt16LE(0), 2);
  ram[0xc000] = selection;
  let pc = main.start;
  const registers = { a: 0, x: 0, y: 0 };
  let nz = 0;
  let carry = false;
  let overflow = false;
  let inClear = false;
  let stores = 0;
  let cycles = 0;

  const load = (register: Register) => (address: number) =>
    (registers[register] = nz = ram[address]!);
  const store = (register: Register) => (address: number) => (ram[address] = registers[register]);
  const transfer = (from: Register, to: Register) => () => (registers[to] = nz = registers[from]);
  const change = (register: Register, delta: number) => () =>
    (registers[register] = nz = (registers[register] + delta) & 0xff);
  const changeMemory = (delta: number) => (address: number) =>
    (ram[address] = nz = (ram[address]! + delta) & 0xff);
  const or = (address: number) => (registers.a = nz = registers.a | ram[address]!);

  /** Comparison sets carry on no borrow and N/Z from the wrapped difference. */
  const compare = (register: Register) => (address: number) => {
    carry = registers[register] >= ram[address]!;
    nz = (registers[register] - ram[address]!) & 0xff;
  };

  /** A taken branch adds one cycle, plus one if the fall-through PC and target differ in page. */
  const branch = (taken: () => boolean) => (target: number) => {
    if (!taken()) return;
    if (inClear) cycles += 1 + Number((pc & 0xff00) !== (target & 0xff00));
    pc = target;
  };

  /** In binary mode, subtract with borrow by adding the complemented operand. */
  const add = (complement: boolean) => (address: number) => {
    const { a } = registers;
    const operand = ram[address]! ^ (complement ? 0xff : 0);
    const sum = a + operand + Number(carry);
    carry = sum > 0xff;
    overflow = (~(a ^ operand) & (a ^ sum) & 0x80) !== 0;
    registers.a = nz = sum & 0xff;
  };

  /** Follow only the named call. The trace stops at RTS, so no return address is needed. */
  function call(address: number): void {
    if (inClear || address !== clear.start) throw new Error("Unattributed call in fill trace");
    inClear = true;
    pc = address;
  }

  /** Refuse to credit a trace that took a shortcut instead of filling the live-selected array. */
  function fill(address: number): void {
    const expectedAddress = BASES[selection] + stores;
    if (!inClear || stores >= length || address !== expectedAddress || registers.a !== 0) {
      throw new Error(`Unexpected fill store ${stores} at $${address.toString(16)}`);
    }
    ram[address] = registers.a;
    stores++;
  }

  // NMOS base costs. STA (zp),Y always takes six cycles, even across a data page boundary.
  const instructions = new Map<number, Instruction>([
    [0x05, ["zp", 3, or]],
    [0x09, ["immediate", 2, or]],
    [0x0d, ["absolute", 4, or]],
    [0x10, ["relative", 2, branch(() => (nz & 0x80) === 0)]], // BPL
    [0x18, ["implied", 2, () => (carry = false)]], // CLC
    [0x20, ["absolute", 6, call]], // JSR
    [0x30, ["relative", 2, branch(() => (nz & 0x80) !== 0)]], // BMI
    [0x38, ["implied", 2, () => (carry = true)]], // SEC
    [0x4c, ["absolute", 3, (address) => (pc = address)]], // JMP
    [0x50, ["relative", 2, branch(() => !overflow)]], // BVC
    [0x65, ["zp", 3, add(false)]],
    [0x69, ["immediate", 2, add(false)]], // ADC
    [0x6d, ["absolute", 4, add(false)]],
    [0x70, ["relative", 2, branch(() => overflow)]], // BVS
    [0x84, ["zp", 3, store("y")]],
    [0x85, ["zp", 3, store("a")]],
    [0x86, ["zp", 3, store("x")]],
    [0x88, ["implied", 2, change("y", -1)]], // DEY
    [0x8a, ["implied", 2, transfer("x", "a")]],
    [0x8c, ["absolute", 4, store("y")]],
    [0x8d, ["absolute", 4, store("a")]],
    [0x8e, ["absolute", 4, store("x")]],
    [0x90, ["relative", 2, branch(() => !carry)]], // BCC
    [0x91, ["indirectY", 6, fill]], // STA (zp),Y
    [0x98, ["implied", 2, transfer("y", "a")]],
    [0xa0, ["immediate", 2, load("y")]],
    [0xa2, ["immediate", 2, load("x")]],
    [0xa4, ["zp", 3, load("y")]],
    [0xa5, ["zp", 3, load("a")]],
    [0xa6, ["zp", 3, load("x")]],
    [0xa8, ["implied", 2, transfer("a", "y")]],
    [0xa9, ["immediate", 2, load("a")]],
    [0xaa, ["implied", 2, transfer("a", "x")]],
    [0xac, ["absolute", 4, load("y")]],
    [0xad, ["absolute", 4, load("a")]],
    [0xae, ["absolute", 4, load("x")]],
    [0xb0, ["relative", 2, branch(() => carry)]], // BCS
    [0xb8, ["implied", 2, () => (overflow = false)]], // CLV
    [0xc0, ["immediate", 2, compare("y")]],
    [0xc5, ["zp", 3, compare("a")]],
    [0xc6, ["zp", 5, changeMemory(-1)]], // DEC
    [0xc8, ["implied", 2, change("y", 1)]], // INY
    [0xc9, ["immediate", 2, compare("a")]],
    [0xca, ["implied", 2, change("x", -1)]], // DEX
    [0xcd, ["absolute", 4, compare("a")]],
    [0xce, ["absolute", 6, changeMemory(-1)]], // DEC
    [0xd0, ["relative", 2, branch(() => nz !== 0)]], // BNE
    [0xe0, ["immediate", 2, compare("x")]],
    [0xe5, ["zp", 3, add(true)]],
    [0xe6, ["zp", 5, changeMemory(1)]], // INC
    [0xe8, ["implied", 2, change("x", 1)]], // INX
    [0xe9, ["immediate", 2, add(true)]], // SBC
    [0xea, ["implied", 2, () => {}]], // NOP
    [0xed, ["absolute", 4, add(true)]],
    [0xee, ["absolute", 6, changeMemory(1)]], // INC
    [0xf0, ["relative", 2, branch(() => nz === 0)]], // BEQ
  ]);

  for (let step = 0; step < 6 * length + 256; step++) {
    const span = inClear ? clear : main;
    /** Fetch only from the linked routine currently being traced, including operand bytes. */
    function fetch(): number {
      if (pc < span.start || pc >= span.end) throw new Error(`Unattributed PC $${pc.toString(16)}`);
      return ram[pc++]!;
    }

    const instructionAddress = pc;
    const opcode = fetch();
    if (opcode === 0x60) {
      if (!inClear || stores !== length) throw new Error(`Returned after ${stores} fill stores`);
      return cycles + 6; // RTS
    }
    const instruction = instructions.get(opcode);
    if (instruction === undefined) {
      throw new Error(
        `Unsupported timing opcode $${opcode.toString(16)} at $${instructionAddress.toString(16)}`,
      );
    }
    const [mode, baseCycles, run] = instruction;
    let address = 0;
    switch (mode) {
      case "implied":
        break;
      case "immediate":
        address = pc;
        fetch();
        break;
      case "relative": {
        const displacement = fetch();
        address = (pc + (displacement < 128 ? displacement : displacement - 256)) & 0xffff;
        break;
      }
      case "zp":
        address = fetch();
        break;
      case "absolute":
        address = fetch() | (fetch() << 8);
        break;
      case "indirectY": {
        const pointer = fetch();
        const base = ram[pointer]! | (ram[(pointer + 1) & 0xff]! << 8);
        address = (base + registers.y) & 0xffff;
        break;
      }
    }
    if (inClear) cycles += baseCycles;
    run(address);
  }
  throw new Error("Fill trace did not reach RTS within the instruction limit");
}

it.each(CASES)(
  "keeps the $length-byte fill at $address within the linked expert bounds",
  async ({ length, address, entry, bytes, cycles }) => {
    const source = `module Game;
place(at: $4001) let left: byte[${length}];
place(at: $6803) let right: byte[${length}];

place(at: ${address}) function clear(data: byte[${length}]): void {
  for (let i: word = 0; i < ${length}; i += 1) {
    data[i] = 0;
  }
}

function main(): void {
  if (peek($C000) == 0) {
    clear(left);
  } else {
    clear(right);
  }
}`;

    await withProfileProject(source, PROFILE, async (project) => {
      const built = await buildProject({
        project,
        optimization: "none",
        boundsCheck: false,
        divisionZeroCheck: false,
      });
      if (built.kind !== "success") {
        throw new Error(`Public ACME build failed: ${JSON.stringify(built.diagnostics)}`);
      }
      const { directory, primaryArtifact } = built.generation;
      const prg = await readFile(join(directory, primaryArtifact));
      const debug = profileRecord(
        JSON.parse(await readFile(join(directory, ".debug.json"), "utf8")),
      );
      const main = linkedSpan(debug, "main");
      const clear = linkedSpan(debug, "clear");
      const load = prg.readUInt16LE(0);
      const imageEnd = load + prg.length - 2;
      expect(imageEnd, "End of the PRG load image").toBeLessThanOrEqual(0x10000);
      for (const span of [main, clear]) {
        expect(span.start).toBeGreaterThanOrEqual(load);
        expect(span.end).toBeLessThanOrEqual(imageEnd);
      }

      expect(clear.start, "Explicit linked entry of Game.clear").toBe(entry);
      expect.soft(clear.end - clear.start, "Linked bytes of Game.clear").toBeLessThanOrEqual(bytes);
      for (const selection of [0, 1] as const) {
        const observed = linkedCycles(prg, main, clear, length, selection);
        expect
          .soft(observed, `Linked NMOS cycles through RTS, selector ${selection}`)
          .toBeLessThanOrEqual(cycles);
      }
    });
  },
);
