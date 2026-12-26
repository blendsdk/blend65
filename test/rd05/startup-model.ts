import { expect } from "vitest";

/** Addresses from `start` up to, but not including, `end`. */
export interface AddressRange {
  readonly start: number;
  readonly end: number;
}

/** Machine state a program can find when it starts. */
interface PowerState {
  readonly direction: number;
  readonly port: number;
  readonly cia2Direction: number;
  readonly ram: number;
}

/** What the startup code did, whichever instructions it used for it. */
interface StartupRun {
  /** Every access to the processor port and to I/O registers, in order. */
  readonly devices: readonly string[];
  /** Every address of ordinary RAM that was written, in order. */
  readonly ramWrites: readonly number[];
  readonly decimal: boolean;
}

const PORT_DIRECTION = 0x00;
const PORT_DATA = 0x01;
const CIA2_DIRECTION_A = 0xdd02;

/** Two states without a common bit, so a value that is not really set shows up in one of them. */
const POWER_STATES: readonly PowerState[] = [
  { direction: 0x2f, port: 0x37, cia2Direction: 0x3f, ram: 0x55 },
  { direction: 0xd0, port: 0xc8, cia2Direction: 0xc0, ram: 0xaa },
];

/**
 * Screen at $0400 with the character ROM, no sprites and black colours. The platform contract gives
 * no order for these registers. This is the order startup has always used, and leaving out saves
 * nobody reads must change neither the values nor the order of the effects that stay.
 */
const VIC_SETUP: readonly (readonly [number, number])[] = [
  [0xd018, 0x14],
  [0xd015, 0x00],
  [0xd017, 0x00],
  [0xd01b, 0x00],
  [0xd01c, 0x00],
  [0xd01d, 0x00],
  [0xd020, 0x00],
  [0xd021, 0x00],
];

/** Stack page, KERNAL interrupt vectors and hardware vectors: no caller can allow these. */
const NEVER_WRITTEN: readonly AddressRange[] = [
  { start: 0x0100, end: 0x0200 },
  { start: 0x0314, end: 0x031a },
  { start: 0xfffa, end: 0x10000 },
];

type Register = "a" | "x" | "y";
type Operand = "immediate" | "zero-page" | "absolute";

/** Loads, stores and accumulator logic, by opcode. */
const MEMORY_OPCODES = new Map<number, readonly [string, Register, Operand]>([
  [0xa9, ["load", "a", "immediate"]],
  [0xa5, ["load", "a", "zero-page"]],
  [0xad, ["load", "a", "absolute"]],
  [0xa2, ["load", "x", "immediate"]],
  [0xa6, ["load", "x", "zero-page"]],
  [0xae, ["load", "x", "absolute"]],
  [0xa0, ["load", "y", "immediate"]],
  [0xa4, ["load", "y", "zero-page"]],
  [0xac, ["load", "y", "absolute"]],
  [0x85, ["store", "a", "zero-page"]],
  [0x8d, ["store", "a", "absolute"]],
  [0x86, ["store", "x", "zero-page"]],
  [0x8e, ["store", "x", "absolute"]],
  [0x84, ["store", "y", "zero-page"]],
  [0x8c, ["store", "y", "absolute"]],
  [0x29, ["and", "a", "immediate"]],
  [0x25, ["and", "a", "zero-page"]],
  [0x2d, ["and", "a", "absolute"]],
  [0x09, ["or", "a", "immediate"]],
  [0x05, ["or", "a", "zero-page"]],
  [0x0d, ["or", "a", "absolute"]],
  [0x49, ["xor", "a", "immediate"]],
  [0x45, ["xor", "a", "zero-page"]],
  [0x4d, ["xor", "a", "absolute"]],
]);

/** Register transfers as [from, to], and counting as [register, step]. */
const TRANSFERS = new Map<number, readonly [Register, Register]>([
  [0xaa, ["a", "x"]],
  [0x8a, ["x", "a"]],
  [0xa8, ["a", "y"]],
  [0x98, ["y", "a"]],
]);
const COUNTS = new Map<number, readonly [Register, number]>([
  [0xe8, ["x", 1]],
  [0xca, ["x", -1]],
  [0xc8, ["y", 1]],
  [0x88, ["y", -1]],
]);

/** An address as it is written in assembly. */
function hex(address: number): string {
  return `$${address.toString(16).padStart(4, "0")}`;
}

/** One device access in a form that reads well in a failed comparison. */
function access(kind: "read" | "write", address: number, value: number): string {
  return `${kind} ${hex(address)} = ${value}`;
}

/** Whether one of the ranges contains the address. */
function within(ranges: readonly AddressRange[], address: number): boolean {
  return ranges.some(({ start, end }) => address >= start && address < end);
}

/**
 * Run startup code that has no branches. An instruction this model does not know is an error,
 * never something to skip, so a new shape of startup has to be added here on purpose.
 */
function runStartup(prg: Buffer, start: number, end: number, power: PowerState): StartupRun {
  const load = prg.readUInt16LE(0);
  const ram = new Uint8Array(0x10000).fill(power.ram);
  ram.set(prg.subarray(2), load);
  ram[PORT_DIRECTION] = power.direction;
  ram[PORT_DATA] = power.port;
  ram[CIA2_DIRECTION_A] = power.cia2Direction;
  const registers = { a: power.ram, x: power.ram, y: power.ram };
  const devices: string[] = [];
  const ramWrites: number[] = [];
  const device = (address: number) =>
    address <= PORT_DATA || (address >= 0xd000 && address < 0xe000);
  let decimal = true;
  let pc = start;
  while (pc < end) {
    const opcode = ram[pc]!;
    const memory = MEMORY_OPCODES.get(opcode);
    const transfer = TRANSFERS.get(opcode);
    const count = COUNTS.get(opcode);
    if (memory !== undefined) {
      const [action, register, operand] = memory;
      const address =
        operand === "immediate"
          ? pc + 1
          : ram[pc + 1]! | (operand === "absolute" ? ram[pc + 2]! << 8 : 0);
      pc += operand === "absolute" ? 3 : 2;
      if (action === "store") ram[address] = registers[register];
      const value = ram[address]!;
      if (operand !== "immediate" && device(address))
        devices.push(access(action === "store" ? "write" : "read", address, value));
      else if (action === "store") ramWrites.push(address);
      if (action === "load") registers[register] = value;
      else if (action === "and") registers.a &= value;
      else if (action === "or") registers.a |= value;
      else if (action === "xor") registers.a ^= value;
      continue;
    }
    if (transfer !== undefined) registers[transfer[1]] = registers[transfer[0]];
    else if (count !== undefined) registers[count[0]] = (registers[count[0]] + count[1]) & 0xff;
    else if (opcode === 0xd8) decimal = false;
    else if (opcode !== 0xea)
      throw new Error(`Startup opcode $${opcode.toString(16)} at $${pc.toString(16)} is unknown`);
    pc += 1;
  }
  expect(pc, "startup ends on an instruction boundary").toBe(end);
  return { devices, ramWrites, decimal };
}

/**
 * Require the machine setup of a cooperative C64 program by its effects: every device access, in
 * order and with its value, and nothing beyond that. It keeps the bits it does not own. The platform
 * contract asks for both port registers to be read first, in either order, and for the port data to
 * be written before the port direction.
 *
 * This checks straight-line startup code. It is no proof about interrupts: it only rejects a write
 * to the stack page or to an interrupt vector, because this startup has no reason to make one.
 * @param prg Complete program file with its load address.
 * @param start Address of the first startup instruction.
 * @param end Address behind the last startup instruction.
 * @param variables RAM that startup may write: the homes of variables with a first value.
 */
export function expectMachineSetup(
  prg: Buffer,
  start: number,
  end: number,
  variables: readonly AddressRange[] = [],
): void {
  for (const power of POWER_STATES) {
    const { devices, ramWrites, decimal } = runStartup(prg, start, end, power);
    expect(decimal, "decimal mode").toBe(false);
    expect([...devices.slice(0, 2).sort(), ...devices.slice(2)], "device accesses").toEqual([
      access("read", PORT_DIRECTION, power.direction),
      access("read", PORT_DATA, power.port),
      access("write", PORT_DATA, (power.port & 0xf8) | 0x06),
      access("write", PORT_DIRECTION, power.direction | 0x07),
      access("read", CIA2_DIRECTION_A, power.cia2Direction),
      access("write", CIA2_DIRECTION_A, power.cia2Direction & 0xfc),
      ...VIC_SETUP.map(([address, value]) => access("write", address, value)),
    ]);
    const refused = ramWrites.filter(
      (address) => !within(variables, address) || within(NEVER_WRITTEN, address),
    );
    expect(refused.map(hex), "RAM writes outside the named variables").toEqual([]);
  }
}
