import { profileRecord, profileRecords } from "../rd05/profile-fixture.js";

/**
 * Decode the code areas of a published C64 image into 6502 instructions and
 * answer questions about their stores. Shared by the tests that check what an
 * image may still contain, such as code after an endless loop or a return to
 * BASIC.
 */

/** Lengths of the documented 6502 instructions, by opcode. */
const LENGTHS = new Map<number, number>();
for (const [length, opcodes] of [
  [1, "00 08 0a 18 28 2a 38 40 48 4a 58 60 68 6a 78 88 8a 98 9a a8 aa b8 ba c8 ca d8 e8 ea f8"],
  [
    2,
    "01 05 06 09 10 11 15 16 21 24 25 26 29 30 31 35 36 41 45 46 49 50 51 55 56 61 65 66 69 " +
      "70 71 75 76 81 84 85 86 90 91 94 95 96 a0 a1 a2 a4 a5 a6 a9 b0 b1 b4 b5 b6 c0 c1 c4 " +
      "c5 c6 c9 d0 d1 d5 d6 e0 e1 e4 e5 e6 e9 f0 f1 f5 f6",
  ],
  [
    3,
    "0d 0e 19 1d 1e 20 2c 2d 2e 39 3d 3e 4c 4d 4e 59 5d 5e 6c 6d 6e 79 7d 7e 8c 8d 8e 99 9d " +
      "ac ad ae b9 bc bd be cc cd ce d9 dd de ec ed ee f9 fd fe",
  ],
] as const)
  for (const opcode of opcodes.split(" ")) LENGTHS.set(Number.parseInt(opcode, 16), length);

/** The published memory map and the PRG it describes. */
export interface Image {
  readonly memory: Record<string, unknown>;
  readonly prg: Uint8Array;
}

/** One decoded instruction: its address and its bytes. */
export interface Instruction {
  readonly at: number;
  readonly bytes: readonly number[];
}

/** The BASIC line that starts the program: listed as code, but it is data. */
function isBasicStub(block: Record<string, unknown>): boolean {
  const owner = profileRecord(block.owner);
  return block.addressSpaceId === "cpu16" && owner.kind === "compiler" && owner.id === "basic.stub";
}

/** The BASIC stub, which must be listed exactly once, at $0801. */
function basicStub(memory: Record<string, unknown>): Record<string, unknown> {
  const stubs = profileRecords(memory.intervals).filter(isBasicStub);
  if (stubs.length !== 1 || Number(stubs[0]!.start) !== 0x0801)
    throw new Error("Expected exactly one BASIC stub, at $0801");
  return stubs[0]!;
}

/**
 * Every instruction of the code blocks in the published memory map, decoded
 * from the PRG. Only the BASIC stub is left out, so that no other code area can
 * drop out unnoticed. Each instruction must lie wholly inside its code area and
 * the PRG.
 *
 * @example
 * instructions(artifacts).length // instructions in the image's code areas
 */
export function instructions({ memory, prg }: Image): Instruction[] {
  basicStub(memory);
  const load = prg[0]! | (prg[1]! << 8);
  const found: Instruction[] = [];
  for (const block of profileRecords(memory.intervals)) {
    const code = ["code", "helper"].includes(String(block.kind));
    if (block.addressSpaceId !== "cpu16" || !code || isBasicStub(block)) continue;
    const end = Number(block.start) + Number(block.size);
    for (let at = Number(block.start); at < end; ) {
      const offset = at - load + 2;
      const where = `$${at.toString(16)}`;
      const length = offset < 2 ? undefined : LENGTHS.get(prg[offset] ?? -1);
      if (length === undefined) throw new Error(`No documented instruction at ${where}`);
      if (at + length > end) throw new Error(`The instruction at ${where} runs past its code area`);
      if (offset + length > prg.length)
        throw new Error(`The instruction at ${where} runs past the PRG`);
      found.push({ at, bytes: [...prg.subarray(offset, offset + length)] });
      at += length;
    }
  }
  return found;
}

/** The address a zero-page or absolute STA, STX or STY writes, if `bytes` is one. */
function storeTarget([opcode = -1, low = 0, high]: readonly number[]): number | undefined {
  if (![0x84, 0x85, 0x86, 0x8c, 0x8d, 0x8e].includes(opcode)) return undefined;
  return high === undefined ? low : low | (high << 8);
}

/**
 * How many zero-page or absolute stores the code makes to `address`.
 *
 * @example
 * storesTo(artifacts, 0xd021) // STA, STX and STY instructions that write $D021
 */
export function storesTo(image: Image, address: number): number {
  return instructions(image).filter(({ bytes }) => storeTarget(bytes) === address).length;
}

/** The address in the BASIC line's `SYS`, where start-up begins. */
function sysAddress({ memory, prg }: Image): number {
  const stub = basicStub(memory);
  const from = Number(stub.start) - (prg[0]! | (prg[1]! << 8)) + 2;
  const line = from < 2 ? [] : [...prg.subarray(from, from + Number(stub.size))];
  const sys = line.indexOf(0x9e);
  const digits = /^ *(\d+)/u.exec(String.fromCharCode(...line.slice(sys + 1)));
  if (sys < 0 || digits === null) throw new Error("The BASIC stub has no SYS address");
  return Number(digits[1]);
}

/**
 * How many stores to `address` the code holds that start-up does not execute.
 * Start-up is every instruction reachable from the BASIC line's `SYS` address
 * before a store to $D020, which each program measured this way makes first.
 * A call is followed into the called code, and the walk continues after it
 * only when that code can reach an RTS; a call into the KERNAL ROM
 * ($E000-$FFFF) returns. A path ends at RTS, RTI or BRK; an indirect jump is
 * refused.
 *
 * @example
 * restorations(artifacts, 0x0001) // 0 when only start-up writes $0001
 */
export function restorations(image: Image, address: number): number {
  const code = new Map(instructions(image).map((instruction) => [instruction.at, instruction]));
  const startup = new Set<number>();
  const returns = new Map<number, boolean>();
  const walk = (entry: number): boolean => {
    const known = returns.get(entry);
    if (known !== undefined) return known;
    returns.set(entry, false);
    const [pending, seen] = [[entry], new Set<number>()];
    let reachesRts = false;
    for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
      const instruction = code.get(at);
      const where = `$${at.toString(16)}`;
      if (instruction === undefined) throw new Error(`Start-up reaches ${where}, no instruction`);
      if (seen.has(at)) continue;
      seen.add(at);
      startup.add(at);
      const { bytes } = instruction;
      const [opcode = 0, low = 0, high = 0] = bytes;
      const [next, target] = [at + bytes.length, low | (high << 8)];
      if (storeTarget(bytes) === 0xd020 || opcode === 0x40 || opcode === 0x00) continue;
      if (opcode === 0x6c) throw new Error(`The indirect JMP at ${where} cannot be followed`);
      if (opcode === 0x60) reachesRts = true;
      else if (opcode === 0x4c) pending.push(target);
      else if (opcode === 0x20) {
        const firmware = target >= 0xe000 && !code.has(target);
        if (firmware || walk(target)) pending.push(next);
      } else if ((opcode & 0x1f) === 0x10)
        pending.push(next, (next + ((low ^ 0x80) - 0x80)) & 0xffff);
      else pending.push(next);
    }
    returns.set(entry, reachesRts);
    return reachesRts;
  };
  walk(sysAddress(image));
  return [...code.values()].filter(
    ({ at, bytes }) => storeTarget(bytes) === address && !startup.has(at),
  ).length;
}
