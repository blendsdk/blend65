import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { analyzeProject } from "../frontend/service.js";
import { collectSourceLoopNesting } from "../semantic/fixed-loop-facts.js";
import * as localLifetimes from "../semantic/local-storage-lifetimes.js";
import type { ValueLifetime } from "../semantic/whole-program.js";
import { buildProject } from "../services/services.js";
import { closeCanonicalStorage } from "../services/size-selection.js";
import {
  markEmptiedTemporaries,
  soleTemporaryBytes,
  sourceReads,
  windowCovered,
} from "./copy-forward-source-reads.js";
import { bindingLabel } from "./lower-control.js";
import type { MachineFunction, MachineInstruction, MachineProgram } from "./machine-types.js";
import { deriveOptimizationFacts } from "./optimization-facts.js";

/**
 * A value parked in a temporary and read once should be read where it lives,
 * unless something could change that place before the delayed read. Each case
 * below pairs a program that takes the rewrite with one where taking it would
 * deliver the wrong value, and checks the delivered value by running the
 * generated straight-line code symbolically.
 */

afterEach(() => vi.restoreAllMocks());

/** Shared declarations; every case function adds its own body. */
const PRELUDE = `module Game;
struct Pair { x: word; y: word; }
let g: word;
let result: word;
let result2: word;
let counter: word = 0;
function touch(): void { poke($C1F0, peek($C1F0) + 1); }
function pair2(a: word, b: word): void { result = a; result2 = b; }
`;

/** Checked source, its optimization facts, its canonical optimized lowering and its requests. */
function lowered(source: string) {
  const { checked: fixture } = effectFixture(source, "size", false);
  const analyzed = analyzeProject(fixture.snapshot);
  if (analyzed.kind !== "complete") throw new Error("Missing checked source");
  const checked = {
    ...fixture,
    loopNesting: collectSourceLoopNesting(fixture.program, analyzed.program),
  };
  const facts = deriveOptimizationFacts({ checked, mode: "size" });
  const storage = closeCanonicalStorage(checked, facts);
  if (storage.kind !== "complete") throw new Error(JSON.stringify(storage));
  const program = storage.value.lowered.program;
  const requests = [...storage.value.lowered.inventory.requests, ...program.requiredStorage];
  return { checked, facts, program, requests };
}

/** One emitted body by its source name. */
function body(program: MachineProgram, name: string): MachineFunction {
  const found = program.functions.find((fn) => fn.sourceName?.split(".").at(-1) === name);
  if (found === undefined) throw new Error(`Missing ${name}`);
  return found;
}

/** The straight-line instructions of a single-block body. */
function straight(fn: MachineFunction): readonly MachineInstruction[] {
  expect(fn.blocks.map((block) => block.terminator.kind)).not.toContain("branch");
  return fn.blocks.flatMap((block) => block.instructions);
}

/** A memory cell named by request identity or label, never by a placed address. */
function cell(instruction: MachineInstruction): string | null {
  const operand = instruction.operand;
  if (operand?.kind === "storage" && operand.addressByte === undefined)
    return `${operand.requestId}+${operand.offset ?? 0}`;
  if (operand?.kind === "label" && operand.addressByte === undefined)
    return `${operand.label}+${operand.offset ?? 0}`;
  return null;
}

/** Requests whose address some instruction forms, which a pointer may then reach. */
function addressed(program: MachineProgram): ReadonlySet<string> {
  const found = new Set<string>();
  for (const fn of program.functions)
    for (const block of fn.blocks)
      for (const instruction of block.instructions)
        if (
          instruction.operand?.kind === "storage" &&
          instruction.operand.addressByte !== undefined
        )
          found.add(instruction.operand.requestId);
  return found;
}

/**
 * Run a straight-line body over symbolic memory and return every cell it
 * leaves. A volatile read yields the name of the address read. A call
 * overwrites each cell its callee stores to, and through a pointer every
 * cell whose address is formed, with `clobbered`.
 */
function run(program: MachineProgram, fn: MachineFunction): ReadonlyMap<string, string> {
  const memory = new Map<string, string>();
  const registers: Record<"a" | "x" | "y", string> = { a: "?", x: "?", y: "?" };
  const pointed = addressed(program);
  const read = (instruction: MachineInstruction): string => {
    const operand = instruction.operand;
    if (operand?.kind === "immediate") return `#${operand.value}`;
    if (operand?.kind === "absolute") return `$${operand.value.toString(16)}`;
    const name = cell(instruction);
    if (name === null) return "?";
    return memory.get(name) ?? `init:${name}`;
  };
  const clobber = (callee: MachineFunction, seen: Set<string>) => {
    if (seen.has(callee.id)) return;
    seen.add(callee.id);
    for (const block of callee.blocks)
      for (const instruction of block.instructions) {
        const name = cell(instruction);
        if (["sta", "stx", "sty", "inc", "dec"].includes(instruction.opcode) && name !== null)
          memory.set(name, "clobbered");
        if (instruction.operand?.kind === "indirect-y" && instruction.opcode.startsWith("st"))
          for (const [key] of memory)
            if ([...pointed].some((id) => key.startsWith(`${id}+`))) memory.set(key, "clobbered");
        if (instruction.opcode === "jsr" && instruction.operand?.kind === "label") {
          const label = instruction.operand.label;
          const next = program.functions.find((candidate) => candidate.id === label);
          if (next !== undefined) clobber(next, seen);
        }
      }
  };
  for (const instruction of straight(fn)) {
    const op = instruction.opcode;
    if (op === "lda" || op === "ldx" || op === "ldy")
      registers[op[2] as "a" | "x" | "y"] = read(instruction);
    else if (op === "sta" || op === "stx" || op === "sty") {
      const name = cell(instruction);
      if (name !== null) memory.set(name, registers[op[2] as "a" | "x" | "y"]);
    } else if (op === "tax") registers.x = registers.a;
    else if (op === "txa") registers.a = registers.x;
    else if (op === "jsr" || op === "jmp") {
      const label = instruction.operand?.kind === "label" ? instruction.operand.label : "";
      const callee = program.functions.find((candidate) => candidate.id === label);
      if (callee !== undefined) {
        // Parameter cells the caller just delivered are what the callee receives.
        if (op === "jmp") break;
        clobber(callee, new Set());
      }
      registers.a = "clobbered";
      registers.x = "clobbered";
      registers.y = "clobbered";
    } else if (instruction.defines.registers.includes("a"))
      registers.a = `${op}(${read(instruction)})`;
  }
  return memory;
}

/** The two bytes a body leaves in one parameter of `pair2`, low byte first. */
function delivered(program: MachineProgram, memory: ReadonlyMap<string, string>, index: number) {
  const callee = body(program, "pair2");
  const owner = callee.sourceFunction!.span;
  const prefix = `${owner.sourceId}:${owner.start}:${owner.end}:parameter:`;
  const homes = [
    ...new Set(
      [...memory.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(0, key.lastIndexOf("+"))),
    ),
  ].sort((left, right) => Number(left.split(":").at(-2)) - Number(right.split(":").at(-2)));
  const home = homes[index]!;
  return [memory.get(`${home}+0`), memory.get(`${home}+1`)];
}

/** The two bytes a body leaves in one module variable, low byte first. */
function moduleWord(
  checked: ReturnType<typeof lowered>["checked"],
  memory: ReadonlyMap<string, string>,
  name: string,
) {
  const global = checked.program.semantic.globals.find(
    (entry) => checked.bindingNames.get(bindingIdentityKey(entry.id))?.endsWith(name) === true,
  );
  if (global === undefined) throw new Error(`Missing ${name}`);
  const label = bindingLabel("global", global.id);
  return [memory.get(`${label}+0`), memory.get(`${label}+1`)];
}

/** Whether any byte of a lowering temporary is stored and read back after the first call. */
function parks(fn: MachineFunction): boolean {
  const stored = new Set<string>();
  const code = straight(fn);
  for (const instruction of code.slice(code.findIndex(({ opcode }) => opcode === "jsr") + 1)) {
    const name = cell(instruction);
    if (name === null || !name.startsWith("machine:")) continue;
    if (instruction.opcode.startsWith("st")) stored.add(name);
    else if (stored.has(name)) return true;
  }
  return false;
}

/**
 * The unoptimized lowering of a source, which is the parked program before any
 * cleanup, and the source-reread rewrite applied to it or to an edited copy of it.
 */
function draft(source: string) {
  const { checked, facts } = lowered(source);
  const unoptimized = closeCanonicalStorage(checked);
  if (unoptimized.kind !== "complete") throw new Error(JSON.stringify(unoptimized));
  const program = unoptimized.value.lowered.program;
  const semanticFor = (fn: MachineFunction) =>
    [...facts.functions.keys()].find(
      (candidate) =>
        fn.sourceFunction !== undefined &&
        bindingIdentityKey(candidate.id) === bindingIdentityKey(fn.sourceFunction),
    );
  const rewrite = (edited: MachineProgram, cut?: (life: ValueLifetime) => ValueLifetime) => {
    const result = sourceReads(
      {
        cpu: checked.profile.cpu,
        program: edited,
        source: checked.program,
        requests: [...unoptimized.value.lowered.inventory.requests, ...edited.requiredStorage],
        lifetimes: (fn) => {
          const real = facts.functions.get(fn)?.lifetimes;
          return cut === undefined || real === undefined
            ? real
            : new Map([...real].map(([key, life]) => [key, cut(life)]));
        },
        semanticFor,
      },
      edited.functions.filter((fn) => semanticFor(fn) !== undefined),
    );
    return { sites: result.applied.flatMap((rule) => rule.changed), functions: result.functions };
  };
  const requests = (edited: MachineProgram) => [
    ...unoptimized.value.lowered.inventory.requests,
    ...edited.requiredStorage,
  ];
  return { program, rewrite, requests };
}

/** A copy of a program with one body's first block rebuilt by `edit`. */
function editBlock(
  program: MachineProgram,
  name: string,
  edit: (code: MachineInstruction[]) => MachineInstruction[],
): MachineProgram {
  const target = body(program, name);
  const [first, ...rest] = target.blocks;
  const changed = {
    ...target,
    blocks: [{ ...first!, instructions: edit([...first!.instructions]) }, ...rest],
  };
  return { ...program, functions: program.functions.map((fn) => (fn === target ? changed : fn)) };
}

/** Position of the first store into a lowering temporary after the body's first call. */
function firstParkedStore(code: readonly MachineInstruction[]): number {
  const call = code.findIndex((instruction) => instruction.opcode === "jsr");
  return code.findIndex(
    (instruction, at) =>
      at > call &&
      instruction.opcode === "sta" &&
      cell(instruction)?.startsWith("machine:") === true,
  );
}

describe("a parked field read where it lives", () => {
  const source = `${PRELUDE}
function fieldCopy(): void {
  let p: Pair = { x: peekw($C000), y: peekw($C002) };
  touch();
  result = p.x;
}
function main(): void { fieldCopy(); }`;

  it("should copy the field straight to the module variable with no temporary", () => {
    const { checked, program } = lowered(source);
    const fn = body(program, "fieldCopy");
    expect(parks(fn)).toBe(false);
    expect(moduleWord(checked, run(program, fn), "result")).toEqual(["$c000", "$c001"]);
  });

  it("should keep a temporary that a second instruction reads", () => {
    const parked = draft(source);
    expect(parked.rewrite(parked.program).sites.length).toBeGreaterThan(0);
    // Read twice, the parked byte has a reader the rewrite would leave unfed.
    const edited = editBlock(parked.program, "fieldCopy", (code) => {
      const store = firstParkedStore(code);
      const read = code.findIndex(
        (instruction, at) => at > store && cell(instruction) === cell(code[store]!),
      );
      return [...code.slice(0, -1), code[read]!, code.at(-1)!];
    });
    const sites = parked.rewrite(edited).sites;
    const store = firstParkedStore(body(edited, "fieldCopy").blocks[0]!.instructions);
    expect(sites.map(({ index }) => index)).not.toContain(store);
  });

  it("should keep the producer load while the next instruction still reads its register", () => {
    const parked = draft(source);
    const edited = editBlock(parked.program, "fieldCopy", (code) => {
      const store = firstParkedStore(code);
      const tax = {
        ...code[store]!,
        opcode: "tax",
        mode: "implied",
        operand: null,
        uses: { registers: ["a" as const], flags: [] },
        defines: { registers: ["x" as const], flags: ["n" as const, "z" as const] },
        memory: [],
        cost: { bytes: 1, minCycles: 2, maxCycles: 2 },
      };
      return [...code.slice(0, store + 1), tax, ...code.slice(store + 1)];
    });
    const code = body(edited, "fieldCopy").blocks[0]!.instructions;
    const store = firstParkedStore(code);
    const rewritten = parked
      .rewrite(edited)
      .functions.find((fn) => fn.id === body(edited, "fieldCopy").id)!;
    const after = rewritten.blocks[0]!.instructions;
    const tax = after.findIndex((instruction) => instruction.opcode === "tax");
    expect(after[tax - 1]).toEqual(code[store - 1]);
    // The parked store itself is gone: the rewrite did happen.
    expect(after).not.toContain(code[store]);
  });

  it("should not cross a call into a body that writes the record directly", () => {
    // A callee that stores into the caller's record by its own identity, as
    // a record selected for direct addressing is, lands its write while the
    // caller waits at the call.
    const parked = draft(source);
    const fieldCopy = body(parked.program, "fieldCopy").blocks[0]!.instructions;
    const store = firstParkedStore(fieldCopy);
    const producer = fieldCopy[store - 1]!;
    const call = fieldCopy.find((instruction) => instruction.opcode === "jsr")!;
    const writer = {
      ...producer,
      opcode: "sta",
      uses: { registers: ["a" as const], flags: [] },
      defines: { registers: [], flags: [] },
    };
    const withWriter = editBlock(parked.program, "touch", (code) => [writer, ...code]);
    const insertCall = (program: MachineProgram) =>
      editBlock(program, "fieldCopy", (code) => [
        ...code.slice(0, store + 1),
        call,
        ...code.slice(store + 1),
      ]);
    // The same call into a body that leaves the record alone is crossed.
    expect(parked.rewrite(insertCall(parked.program)).sites.map(({ index }) => index)).toContain(
      store,
    );
    expect(parked.rewrite(insertCall(withWriter)).sites.map(({ index }) => index)).not.toContain(
      store,
    );
  });
});

describe("a write to the source between the store and the delayed read", () => {
  // The second field of the new record reads p.x after the first field has
  // already overwritten it, so that byte must stay parked.
  const source = `${PRELUDE}
function swap(): void {
  let p: Pair = { x: peekw($C000), y: peekw($C002) };
  touch();
  p = { x: p.y, y: p.x };
  result = p.x;
  result2 = p.y;
}
function main(): void { swap(); }`;

  it("should keep the old value and swap the fields", () => {
    const { checked, program } = lowered(source);
    const fn = body(program, "swap");
    const memory = run(program, fn);
    expect(moduleWord(checked, memory, "result")).toEqual(["$c002", "$c003"]);
    expect(moduleWord(checked, memory, "result2")).toEqual(["$c000", "$c001"]);
    expect(parks(fn)).toBe(true);
  });
});

describe("a source whose address is formed", () => {
  // `reset2` changes p.x through its borrowed record while the first argument
  // waits in its stage; the stage must hold the value read before the call.
  const source = `${PRELUDE}
function reset2(p: Pair): word { p.x = $0707; return 1; }
function aliased(): void {
  let p: Pair = { x: peekw($C000), y: peekw($C002) };
  touch();
  pair2(p.x, reset2(p));
}
function main(): void { aliased(); }`;

  it("should deliver the field as it was before the call wrote it", () => {
    const { program } = lowered(source);
    const fn = body(program, "aliased");
    expect(delivered(program, run(program, fn), 0)).toEqual(["$c000", "$c001"]);
  });

  it("should not read the field again past a write through a pointer", () => {
    // The field-load temporary's own window holds no call, so it is taken.
    // A store through a pointer in that window could land in p and is refused.
    const parked = draft(source);
    const code = body(parked.program, "aliased").blocks[0]!.instructions;
    const store = firstParkedStore(code);
    expect(parked.rewrite(parked.program).sites.map(({ index }) => index)).toContain(store);
    const pointerWrite = body(parked.program, "reset2")
      .blocks.flatMap((block) => block.instructions)
      .find(
        (instruction) => instruction.operand?.kind === "indirect-y" && instruction.opcode === "sta",
      );
    if (pointerWrite === undefined) throw new Error("Missing store through the borrowed record");
    // Attributed to the window's own operation, so only the write itself decides.
    const edited = editBlock(parked.program, "aliased", (current) => [
      ...current.slice(0, store + 1),
      { ...pointerWrite, source: current[store]!.source },
      ...current.slice(store + 1),
    ]);
    expect(parked.rewrite(edited).sites.map(({ index }) => index)).not.toContain(store);
  });

  // Each form names only the temporary's first byte but may touch others: the
  // pointer and jump forms fetch the byte after it, and an indexed form reaches
  // whichever byte the index selects. An opcode outside the known one-byte list
  // is refused too, whatever its mode, until its footprint is known.
  it.each([
    { form: "a pointer dereference", opcode: "lda", mode: "indirect-y", pointer: true },
    { form: "an indirect jump", opcode: "jmp", mode: "indirect", pointer: false },
    { form: "an indexed read", opcode: "lda", mode: "absolute-x", pointer: false },
    { form: "an indexed write", opcode: "sta", mode: "absolute-y", pointer: false },
    { form: "an unlisted opcode", opcode: "lax", mode: "storage", pointer: false },
  ])(
    "should keep a temporary's second byte when $form names the temporary",
    ({ opcode, mode, pointer }) => {
      const parked = draft(source);
      const code = body(parked.program, "aliased").blocks[0]!.instructions;
      const low = code[firstParkedStore(code)]!;
      if (low.operand?.kind !== "storage") throw new Error("Missing parked store");
      const temporary = low.operand.requestId;
      const high = code.findIndex(
        (instruction) =>
          instruction.opcode === "sta" &&
          instruction.operand?.kind === "storage" &&
          instruction.operand.requestId === temporary &&
          instruction.operand.offset === 1,
      );
      /** Whether the rewritten body still stores the temporary's high byte. */
      const keepsHigh = (program: MachineProgram) =>
        parked
          .rewrite(program)
          .functions.find((fn) => fn.sourceName?.endsWith(".aliased") === true)!
          .blocks[0]!.instructions.some(
            (instruction) =>
              instruction.opcode === "sta" &&
              instruction.operand?.kind === "storage" &&
              instruction.operand.requestId === temporary &&
              instruction.operand.offset === 1,
          );
      expect(keepsHigh(parked.program)).toBe(false);
      const use: MachineInstruction = {
        ...code[high + 1]!,
        opcode,
        mode,
        operand: pointer
          ? { kind: "indirect-y", requestId: temporary, offset: 0 }
          : { kind: "storage", requestId: temporary, offset: 0 },
        memory: [],
      };
      const edited = editBlock(parked.program, "aliased", (current) => [...current, use]);
      expect(keepsHigh(edited)).toBe(true);
      // The held-reload rule's own count must see the dereference the same way.
      const sole = (program: MachineProgram) =>
        soleTemporaryBytes(parked.requests(program), [program.startup, ...program.functions]);
      expect(sole(parked.program).has(`${temporary}:1`)).toBe(true);
      expect(sole(edited).has(`${temporary}:1`)).toBe(false);
    },
  );
});

describe("a function value called through a jump thunk", () => {
  // The call jumps through the variable's home, `JMP (h)`, after the comparison
  // read its high byte: that byte has exactly one store and one plain read.
  const source = `module Game;
let result: byte;
let flag: byte;
function a(): byte { return peek($C000); }
function b(): byte { return peek($C001) + 1; }
function pick(): fn(): byte { if (flag != 0) { return &a; } return &b; }
function main(): void {
  let h: fn(): byte = pick();
  if (word(h) > $1000) { result = h(); }
}`;

  it("should count the thunk's indirect jump as a use of the vector's second byte", () => {
    const { program, requests } = lowered(source);
    const jumps = [program.startup, ...program.functions].flatMap((fn) =>
      fn.blocks.flatMap(({ instructions }) =>
        instructions.filter(
          ({ opcode, mode, operand }) =>
            opcode === "jmp" && mode === "indirect" && operand?.kind === "storage",
        ),
      ),
    );
    expect(jumps).toHaveLength(1);
    const jump = jumps[0]!;
    if (jump.operand?.kind !== "storage" || (jump.operand.offset ?? 0) !== 0)
      throw new Error("Missing jump vector");
    const vector = jump.operand.requestId;
    // Lowering jumps through a named variable today, which neither rule ever
    // removes. Treated as a temporary, only the jump's own form can refuse it.
    const asTemporary = requests.map((request) =>
      request.id === vector ? { ...request, binding: null } : request,
    );
    const sole = (edited: MachineProgram) =>
      soleTemporaryBytes(asTemporary, [edited.startup, ...edited.functions]);
    expect(sole(program).has(`${vector}:1`)).toBe(false);
    // The same references with a plain read in place of the jump qualify.
    const plain = (fn: MachineFunction): MachineFunction => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((instruction) =>
          instruction === jump ? { ...instruction, opcode: "lda", mode: "storage" } : instruction,
        ),
      })),
    });
    const read = { ...program, functions: program.functions.map(plain) };
    expect(sole(read).has(`${vector}:1`)).toBe(true);
  });
});

describe("a module variable that a call in the window writes", () => {
  const source = `${PRELUDE}
function bump(): word { g = $0909; return 2; }
function called(): void {
  g = peekw($C004);
  pair2(g, bump());
}
function main(): void { called(); }`;

  it("should deliver the variable as it was before the call", () => {
    const { program } = lowered(source);
    const fn = body(program, "called");
    expect(delivered(program, run(program, fn), 0)).toEqual(["$c004", "$c005"]);
  });
});

describe("a pointer temporary dereferenced by a copy loop", () => {
  const source = `module Game;
struct Snapshot { rows: byte[8]; raw1: byte; raw2: byte; quality: byte; }
function sample(): Snapshot {
  return { rows: [$13, $27, $3B, $4F, $63, $77, $8B, $9F], raw1: $42, raw2: $68, quality: $AC };
}
function query(snapshot: const Snapshot, column: byte): byte {
  return snapshot.rows[column & 7];
}
place(at: $3300) let qualityOut: byte;
place(at: $3301) let queryOut: byte;
place(at: $3303) let markerOut: byte;
function main(): void {
  markerOut = peek($3302);
  let snapshot: Snapshot = sample();
  qualityOut = snapshot.quality;
  queryOut = query(snapshot, 0);
}`;

  /** The published assembly of one routine of a speed build. */
  async function routine(name: string): Promise<string[]> {
    const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "pointer-temporary-"));
    try {
      await mkdir(join(root, "src"));
      await writeFile(join(root, "src/game.blend"), source);
      const project = join(root, "blend65.json");
      await writeFile(
        project,
        JSON.stringify({
          schemaVersion: 1,
          name: "pointer-temporary",
          sourceRoot: "src",
          entry: "Game",
          target: "c64-pal-prg-kernal-6581",
          assetPaths: [],
          outDir: "out",
        }),
      );
      const built = await buildProject({ project, optimization: "speed" });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const lines = (await readFile(join(built.generation.directory, ".asm"), "utf8")).split("\n");
      const start = lines.findIndex((line) => line.includes(`; routine "Game.${name}"`));
      const end = lines.findIndex((line, index) => index > start && line.includes('; routine "'));
      return lines.slice(start, end < 0 ? lines.length : end).map((line) => line.trim());
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  it("should keep both pointer bytes stored before the dereference", async () => {
    const code = await routine("sample");
    const pointers = new Set(
      code.flatMap((line) => {
        const match = /\(\$([0-9a-f]{2})\),y$/u.exec(line);
        return match === null ? [] : [Number.parseInt(match[1]!, 16)];
      }),
    );
    expect(pointers.size).toBeGreaterThan(0);
    const hex = (value: number) => value.toString(16).padStart(2, "0");
    // The indirect operand names only the low byte, yet the CPU reads both.
    for (const pointer of pointers)
      for (const address of [pointer, pointer + 1])
        expect(
          code.some((line) => new RegExp(`^st[axy](\\+1)? \\$${hex(address)}$`, "u").test(line)),
          `$${hex(address)} is stored`,
        ).toBe(true);
  }, 120_000);
});

describe("hardware and placed reads", () => {
  const source = `${PRELUDE}
function bump(): word { g = $0909; return 2; }
function called(): void { pair2(peekw($D000), bump()); }
function main(): void { called(); }`;

  it("should read each hardware byte exactly once, before the call", () => {
    const { program } = lowered(source);
    const fn = body(program, "called");
    const code = straight(fn);
    const reads = (address: number) =>
      code.filter(
        (instruction) =>
          instruction.opcode.startsWith("ld") &&
          instruction.operand?.kind === "absolute" &&
          instruction.operand.value === address,
      );
    // Reading a register again could see a different value and repeats the access.
    expect(reads(0xd000)).toHaveLength(1);
    expect(reads(0xd001)).toHaveLength(1);
    const call = code.findIndex((instruction) => instruction.opcode === "jsr");
    expect(code.indexOf(reads(0xd001)[0]!)).toBeLessThan(call);
    expect(delivered(program, run(program, fn), 0)).toEqual(["$d000", "$d001"]);
  });

  /**
   * Where the high byte of a masked word copy is loaded, relative to the store
   * of the result's low byte: "before" in source order, "after" when the load
   * was moved to the delayed read. No call sits in the window. The result is a
   * placed variable, so the copy is never computed straight into it and only
   * the read can move.
   */
  function highByteLoad(declaration: string): "before" | "after" {
    const { checked, program } = lowered(`${PRELUDE}
${declaration}
place(at: $C200) let out: word;
function called(): void { out = sprite & $FFF8; }
function main(): void { called(); }`);
    const global = checked.program.semantic.globals.find(
      (entry) =>
        checked.bindingNames.get(bindingIdentityKey(entry.id))?.endsWith("sprite") === true,
    );
    const label = bindingLabel("global", global!.id);
    const code = straight(body(program, "called"));
    const high = code.findIndex(
      (instruction) =>
        instruction.opcode.startsWith("ld") &&
        instruction.operand?.kind === "label" &&
        instruction.operand.label === label &&
        instruction.operand.offset === 1,
    );
    const lowStore = code.findIndex(
      (instruction) =>
        instruction.opcode.startsWith("st") &&
        instruction.operand?.kind === "label" &&
        instruction.operand.label !== label &&
        (instruction.operand.offset ?? 0) === 0,
    );
    expect(high).toBeGreaterThanOrEqual(0);
    return high < lowStore ? "before" : "after";
  }

  it("should move the read of an ordinary module variable to the delayed read", () => {
    expect(highByteLoad("let sprite: word;")).toBe("after");
  });

  it("should keep the read of a placed variable where the source reads it", () => {
    // A placed variable is a fixed address other code or a device may share,
    // so its accesses keep their source order even with no write in the window.
    expect(highByteLoad("place(at: $C100) let sprite: word;")).toBe("before");
  });
});

describe("a volatile read of a module array", () => {
  const source = `${PRELUDE}
let buf: byte[4];
function fill(): void { buf[0] = peek($C000); buf[1] = peek($C001); }
function sum(): void { result = word(peek(&buf[0])) + word(peek(&buf[1])); }
function main(): void { fill(); sum(); }`;

  it("should read each byte exactly once and in source order", () => {
    const { checked, program } = lowered(source);
    const global = checked.program.semantic.globals.find(
      (entry) => checked.bindingNames.get(bindingIdentityKey(entry.id))?.endsWith("buf") === true,
    );
    const label = bindingLabel("global", global!.id);
    const code = straight(body(program, "sum"));
    const reads = (offset: number) =>
      code.filter(
        (instruction) =>
          instruction.opcode !== "sta" &&
          instruction.operand?.kind === "label" &&
          instruction.operand.label === label &&
          (instruction.operand.offset ?? 0) === offset,
      );
    // peek is a volatile access: its count and order are observable. Moving
    // the first read to its delayed use would put it after the second read.
    expect(reads(0)).toHaveLength(1);
    expect(reads(1)).toHaveLength(1);
    expect(code.indexOf(reads(0)[0]!)).toBeLessThan(code.indexOf(reads(1)[0]!));
  });

  it("should not move a load whose own access is volatile", () => {
    // Today a volatile load also carries raw origins, which refuse it first.
    // This load has only the volatile access, so that check alone decides.
    const parked = draft(`${PRELUDE}
let sprite: word;
function called(): void { result = sprite & $FFF8; }
function main(): void { called(); }`);
    const code = body(parked.program, "called").blocks[0]!.instructions;
    const highLoad = (instruction: MachineInstruction | undefined) =>
      instruction?.operand?.kind === "label" && instruction.operand.offset === 1
        ? instruction.operand.label
        : null;
    const store = code.findIndex(
      (instruction, at) =>
        instruction.opcode === "sta" &&
        cell(instruction)?.startsWith("machine:") === true &&
        highLoad(code[at - 1]) !== null,
    );
    expect(store).toBeGreaterThan(0);
    const label = highLoad(code[store - 1])!;
    const temporary = cell(code[store]!)!;
    const keeps = (program: MachineProgram) =>
      parked
        .rewrite(program)
        .functions.find((fn) => fn.sourceName?.endsWith(".called") === true)!
        .blocks[0]!.instructions.some(
          (instruction) => instruction.opcode === "sta" && cell(instruction) === temporary,
        );
    expect(keeps(parked.program)).toBe(false);
    const edited = editBlock(parked.program, "called", (current) =>
      current.map((instruction, at) =>
        at === store - 1
          ? {
              ...instruction,
              memory: [
                {
                  kind: "read" as const,
                  address: { kind: "symbolic" as const, label, offset: 1 },
                  width: 1 as const,
                  volatile: true,
                  order: 0,
                },
              ],
            }
          : instruction,
      ),
    );
    expect(keeps(edited)).toBe(true);
  });
});

describe("a module variable an interrupt handler writes through a called function", () => {
  /** The masked copy, with or without an installed handler that changes `g`. */
  const source = (handler: boolean) => `module Game;
${handler ? "import { setIRQ, restoreIRQ } from c64.system;" : ""}
let g: word;
let result: word;
function touch(): void { poke($C1F0, peek($C1F0) + 1); }
function setG(): void { g = g + 1; }
${handler ? "interrupt function tick(): void { setG(); }" : ""}
function masked(): void {
  g = peekw($C004);
  touch();
  result = g & $FFF8;
}
function main(): void {
  ${handler ? "setIRQ(&tick);" : "setG();"}
  masked();
  ${handler ? "restoreIRQ();" : ""}
}`;

  /** How the high byte of `result` is filled: from `g` itself or from a temporary. */
  function highByteSource(handler: boolean): string {
    const { program } = lowered(source(handler));
    const code = straight(body(program, "masked"));
    const store = code.findIndex(
      (instruction) =>
        instruction.opcode === "sta" &&
        instruction.operand?.kind === "label" &&
        instruction.operand.offset === 1 &&
        code.slice(0, code.indexOf(instruction)).some((earlier) => earlier.opcode === "jsr"),
    );
    const load = code[store - 1]!;
    return load.operand?.kind === "label" ? "variable" : "temporary";
  }

  it("should read the high byte where it lives when no interrupt code exists", () => {
    expect(highByteSource(false)).toBe("variable");
  });

  it("should keep the high byte parked once a handler may change the word", () => {
    // Read later, the high byte could come from after a handler's write while
    // the low byte came from before it: a word mixing two values.
    expect(highByteSource(true)).toBe("temporary");
  });
});

describe("a chain from the source through two temporaries", () => {
  // p.x is parked in a field-load temporary, copied into an argument stage,
  // held across `bump()`, and only then delivered. Both links go.
  const source = `${PRELUDE}
function bump(): word { counter += 3; return counter; }
function chain(): void {
  let p: Pair = { x: peekw($C000), y: peekw($C002) };
  touch();
  pair2(p.x, bump());
}
function main(): void { chain(); }`;

  it("should deliver the field from its own home after the call", () => {
    const { program } = lowered(source);
    const fn = body(program, "chain");
    expect(delivered(program, run(program, fn), 0)).toEqual(["$c000", "$c001"]);
    const code = straight(fn);
    const call = code.findLastIndex((instruction) => instruction.opcode === "jsr");
    const after = code.slice(call + 1).filter((instruction) => instruction.opcode === "lda");
    expect(after.slice(0, 2).map((instruction) => cell(instruction)?.includes(":local:"))).toEqual([
      true,
      true,
    ]);
  });

  /** The window from the first read of p after `touch()` to its delivery after `bump()`. */
  function window() {
    const { facts, program } = lowered(source);
    const fn = body(program, "chain");
    const block = fn.blocks.at(-1)!;
    const code = block.instructions;
    const first = code.findIndex(
      (instruction, at) =>
        at > code.findIndex((step) => step.opcode === "jsr") &&
        cell(instruction)?.includes(":local:") === true,
    );
    const call = code.findLastIndex((instruction) => instruction.opcode === "jsr");
    const last = code.findIndex(
      (instruction, at) => at > call && cell(instruction)?.includes(":local:") === true,
    );
    const semantic = [...facts.functions.keys()].find(
      (candidate) => bindingIdentityKey(candidate.id) === bindingIdentityKey(fn.sourceFunction!),
    )!;
    const operand = code[first]!.operand;
    if (operand?.kind !== "storage") throw new Error("Expected a frame read");
    const lifetimes = facts.functions.get(semantic)!.lifetimes;
    const key = [...lifetimes.keys()].find((candidate) =>
      operand.requestId.endsWith(`:local:${candidate}`),
    )!;
    return {
      instructions: code.slice(first, last + 1),
      label: block.label,
      semantic,
      lifetime: lifetimes.get(key)!,
    };
  }

  it("should find the source occupied over the whole window", () => {
    const { instructions, label, semantic, lifetime } = window();
    expect(windowCovered(instructions, label, semantic, lifetime)).toBe(true);
  });

  it("should refuse a window whose delayed read lies past the source's occupancy", () => {
    // Storage may hand the home to another value at any position the source
    // does not occupy; a read there could see that value instead.
    const { instructions, label, semantic, lifetime } = window();
    const end = instructions.at(-1)!.source!;
    const positions = lifetime.liveAt.filter((position) => {
      const operation = semantic.blocks.find((block) => block.id === position.block)?.operations[
        position.operation
      ];
      return (
        operation === undefined ||
        operation.span.start !== end.start ||
        operation.span.end !== end.end
      );
    });
    const truncated: ValueLifetime = { ...lifetime, liveAt: positions };
    expect(positions.length).toBeLessThan(lifetime.liveAt.length);
    expect(windowCovered(instructions, label, semantic, truncated)).toBe(false);
  });

  it("should keep the temporary when the source's occupancy ends before the delayed read", () => {
    // Occupied only up to the source's own load, every later position is
    // free for another value, so the delayed read must not happen there.
    const parked = draft(source);
    const cut = (life: ValueLifetime): ValueLifetime => ({
      ...life,
      liveAt: life.liveAt.slice(0, 1),
    });
    expect(parked.rewrite(parked.program).sites.length).toBeGreaterThan(0);
    expect(parked.rewrite(parked.program, cut).sites).toEqual([]);
  });

  it("should keep the temporary when only the shorter life of a record ends before the read", () => {
    // Storage prefers that life, and nothing tells it that a read moved.
    const { deriveLocalStorageLifetimes } = localLifetimes;
    const parked = draft(source);
    vi.spyOn(localLifetimes, "shorterObjectLifetimes").mockImplementation(
      (program) =>
        new Map(
          [...deriveLocalStorageLifetimes(program)].map(([key, life]) => [
            key,
            { ...life, liveAt: life.liveAt.slice(0, 1) },
          ]),
        ),
    );
    expect(parked.rewrite(parked.program).sites).toEqual([]);
  });

  it("should refuse a window with an instruction of unknown position", () => {
    const { instructions, label, semantic, lifetime } = window();
    const unknown = [...instructions];
    unknown[1] = { ...unknown[1]!, source: null };
    expect(windowCovered(unknown, label, semantic, lifetime)).toBe(false);
  });
});

describe("temporaries whose copies later proofs recognise", () => {
  /** Requests of one class that some store in a body writes, before and after the rewrite. */
  function parkedRequests(source: string, name: string, kind: (id: string) => boolean) {
    const parked = draft(source);
    const stored = (fn: MachineFunction | undefined) =>
      new Set(
        (fn?.blocks ?? []).flatMap((block) =>
          block.instructions.flatMap((instruction) =>
            instruction.opcode.startsWith("st") &&
            instruction.operand?.kind === "storage" &&
            kind(instruction.operand.requestId)
              ? [instruction.operand.requestId]
              : [],
          ),
        ),
      );
    const before = stored(body(parked.program, name));
    const after = stored(
      parked
        .rewrite(parked.program)
        .functions.find((fn) => fn.sourceName?.split(".").at(-1) === name),
    );
    return { before, after };
  }

  it("should keep the pointer stage that forwards a borrowed record", () => {
    const { before, after } = parkedRequests(
      `${PRELUDE}
function inner(p: Pair): void { result = p.x; }
function outer(p: Pair): void { touch(); inner(p); }
function main(): void { let q: Pair = { x: peekw($C000), y: 1 }; outer(q); }`,
      "outer",
      (id) => id.includes(":aggregate-"),
    );
    // A pointer's materialization is what proves where it points.
    expect(before.size).toBeGreaterThan(0);
    expect(after).toEqual(before);
  });

  it("should keep the snapshot of a record copied through a pointer", () => {
    const { program } = lowered(`module Game;
struct Record { x: byte; y: byte; z: byte; }
struct Kept { before: byte; record: Record; after: byte; }
place(at: $4300) let kept: Kept;
function make(seed: byte): Record { return { x: seed, y: seed + 1, z: seed + 2 }; }
function main(): void {
  let record: Record = make(20);
  kept.record = record;
}`);
    const offsets = straight(body(program, "main")).flatMap((instruction) =>
      instruction.opcode.startsWith("st") &&
      instruction.operand?.kind === "storage" &&
      instruction.operand.requestId.includes(":aggregate-snapshot:")
        ? [instruction.operand.offset ?? 0]
        : [],
    );
    // The copy proof reads the snapshot as one object taken before any store,
    // so every byte of it is still written.
    expect(offsets.sort()).toEqual([0, 1, 2]);
  });
});

describe("a temporary the cleanup leaves without any access", () => {
  const source = `${PRELUDE}
function fieldCopy(): void {
  let p: Pair = { x: peekw($C000), y: peekw($C002) };
  touch();
  result = p.x;
}
function main(): void { fieldCopy(); }`;

  /** Requests one body names by operand or memory effect. */
  const namedBy = (fn: MachineFunction) =>
    new Set(
      fn.blocks.flatMap(({ instructions }) =>
        instructions.flatMap((instruction) => [
          ...(instruction.operand?.kind === "storage" ? [instruction.operand.requestId] : []),
          ...instruction.memory.flatMap(({ address }) =>
            address.kind === "storage" ? [address.requestId] : [],
          ),
        ]),
      ),
    );

  it("should record every emptied temporary as unmaterialized, and only those", () => {
    const parked = draft(source);
    const { program } = lowered(source);
    const before = namedBy(body(parked.program, "fieldCopy"));
    const after = body(program, "fieldCopy");
    const emptied = [...before].filter((id) => !namedBy(after).has(id));
    expect(emptied).toHaveLength(3);
    expect([...(after.unmaterializedHomes ?? [])].sort()).toEqual(emptied.sort());
  });

  it("should not mark a temporary that any body still names", () => {
    const parked = draft(source);
    const fn = body(parked.program, "fieldCopy");
    const temporary = [...namedBy(fn)].find((id) => id.startsWith("machine:"))!;
    const requests = parked.requests(parked.program);
    const bodies = [parked.program.startup, ...parked.program.functions];
    const emptied = new Map([[temporary, fn.id]]);
    // Still named by the parked body itself: no mark.
    const kept = markEmptiedTemporaries(requests, emptied, bodies, [fn]);
    expect(kept[0]!.unmaterializedHomes ?? []).not.toContain(temporary);
    // Named by no body at all: marked in the body that owns it.
    const stripped = {
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.filter(
          (instruction) =>
            !(
              instruction.operand?.kind === "storage" && instruction.operand.requestId === temporary
            ),
        ),
      })),
    };
    const others = bodies.filter((other) => other.id !== fn.id);
    const marked = markEmptiedTemporaries(requests, emptied, [...others, stripped], [stripped]);
    expect(marked[0]!.unmaterializedHomes).toContain(temporary);
    // Debug records look in the owner's body, so another body never takes the mark.
    const touch = body(parked.program, "touch");
    const elsewhere = markEmptiedTemporaries(
      requests,
      new Map([[temporary, touch.id]]),
      [...others, stripped],
      [touch, stripped],
    );
    expect(elsewhere.flatMap((item) => item.unmaterializedHomes ?? [])).not.toContain(temporary);
    // A memory effect in another body still reaches it: no mark.
    const reader: MachineInstruction = {
      ...fn.blocks[0]!.instructions[0]!,
      memory: [
        {
          kind: "read",
          address: { kind: "storage", requestId: temporary, offset: 1 },
          width: 1,
          volatile: false,
          order: 0,
        },
      ],
    };
    const watcher = { ...touch, blocks: [{ ...touch.blocks[0]!, instructions: [reader] }] };
    const watched = markEmptiedTemporaries(
      requests,
      emptied,
      [...others.filter((other) => other.id !== touch.id), watcher, stripped],
      [stripped],
    );
    expect(watched[0]!.unmaterializedHomes ?? []).not.toContain(temporary);
  });
});

describe("a reload whose register still holds the stored byte", () => {
  const source = `module Game;
let score: byte;
function touch(): void { poke($C1F0, peek($C1F0) + 1); }
function decimal(): void {
  let s: byte = peek($C004);
  let t: byte = peek($C005);
  touch();
  score = bcd_add(s, t);
}
function tested(): void {
  let s: byte = peek($C004);
  let t: byte = peek($C005);
  touch();
  if (bcd_add(s, t) == 0) { poke($C300, 1); }
}
function main(): void { decimal(); tested(); }`;

  /** Mnemonics from the closing `CLD` of the decimal add onward, homes by role. */
  function afterDecimal(name: string): string[] {
    const { program } = lowered(source);
    const code = body(program, name).blocks.flatMap((block) => block.instructions);
    return code
      .slice(code.findIndex((instruction) => instruction.opcode === "cld"))
      .slice(0, 4)
      .map((instruction) => {
        const name = cell(instruction);
        if (name === null) return instruction.opcode;
        return `${instruction.opcode} ${name.startsWith("machine:") ? "temporary" : "home"}`;
      });
  }

  it("should store a decimal sum once when nothing reads the reload's flags", () => {
    // The body ends at that store: no temporary, no reload.
    expect(afterDecimal("decimal")).toEqual(["cld", "sta home"]);
  });

  it("should record the temporary the removed pair leaves unused as unmaterialized", () => {
    const parked = body(draft(source).program, "decimal").blocks.flatMap(
      (block) => block.instructions,
    );
    const store = parked[parked.findIndex((instruction) => instruction.opcode === "cld") + 1]!;
    if (store.operand?.kind !== "storage") throw new Error("Missing parked decimal sum");
    const { program } = lowered(source);
    expect(body(program, "decimal").unmaterializedHomes).toContain(store.operand.requestId);
  });

  it("should keep the reload whose flags decide a branch", () => {
    // N and Z after a decimal add describe its binary result, so only the
    // reload states them for the BCD byte the branch tests.
    expect(afterDecimal("tested").slice(0, 3)).toEqual(["cld", "sta temporary", "lda temporary"]);
  });
});
