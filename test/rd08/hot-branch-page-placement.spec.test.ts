import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { linkedRoutine } from "./call-linkage-support.js";
import { decodeLine, labelAddresses } from "./emitted-routine-support.js";
import type { Artifacts, Instruction } from "./emitted-routine-support.js";
import { evaluate, namedRoutine } from "./word-update-support.js";

/**
 * On the 6502 a taken branch whose destination lies on another page than
 * the instruction after the branch costs one extra cycle. In a loop that is
 * paid on every trip. An expert avoids it by ordering routines so the loop
 * does not straddle a page, which costs nothing when other routines can
 * simply go in front of the loop or behind it; padding is not needed.
 *
 * The program has one hot loop, a front function whose size varies over a
 * whole page, and several small independent functions. For every variant:
 * whenever some order of those functions keeps every branch of the hot loop
 * on its own page, no branch of the hot loop may cross; and the image may
 * not hold a byte that is not part of an instruction or of data. A second
 * program has a loop whose body is longer than a page. It necessarily spans
 * a page boundary, and its way back to the top is beyond the 127-byte reach
 * of a branch, so no order can help it: it must still build and run
 * correctly.
 *
 * Every address is read from the published assembly, label file and program
 * image. The assembly places each region with an origin directive, labels
 * are checked against the label file, and each branch's opcode and
 * displacement are read back from the image bytes.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const COSTED = ["size", "speed"] as const;
type Mode = (typeof COSTED)[number];

/** Independent functions that can go in front of the hot loop or behind it. */
const MOVABLE = ["front", "f1", "f2", "f3", "f4", "f5"] as const;

/** Store counts of the front function: 0 to 51 stores of five bytes span a page. */
const VARIANTS = Array.from({ length: 52 }, (_, stores) => stores);

/** `count` stores of distinct constants to distinct addresses starting at `base`. */
function stores(base: number, count: number, first: number): string {
  return Array.from(
    { length: count },
    (_, index) => `poke($${(base + index).toString(16).toUpperCase()}, ${first + index});`,
  ).join(" ");
}

/** The hot-loop program with a front function of `count` stores. */
function hotSource(count: number): string {
  return `module Game;
place(at: $C000) let buffer: byte[256];
function front(): void { ${stores(0xc200, count, 1)} }
function hot(): void {
  for (let i: byte = 0; i < 200; i += 1) {
    if (buffer[i] < 128) { buffer[i] = buffer[i] + 3; } else { buffer[i] = buffer[i] - 1; }
  }
}
function f1(): void { ${stores(0xc300, 1, 101)} }
function f2(): void { ${stores(0xc310, 2, 111)} }
function f3(): void { ${stores(0xc320, 3, 121)} }
function f4(): void { ${stores(0xc330, 4, 131)} }
function f5(): void { ${stores(0xc340, 5, 141)} }
function main(): void { front(); hot(); f1(); f2(); f3(); f4(); f5(); }`;
}

/** Cells the long loop changes, and the number of trips it makes. */
const LONG_CELLS = 32;
const LONG_TRIPS = 6;

/**
 * Each statement is a read, an add and a write of a fixed address, at least
 * nine bytes, so thirty-two of them make a body longer than a page.
 */
const LONG_SOURCE = `module Game;
function long(): void {
  for (let i: byte = 0; i < ${LONG_TRIPS}; i += 1) {
    ${Array.from({ length: LONG_CELLS }, (_, cell) => {
      const address = `$${(0xc100 + cell).toString(16).toUpperCase()}`;
      return `poke(${address}, peek(${address}) + i);`;
    }).join("\n    ")}
  }
}
function main(): void { long(); }`;

/** Build one program in one mode. */
async function build(source: string, mode: Mode): Promise<Artifacts> {
  return withProfileProject(source, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization: mode });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    return readProfileArtifacts(built);
  });
}

/** One instruction or data item placed in the image. */
interface Placed {
  readonly address: number;
  readonly size: number;
  /** Most recent label before the item, which names the routine owning it. */
  readonly owner: string;
  readonly instruction: Instruction | undefined;
  readonly text: string;
}

/** The image as the published assembly lays it out. */
interface Layout {
  readonly items: readonly Placed[];
  /** Bytes in the image that belong to no instruction and no data item. */
  readonly padding: number;
  /** Bytes the program image holds after its two-byte load address. */
  readonly imageBytes: number;
  readonly load: number;
  readonly prg: Uint8Array;
}

/** Encoded size of one instruction. */
function instructionSize(instruction: Instruction): number {
  if (instruction.mnemonic === "jmp" || instruction.mnemonic === "jsr") return 3;
  switch (instruction.mode) {
    case "implied":
      return 1;
    case "relative":
    case "immediate":
    case "zeroPage":
    case "zeroPageIndexed":
      return 2;
    case "absolute":
    case "absoluteIndexed":
      return 3;
    case "other":
      // Indirect forms through a zero-page pointer: `(zp),Y` and `(zp,X)`.
      if (/\(\s*[^()]+\)\s*,\s*y\s*$|\(\s*[^()]+,\s*x\s*\)\s*$/iu.test(instruction.text)) return 2;
      throw new Error(`Unsized instruction: ${instruction.text}`);
  }
}

/** Number of items in a comma-separated data directive operand. */
function itemCount(operand: string): number {
  return operand.split(",").filter((item) => item.trim().length > 0).length;
}

/**
 * Lay out the published assembly. Every origin directive states an address;
 * a forward jump inside the image is padding, as is an explicit fill. Labels
 * must agree with the label file, so the walk cannot drift unnoticed.
 */
function layout(artifacts: Artifacts): Layout {
  const labels = labelAddresses(artifacts.labels);
  const prg = artifacts.prg;
  const load = prg[0]! | (prg[1]! << 8);
  const imageBytes = prg.length - 2;
  const imageEnd = load + imageBytes;
  const items: Placed[] = [];
  let padding = 0;
  let pc: number | undefined;
  let owner = "";
  const place = (size: number, instruction: Instruction | undefined, text: string) => {
    if (pc === undefined) throw new Error(`Item before any origin: ${text}`);
    if (pc < imageEnd) items.push({ address: pc, size, owner, instruction, text });
    pc += size;
  };
  for (const raw of artifacts.assembly.split("\n")) {
    let text = raw.replace(/;.*$/u, "").trim();
    if (text.length === 0 || /^!cpu\b/iu.test(text)) continue;
    const origin = /^\*\s*=\s*\$([0-9a-f]+)$/iu.exec(text);
    if (origin !== null) {
      const next = Number.parseInt(origin[1]!, 16);
      if (pc !== undefined && pc < imageEnd) {
        if (next < pc) throw new Error(`Origin $${next.toString(16)} overlaps earlier code`);
        padding += Math.min(next, imageEnd) - pc;
      }
      pc = next;
      continue;
    }
    const label = /^([A-Za-z_][\w.]*):?(?:\s+(.*))?$/u.exec(text);
    if (label !== null && (text.includes(":") || labels.has(label[1]!))) {
      owner = label[1]!;
      if (pc !== undefined && pc < imageEnd)
        expect(labels.get(owner), `label file address of ${owner}`).toBe(pc);
      text = (label[2] ?? "").trim();
      if (text.length === 0) continue;
    }
    // Anonymous labels name no routine and take no space.
    text = text.replace(/^[+-]+(?:\s+|$)/u, "");
    if (text.length === 0) continue;
    const data = /^!(\w+)\s*(.*)$/u.exec(text);
    if (data !== null) {
      const [, directive, operand] = data;
      if (["byte", "by", "8"].includes(directive!)) place(itemCount(operand!), undefined, text);
      else if (["word", "wo", "16"].includes(directive!))
        place(2 * itemCount(operand!), undefined, text);
      else if (directive === "fill") {
        const literal = operand!.split(",")[0]!.trim();
        const size = literal.startsWith("$")
          ? Number.parseInt(literal.slice(1), 16)
          : Number.parseInt(literal, 10);
        if (pc !== undefined && pc < imageEnd) padding += size;
        pc = (pc ?? 0) + size;
      } else throw new Error(`Unmodelled directive: ${text}`);
      continue;
    }
    const instruction = decodeLine(text, labels);
    if (instruction === undefined) throw new Error(`Unrecognized assembly line: ${raw}`);
    place(instructionSize(instruction), instruction, text);
  }
  return { items, padding, imageBytes, load, prg };
}

/** Image byte at a CPU address. */
function imageByte(view: Layout, address: number): number {
  const byte = view.prg[address - view.load + 2];
  if (byte === undefined) throw new Error(`Address $${address.toString(16)} is outside the image`);
  return byte;
}

const branchOpcodes: Record<string, number> = {
  bpl: 0x10,
  bmi: 0x30,
  bvc: 0x50,
  bvs: 0x70,
  bcc: 0x90,
  bcs: 0xb0,
  bne: 0xd0,
  beq: 0xf0,
};

/** A branch with its final address and destination. */
interface Branch {
  readonly address: number;
  readonly target: number;
  readonly text: string;
}

/** Destination of a branch, read from the image after checking its opcode. */
function branchAt(view: Layout, item: Placed): Branch {
  const mnemonic = item.instruction!.mnemonic;
  expect(imageByte(view, item.address), `opcode of ${item.text}`).toBe(branchOpcodes[mnemonic]);
  const offset = imageByte(view, item.address + 1);
  const target = item.address + 2 + (offset < 0x80 ? offset : offset - 0x100);
  return { address: item.address, target, text: item.text };
}

/** Whether a taken branch lands on another page than the instruction after it. */
function crosses(address: number, target: number): boolean {
  return (address + 2) >> 8 !== target >> 8;
}

/** Items owned by one source function. */
function owned(view: Layout, name: string): Placed[] {
  return view.items.filter((item) => item.owner.startsWith(`b65_Game_${name}_`));
}

/** Show items for a failure message. */
function listing(items: readonly Placed[]): string {
  return items.map((item) => `$${item.address.toString(16)}  ${item.text}`).join("\n");
}

/**
 * Every conditional branch inside the loop of a routine. The loop spans from
 * the earliest destination of a backward transfer to the last such transfer.
 */
function loopBranches(view: Layout, name: string): { branches: Branch[]; span: number } {
  const items = owned(view, name);
  const backward = items.flatMap((item) => {
    const instruction = item.instruction;
    if (instruction === undefined) return [];
    if (instruction.mode === "relative") {
      const branch = branchAt(view, item);
      return branch.target <= item.address ? [{ from: item.address, to: branch.target }] : [];
    }
    if (instruction.mnemonic === "jmp" && instruction.address !== undefined)
      return instruction.address <= item.address &&
        items.some((other) => other.address === instruction.address)
        ? [{ from: item.address, to: instruction.address }]
        : [];
    return [];
  });
  expect(backward.length, `a loop in ${name}:\n${listing(items)}`).toBeGreaterThan(0);
  const start = Math.min(...backward.map(({ to }) => to));
  const end = Math.max(...backward.map(({ from }) => from));
  const branches = items
    .filter(
      (item) =>
        item.instruction?.mode === "relative" && item.address >= start && item.address <= end,
    )
    .map((item) => branchAt(view, item));
  return { branches, span: end + 3 - start };
}

/**
 * Whether placing some subset of the movable functions directly in front of
 * the hot routine, and the rest behind it, keeps every loop branch on one
 * page. The routine keeps its own internal layout, and every function keeps
 * its emitted size.
 */
function avoidable(view: Layout, branches: readonly Branch[], entry: number): boolean {
  const sizes = MOVABLE.map((name) => owned(view, name));
  const before = sizes
    .filter((items) => items.length > 0 && items[0]!.address < entry)
    .reduce((total, items) => total + items.reduce((sum, item) => sum + item.size, 0), 0);
  const base = entry - before;
  const totals = sizes.map((items) => items.reduce((sum, item) => sum + item.size, 0));
  for (let subset = 0; subset < 1 << totals.length; subset += 1) {
    const shift = totals.reduce(
      (sum, size, index) => (subset & (1 << index) ? sum + size : sum),
      0,
    );
    const moved = base + shift - entry;
    if (branches.every(({ address, target }) => !crosses(address + moved, target + moved)))
      return true;
  }
  return false;
}

describe("hot loop branches and routine order", () => {
  describe.each(COSTED)("%s", (mode) => {
    it.each(VARIANTS)(
      "should keep the hot loop's branches on their own page with a front of %i stores",
      async (count) => {
        const artifacts = await build(hotSource(count), mode);
        const view = layout(artifacts);
        const total = view.items.reduce((sum, item) => sum + item.size, 0);
        expect.soft(view.padding, "image bytes outside every instruction and data item").toBe(0);
        expect.soft(view.imageBytes, "image size against the sum of its parts").toBe(total);

        const entry = linkedRoutine(artifacts, "hot").entry;
        const { branches } = loopBranches(view, "hot");
        expect(
          branches.length,
          `branches in the hot loop:\n${listing(owned(view, "hot"))}`,
        ).toBeGreaterThan(0);
        // The witness is built so that some order always avoids a crossing;
        // this check says so plainly if a future layout ever breaks that.
        expect(avoidable(view, branches, entry), "some order keeps the loop on one page").toBe(
          true,
        );
        const crossing = branches.filter(({ address, target }) => crosses(address, target));
        expect
          .soft(
            crossing.map(
              ({ address, target, text }) =>
                `$${address.toString(16)} -> $${target.toString(16)}  ${text}`,
            ),
            `hot loop branches crossing a page:\n${listing(owned(view, "hot"))}`,
          )
          .toEqual([]);
      },
      60_000,
    );
  });
});

describe("a loop longer than a page", () => {
  it.each(COSTED)("should still build and run correctly in %s", async (mode) => {
    const artifacts = await build(LONG_SOURCE, mode);
    const view = layout(artifacts);
    const { span } = loopBranches(view, "long");
    expect(span, "the loop body really is longer than a page").toBeGreaterThan(256);
    expect(view.padding).toBe(0);

    const cells = Array.from({ length: LONG_CELLS }, (_, cell) => 0xc100 + cell);
    const initial = new Map(cells.map((address, cell) => [address, 0x10 + cell * 7]));
    const { memory } = evaluate(namedRoutine(artifacts, "long"), initial);
    // Each cell gains 0 + 1 + ... + 5 = 15.
    const added = (LONG_TRIPS * (LONG_TRIPS - 1)) / 2;
    expect(cells.map((address) => memory.get(address))).toEqual(
      cells.map((address) => (initial.get(address)! + added) & 0xff),
    );
  });
});
