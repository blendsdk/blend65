import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildProject, checkProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { profileRecord, profileRecords, withProfileProject } from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const CASES = [
  // Two absolute loads and ZP stores, two immediate loads, one wrap loop,
  // pointer-high increment, tail loop, and LDY #0 / CLV / RTS.
  // 18 + (256 × 11 − 1) + 5 + (44 × 13 − 1) + 10 = 3419 cycles.
  { length: 300, left: "$4801", right: "$4A03", bytes: 32, cycles: 3419 },
  // 31 wrap loops and a 64-byte tail. One private byte can count full pages;
  // advancing the pointer and counting pages need only happen at each wrap.
  { length: 8000, left: "$4001", right: "$6803", bytes: 40, cycles: 90_000 },
];

/** Bind a function to its linked address span, including any gaps between its published ranges. */
function linkedSpan(debug: Record<string, unknown>, functionName: string) {
  const name = `src/game.blend::Game.${functionName}`;
  const entries = profileRecords(debug.functions).filter((entry) => entry.qualifiedName === name);
  expect(entries, `Published function ${name}`).toHaveLength(1);
  const { rangeIndexes } = entries[0]!;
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

type Mode = "implied" | "immediate" | "relative" | "zp" | "absolute" | "absX" | "absY" | "indY";
type Instruction = readonly [mode: Mode, cycles: number, run: (address: number) => void];
type Register = "a" | "x" | "y";

/**
 * Follow the linked caller to get the actual transferred address without assuming where
 * the compiler puts parameters. Count only clear, including its return and the taken
 * branch cost, but not page-cross penalties. Fail closed if this bounded trace cannot
 * account for an instruction or control leaves the published routine before return.
 */
function nominalClearCycles(
  prg: Buffer,
  main: ReturnType<typeof linkedSpan>,
  clear: ReturnType<typeof linkedSpan>,
  selector: number,
  budget: number,
): number {
  const ram = Buffer.alloc(0x10000);
  prg.copy(ram, prg.readUInt16LE(0), 2);
  ram[0xc000] = selector;
  let pc = main.start;
  const registers = { a: 0, x: 0, y: 0 };
  let nz = 0;
  let carry = false;
  let overflow = false;
  let inClear = false;
  let cycles = 0;

  const load = (register: Register) => (address: number) =>
    (registers[register] = nz = ram[address]!);
  const store = (register: Register) => (address: number) => (ram[address] = registers[register]);
  const transfer = (from: Register, to: Register) => () => (registers[to] = nz = registers[from]);
  const change = (register: Register, delta: number) => () =>
    (registers[register] = nz = (registers[register] + delta) & 0xff);
  const changeMemory = (delta: number) => (address: number) =>
    (ram[address] = nz = (ram[address]! + delta) & 0xff);
  /** Comparison sets carry on no borrow, and sets N/Z from the wrapped difference. */
  const compare = (register: Register) => (address: number) => {
    carry = registers[register] >= ram[address]!;
    nz = (registers[register] - ram[address]!) & 0xff;
  };
  const or = (address: number) => (registers.a = nz = registers.a | ram[address]!);
  /** A taken branch adds one nominal cycle beyond its base cost. */
  const branch = (test: () => boolean) => (target: number) => {
    if (!test()) return;
    pc = target;
    if (inClear) cycles++;
  };

  /** Implement binary ADC; the selected profile enters Blend65 with decimal mode clear. */
  function add(address: number): void {
    const { a } = registers;
    const operand = ram[address]!;
    const sum = a + operand + Number(carry);
    carry = sum > 0xff;
    overflow = (~(a ^ operand) & (a ^ sum) & 0x80) !== 0;
    registers.a = nz = sum & 0xff;
  }

  /** The trace ends at the matching RTS, so no return address needs to be pushed here. */
  function call(address: number): void {
    if (inClear || address !== clear.start) throw new Error("Unattributed call in fill trace");
    pc = address;
  }

  // NMOS 6502 instruction costs, excluding penalties for crossing a page.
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
    [0x65, ["zp", 3, add]],
    [0x69, ["immediate", 2, add]],
    [0x6d, ["absolute", 4, add]],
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
    [0x91, ["indY", 6, store("a")]],
    [0x98, ["implied", 2, transfer("y", "a")]],
    [0x99, ["absY", 5, store("a")]],
    [0x9d, ["absX", 5, store("a")]],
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
    [0xb1, ["indY", 5, load("a")]],
    [0xb8, ["implied", 2, () => (overflow = false)]], // CLV
    [0xb9, ["absY", 4, load("a")]],
    [0xbd, ["absX", 4, load("a")]],
    [0xc0, ["immediate", 2, compare("y")]],
    [0xc4, ["zp", 3, compare("y")]],
    [0xc5, ["zp", 3, compare("a")]],
    [0xc6, ["zp", 5, changeMemory(-1)]], // DEC
    [0xc8, ["implied", 2, change("y", 1)]], // INY
    [0xc9, ["immediate", 2, compare("a")]],
    [0xca, ["implied", 2, change("x", -1)]], // DEX
    [0xcc, ["absolute", 4, compare("y")]],
    [0xcd, ["absolute", 4, compare("a")]],
    [0xce, ["absolute", 6, changeMemory(-1)]], // DEC
    [0xd0, ["relative", 2, branch(() => nz !== 0)]], // BNE
    [0xe0, ["immediate", 2, compare("x")]],
    [0xe4, ["zp", 3, compare("x")]],
    [0xe6, ["zp", 5, changeMemory(1)]], // INC
    [0xe8, ["implied", 2, change("x", 1)]], // INX
    [0xea, ["implied", 2, () => {}]], // NOP
    [0xec, ["absolute", 4, compare("x")]],
    [0xee, ["absolute", 6, changeMemory(1)]], // INC
    [0xf0, ["relative", 2, branch(() => nz === 0)]], // BEQ
  ]);

  for (let step = 0; step < budget + 1000; step++) {
    if (pc === clear.start) inClear = true;
    const span = inClear ? clear : main;
    if (pc < span.start || pc >= span.end) throw new Error(`Unattributed PC $${pc.toString(16)}`);
    const opcodeAddress = pc;
    const opcode = ram[pc++]!;
    if (opcode === 0x60) {
      if (!inClear) throw new Error("Linked caller returned without calling clear");
      return cycles + 6; // RTS
    }
    const instruction = instructions.get(opcode);
    if (instruction === undefined) {
      throw new Error(
        `Nominal trace does not model opcode $${opcode.toString(16)} at $${opcodeAddress.toString(16)}`,
      );
    }
    const [mode, baseCycles, run] = instruction;
    let address = 0;
    switch (mode) {
      case "implied":
        break;
      case "relative": {
        const displacement = ram.readInt8(pc++);
        address = (pc + displacement) & 0xffff;
        break;
      }
      case "immediate":
        address = pc++;
        break;
      case "zp":
        address = ram[pc++]!;
        break;
      case "absolute":
      case "absX":
      case "absY": {
        const index = mode === "absX" ? registers.x : mode === "absY" ? registers.y : 0;
        address = (ram.readUInt16LE(pc) + index) & 0xffff;
        pc += 2;
        break;
      }
      case "indY": {
        const pointer = ram[pc++]!;
        const base = ram[pointer]! | (ram[(pointer + 1) & 0xff]! << 8);
        address = (base + registers.y) & 0xffff;
        break;
      }
    }
    if (inClear) cycles += baseCycles;
    run(address);
    if (cycles > budget) return cycles;
  }
  throw new Error("Nominal trace did not reach a return or exceed the cycle budget");
}

it.each(CASES)(
  "keeps a $length-byte borrowed fill within the linked expert budget",
  async ({ length, left, right, bytes, cycles }) => {
    const source = `module Game;
place(at: ${left}) let left: byte[${length}];
place(at: ${right}) let right: byte[${length}];

function clear(data: byte[${length}]): void {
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
      const checked = await checkProject({ project });
      expect(checked.kind, `Source check: ${JSON.stringify(checked.diagnostics)}`).toBe("success");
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
      const clear = linkedSpan(debug, "clear");
      const main = linkedSpan(debug, "main");
      const loadAddress = prg.readUInt16LE(0);
      for (const span of [main, clear]) {
        expect(span.start).toBeGreaterThanOrEqual(loadAddress);
        expect(span.end).toBeLessThanOrEqual(loadAddress + prg.length - 2);
      }

      // Charge the linked routine, not assembly text or caller setup, and exercise both bases.
      expect(clear.end - clear.start, "Linked bytes of Game.clear").toBeLessThanOrEqual(bytes);
      for (const selector of [0, 1]) {
        const observed = nominalClearCycles(prg, main, clear, selector, cycles);
        expect(observed, `Nominal cycles of Game.clear, selector ${selector}`).toBeLessThanOrEqual(
          cycles,
        );
      }
    });
  },
);
