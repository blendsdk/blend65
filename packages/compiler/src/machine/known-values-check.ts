import { continuationStateCheck } from "./byte-update-continuations.js";
import { blocksOutside } from "./control-walk.js";
import { byteWindowStateMask, machineSuccessors } from "./lower-control.js";
import { temporaryLiveness } from "./known-values-liveness.js";
import type { KnownValueEdit, KnownValueMemory } from "./known-values.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "./machine-types.js";

type Register = "a" | "x" | "y";
/** A backwards query is deliberately independent of the optimizer's forward state. */
interface Point {
  readonly block: MachineBlock;
  readonly index: number;
}
const LOAD: Readonly<Record<string, Register>> = {
  lda: "a",
  ldx: "x",
  ldy: "y",
};
const STORE: Readonly<Record<string, Register>> = {
  sta: "a",
  stx: "x",
  sty: "y",
};
const TRANSFER: Readonly<Record<string, readonly [Register, Register]>> = {
  tax: ["a", "x"],
  tay: ["a", "y"],
  txa: ["x", "a"],
  tya: ["y", "a"],
};
const WRITE = new Set(["sta", "stx", "sty", "inc", "dec", "asl", "lsr", "rol", "ror"]);

function address(i: MachineInstruction, labels: ReadonlyMap<string, number>): number | undefined {
  if (!["absolute", "zero-page"].includes(i.mode)) return undefined;
  const operand = i.operand;
  if (operand?.kind === "absolute") return operand.value;
  if (
    operand?.kind !== "label" ||
    operand.addressByte !== undefined ||
    operand.transform !== undefined ||
    operand.addressTransform !== undefined
  )
    return undefined;
  const base = labels.get(operand.label);
  const value = base === undefined ? undefined : base + (operand.offset ?? 0);
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 && value <= 0xffff
    ? value
    : undefined;
}
function literal(i: MachineInstruction): string | undefined {
  if (i.mode !== "immediate") return undefined;
  const o = i.operand;
  if (o?.kind === "immediate") return `c:${o.value}`;
  if ((o?.kind === "label" || o?.kind === "storage") && o.addressByte !== undefined)
    return `s:${JSON.stringify(o)}`;
  return undefined;
}
function observable(i: MachineInstruction): boolean {
  return (
    i.memory.some((m) => m.volatile) ||
    i.observerOrigins?.some((o) => o.kind === "raw" && o.byte !== null) === true
  );
}
/** Unknown writes, port changes and calls end every backwards memory proof. */
function writes(i: MachineInstruction, a: number, labels: ReadonlyMap<string, number>): boolean {
  if (["jsr", "brk", "rti", "plp"].includes(i.opcode)) return true;
  if (i.memory.some((m) => m.kind === "write" && m.address.kind !== "absolute")) return true;
  if (!WRITE.has(i.opcode) || i.mode === "accumulator") return false;
  const target = address(i, labels);
  return target === undefined || target < 2 || target === a;
}
/**
 * Compare runtime instruction identity; costs and addresses of code blocks may be recomputed.
 * @example const kept = same(before.instructions[0], after.instructions[0]);
 */
export function same(
  a: MachineInstruction | undefined,
  b: MachineInstruction | undefined,
): boolean {
  return (
    a !== undefined &&
    b !== undefined &&
    a.opcode === b.opcode &&
    a.mode === b.mode &&
    JSON.stringify(a.operand) === JSON.stringify(b.operand) &&
    JSON.stringify(a.memory) === JSON.stringify(b.memory)
  );
}

/**
 * The register that takes the first of two stored constants, when an edit does only that:
 * `lda #1, sta a, lda #2` against `ldx #1, lda #2, stx a`. The stores keep their order and
 * values, and A, N and Z end up as before. Only the register differs afterwards.
 */
function storesFromRegister({ before, after }: KnownValueEdit): "x" | "y" | undefined {
  const register = after[0] === undefined ? undefined : LOAD[after[0].opcode];
  const last = before.length - 1;
  if (last < 2 || after.length !== before.length || register === undefined || register === "a")
    return undefined;
  /** The same instruction, but for the register it loads or stores. */
  const moved = (at: number, to: number, from: string, opcode: string) =>
    before[at]!.opcode === from &&
    after[to]!.opcode === opcode &&
    same(before[at], { ...after[to]!, opcode: from });
  const stores = before.slice(1, last);
  return literal(before[0]!) !== undefined &&
    literal(before[last]!) !== undefined &&
    moved(0, 0, "lda", `ld${register}`) &&
    moved(last, 1, "lda", "lda") &&
    stores.every(
      ({ mode }, at) =>
        ["absolute", "zero-page"].includes(mode) && moved(at + 1, at + 2, "sta", `st${register}`),
    )
    ? register
    : undefined;
}

/** Compare control by its flag outcomes, not block order or short/long encoding. */
function control(block: MachineBlock): string {
  const end = block.terminator;
  if (end.kind === "jump" || end.kind === "fallthrough")
    return JSON.stringify(["jump", end.target]);
  if (end.kind === "return") return "rts";
  if (end.kind === "unreachable") return "unreachable";
  const flags: Readonly<Record<string, readonly [string, boolean]>> = {
    beq: ["z", true],
    bne: ["z", false],
    bcs: ["c", true],
    bcc: ["c", false],
    bmi: ["n", true],
    bpl: ["n", false],
    bvs: ["v", true],
    bvc: ["v", false],
  };
  const condition = flags[end.opcode];
  if (condition === undefined) return `unsupported:${block.label}`;
  const taken = end.kind === "branch" ? end.target : end.fallthrough;
  const other = end.kind === "branch" ? end.fallthrough : end.jump.target;
  return JSON.stringify([condition[0], condition[1] ? taken : other, condition[1] ? other : taken]);
}

/**
 * Independently query constants and current-copy equality in a final physical function.
 * The query stops at cycles rather than treating an earlier loop incarnation as a value.
 */
function queries(
  fn: MachineFunction,
  memory: KnownValueMemory,
  boundaries: ReadonlySet<string>,
  labels: ReadonlyMap<string, number>,
) {
  const byLabel = new Map(fn.blocks.map((block) => [block.label, block]));
  const incoming = new Map(fn.blocks.map((block) => [block.label, [] as Point[]]));
  for (const block of fn.blocks)
    for (const label of machineSuccessors(block))
      if (byLabel.has(label))
        incoming.get(label)!.push({ block, index: block.instructions.length });
  const predecessors = (p: Point) => incoming.get(p.block.label)!;
  let budget = 12000;
  const constants = new Map<string, string>();
  const copies = new Set<string>();
  const nzConstants = new Map<string, string>();
  const constant = (
    p: Point,
    what: Register | number,
    seen = new Set<string>(),
  ): string | undefined => {
    const key = `${p.block.label}:${p.index}:${what}`;
    const cached = constants.get(key);
    if (cached !== undefined) return cached;
    if (--budget < 0 || seen.has(key)) return undefined;
    const path = new Set(seen).add(key);
    const solve = (): string | undefined => {
      for (let at = p.index - 1; at >= 0; at--) {
        const i = p.block.instructions[at]!;
        if (["jsr", "brk", "rti", "plp"].includes(i.opcode)) return undefined;
        const before = { block: p.block, index: at };
        if (typeof what === "number") {
          if (!writes(i, what, labels)) continue;
          const from = STORE[i.opcode];
          return from !== undefined && address(i, labels) === what
            ? constant(before, from, path)
            : undefined;
        }
        if (!i.defines.registers.includes(what)) continue;
        if (LOAD[i.opcode] === what) {
          if (observable(i)) return undefined;
          const value = literal(i);
          if (value !== undefined) return value;
          const a = address(i, labels);
          return a !== undefined && memory.bytes.has(a) ? constant(before, a, path) : undefined;
        }
        const transfer = TRANSFER[i.opcode];
        if (transfer?.[1] === what) return constant(before, transfer[0], path);
        if (
          what === "a" &&
          i.opcode === "and" &&
          i.operand?.kind === "immediate" &&
          i.operand.value === 255
        )
          return constant(before, "a", path);
        return undefined;
      }
      if (boundaries.has(p.block.label)) return undefined;
      const incoming = predecessors(p);
      const values = incoming.map((previous) => constant(previous, what, path));
      return values.length > 0 && values[0] !== undefined && values.every((v) => v === values[0])
        ? values[0]
        : undefined;
    };
    const value = solve();
    // Cache only successful finite proofs. A cycle cut is not a reusable fact.
    if (value !== undefined) constants.set(key, value);
    return value;
  };
  const copy = (p: Point, r: Register, a: number, seen = new Set<string>()): boolean => {
    const key = `${p.block.label}:${p.index}:${r}:${a}`;
    if (copies.has(key)) return true;
    if (--budget < 0 || seen.has(key) || !memory.bytes.has(a)) return false;
    const path = new Set(seen).add(key);
    const solve = (): boolean => {
      for (let at = p.index - 1; at >= 0; at--) {
        const i = p.block.instructions[at]!;
        if (writes(i, a, labels)) return STORE[i.opcode] === r && address(i, labels) === a;
        if (!i.defines.registers.includes(r)) continue;
        if (LOAD[i.opcode] === r) return !observable(i) && address(i, labels) === a;
        const t = TRANSFER[i.opcode];
        if (t?.[1] === r) return copy({ block: p.block, index: at }, t[0], a, path);
        if (
          r === "a" &&
          i.opcode === "and" &&
          i.operand?.kind === "immediate" &&
          i.operand.value === 255
        )
          continue;
        return false;
      }
      return (
        !boundaries.has(p.block.label) &&
        predecessors(p).length > 0 &&
        predecessors(p).every((previous) => copy(previous, r, a, path))
      );
    };
    const value = solve();
    if (value) copies.add(key);
    return value;
  };
  const equalsLoad = (p: Point, r: Register, i: MachineInstruction): boolean => {
    const target = literal(i);
    const a = address(i, labels);
    if (target !== undefined) return constant(p, r) === target;
    if (a === undefined || !memory.bytes.has(a) || observable(i)) return false;
    if (copy(p, r, a)) return true;
    const value = constant(p, a);
    return value !== undefined && constant(p, r) === value;
  };
  /** Loads, transfers and AND #255 describe result N/Z; decimal arithmetic does not. */
  const nzConstant = (p: Point, seen = new Set<string>()): string | undefined => {
    const key = `${p.block.label}:${p.index}:nz`;
    const cached = nzConstants.get(key);
    if (cached !== undefined) return cached;
    if (--budget < 0 || seen.has(key)) return undefined;
    const path = new Set(seen).add(key);
    const solve = (): string | undefined => {
      for (let at = p.index - 1; at >= 0; at--) {
        const i = p.block.instructions[at]!;
        if (["jsr", "brk", "rti", "plp"].includes(i.opcode)) return undefined;
        if (!i.defines.flags.some((f) => f === "n" || f === "z")) continue;
        if (!i.defines.flags.includes("n") || !i.defines.flags.includes("z")) return undefined;
        const r =
          LOAD[i.opcode] ??
          TRANSFER[i.opcode]?.[1] ??
          (i.opcode === "and" && literal(i) === "c:255" ? "a" : undefined);
        return r === undefined ? undefined : constant({ block: p.block, index: at + 1 }, r);
      }
      if (boundaries.has(p.block.label)) return undefined;
      const values = predecessors(p).map((previous) => nzConstant(previous, path));
      return values.length > 0 && values[0] !== undefined && values.every((v) => v === values[0])
        ? values[0]
        : undefined;
    };
    const value = solve();
    if (value !== undefined) nzConstants.set(key, value);
    return value;
  };
  return { constant, equalsLoad, nzConstant };
}

/**
 * Independently inventory every non-local entry into a block. Address-taking and
 * indirect destinations are boundaries even if the ordinary CFG has one predecessor.
 */
function entryBoundaries(program: MachineProgram): ReadonlySet<string> {
  const functions = [program.startup, ...program.functions];
  const owners = new Map(
    functions.flatMap((fn) => [
      [fn.id, { fn, block: fn.blocks[0] }] as const,
      ...fn.blocks.map((block) => [block.label, { fn, block }] as const),
    ]),
  );
  const roots = new Set(
    functions.flatMap((fn) => (fn.blocks[0] === undefined ? [] : [fn.blocks[0].label])),
  );
  const add = (label: string) => {
    const block = owners.get(label)?.block;
    if (block !== undefined) roots.add(block.label);
  };
  for (const fn of functions)
    for (const block of fn.blocks) {
      for (const label of machineSuccessors(block)) if (owners.get(label)?.fn !== fn) add(label);
      for (const label of block.indirectTargets ?? []) add(label);
      for (const i of block.instructions) {
        if (i.operand?.kind === "label") add(i.operand.label);
        for (const effect of i.memory)
          if (effect.address.kind === "symbolic") add(effect.address.label);
      }
    }
  return roots;
}

/**
 * Authenticate a constant/copy rewrite against the actual placed old and new code.
 * No optimizer states or alleged value facts are consumed. Unsupported changes fail closed.
 * @example if (!checkKnownValues(before, placed, edits, memory)) return incumbent;
 */
export function checkKnownValues(
  before: MachineProgram,
  after: MachineProgram,
  edits: readonly KnownValueEdit[],
  memory: KnownValueMemory,
): boolean {
  return refusedKnownValues(before, after, edits, memory)?.size === 0;
}

/**
 * Name every change that the check does not prove, each judged in the complete new code, so
 * the answer does not depend on the order of `edits`. Only an empty set is a proof. A caller
 * that leaves the named changes out owes the program that results a complete check of its own.
 * @returns The refused changes, or undefined when a refusal belongs to no single change.
 * @example const refused = refusedKnownValues(before, placed, edits, memory);
 */
export function refusedKnownValues(
  before: MachineProgram,
  after: MachineProgram,
  edits: readonly KnownValueEdit[],
  memory: KnownValueMemory,
): ReadonlySet<KnownValueEdit> | undefined {
  if (before.functions.length !== after.functions.length) return undefined;
  // Startup is not an optimization target, but relocation still owes the same
  // instruction and control authentication as ordinary bodies.
  if (edits.some((e) => e.functionId === before.startup.id)) return undefined;
  const starts: { edit: KnownValueEdit; block: MachineBlock; index: number; changed: number }[] =
    [];
  const refused = new Set<KnownValueEdit>();
  const certifiedInputs = new Set<MachineInstruction>();
  const used = new Set<KnownValueEdit>();
  const bodies = new Map([after.startup, ...after.functions].map((fn) => [fn.id, fn]));
  const entries = new Set(
    [...bodies.values()].flatMap((fn) =>
      fn.blocks[0] === undefined ? [fn.id] : [fn.id, fn.blocks[0].label],
    ),
  );
  const beforeBoundaries = entryBoundaries(before),
    afterBoundaries = entryBoundaries(after);
  const editMap = new Map(edits.map((e) => [`${e.functionId}\0${e.block}\0${e.index}`, e]));
  if (editMap.size !== edits.length) return undefined;
  const editedFunctions = new Set(edits.map((e) => e.functionId));
  const oldLabels = new Map(before.cycleData),
    newLabels = new Map(after.cycleData);
  const outside = blocksOutside(after);
  for (const old of [before.startup, ...before.functions]) {
    const selected = bodies.get(old.id);
    if (
      selected === undefined ||
      selected.blocks.length !== old.blocks.length ||
      selected.blocks[0]?.label !== old.blocks[0]?.label
    )
      return undefined;
    const blocks = new Map(selected.blocks.map((b) => [b.label, b]));
    if (blocks.size !== old.blocks.length) return undefined;
    if (
      editedFunctions.has(old.id) &&
      [old, selected].some((fn) =>
        fn.blocks.some((block) =>
          block.instructions.some((i) => {
            if (i.mode === "relative" || i.opcode === "jmp") return true;
            if (i.opcode !== "jsr") return false;
            const o = i.operand;
            return (
              i.observerOrigins?.some((origin) => origin.kind === "raw") ||
              i.mode !== "absolute" ||
              o?.kind !== "label" ||
              o.addressByte !== undefined ||
              o.transform !== undefined ||
              o.addressTransform !== undefined ||
              (o.offset ?? 0) !== 0 ||
              !entries.has(o.label)
            );
          }),
        ),
      )
    )
      return undefined;
    const original = queries(old, memory, beforeBoundaries, oldLabels);
    const actual = queries(selected, memory, afterBoundaries, newLabels);
    const unread = temporaryLiveness(selected, outside, newLabels);
    for (const oldBlock of old.blocks) {
      const newBlock = blocks.get(oldBlock.label);
      if (newBlock === undefined || control(oldBlock) !== control(newBlock)) return undefined;
      let out = 0;
      for (let at = 0; at < oldBlock.instructions.length; at++) {
        const i = oldBlock.instructions[at]!;
        const edit = editMap.get(`${old.id}\0${oldBlock.label}\0${at}`);
        if (edit === undefined) {
          if (!same(i, newBlock.instructions[out++])) return undefined;
          continue;
        }
        if (
          used.has(edit) ||
          edit.before.length === 0 ||
          !edit.before.every((j, k) => same(j, oldBlock.instructions[at + k])) ||
          !edit.after.every((j, k) => same(j, newBlock.instructions[out + k]))
        )
          return undefined;
        used.add(edit);
        // Refused until every demand below is met; each `continue` before that leaves it so.
        refused.add(edit);
        const p = { block: oldBlock, index: at };
        const q = { block: newBlock, index: out };
        out += edit.after.length;
        at += edit.before.length - 1;
        const register = storesFromRegister(edit);
        if (register !== undefined) {
          refused.delete(edit);
          const changed = byteWindowStateMask({ registers: [register], flags: [] });
          starts.push({ edit, block: newBlock, index: out, changed });
          continue;
        }
        const deadStore = (store: MachineInstruction): boolean => {
          const byte = address(store, oldLabels);
          return (
            STORE[store.opcode] !== undefined &&
            byte !== undefined &&
            !observable(store) &&
            !store.observerOrigins?.some((origin) => origin.kind === "raw") &&
            memory.privateBytes.get(old.id)?.has(byte) === true &&
            unread(newBlock, q.index, byte)
          );
        };
        if (STORE[i.opcode] !== undefined && edit.before.length === 1 && edit.after.length === 0) {
          if (deadStore(i)) refused.delete(edit);
          continue;
        }
        if (
          observable(i) ||
          LOAD[i.opcode] === undefined ||
          (literal(i) === undefined &&
            (address(i, oldLabels) === undefined || !memory.bytes.has(address(i, oldLabels)!)))
        )
          continue;
        const r = LOAD[i.opcode]!;
        let changedRegisters: Register[] = [];
        let changedFlags: ("n" | "z")[] = [];
        if (edit.before.length === 2) {
          const store = edit.before[1]!;
          const removed = edit.after.every((j) => STORE[j.opcode] === undefined);
          if (removed) {
            const setup = edit.after[0];
            const spare = setup === undefined ? undefined : LOAD[setup.opcode];
            const target = literal(i);
            if (
              r !== "a" ||
              target === undefined ||
              store.opcode !== "sta" ||
              !deadStore(store) ||
              edit.after.length > 1 ||
              (setup !== undefined &&
                ((spare !== "x" && spare !== "y") || literal(setup) !== target))
            )
              continue;
            changedRegisters = spare === undefined ? ["a"] : ["a", spare];
            if (setup === undefined && actual.nzConstant(q) !== target) changedFlags = ["n", "z"];
          } else {
            const setup = edit.after.length === 2 ? edit.after[0] : undefined;
            const write = edit.after.at(-1);
            const spare = write === undefined ? undefined : STORE[write.opcode];
            const target = literal(i);
            if (
              r !== "a" ||
              target === undefined ||
              store.opcode !== "sta" ||
              write === undefined ||
              (spare !== "x" && spare !== "y") ||
              store.mode !== write.mode ||
              JSON.stringify(store.operand) !== JSON.stringify(write.operand) ||
              JSON.stringify(store.memory) !== JSON.stringify(write.memory) ||
              (setup === undefined
                ? actual.constant(q, spare) !== target
                : LOAD[setup.opcode] !== spare || literal(setup) !== target)
            )
              continue;
            certifiedInputs.add(newBlock.instructions[q.index + edit.after.length - 1]!);
            changedRegisters = setup === undefined ? ["a"] : ["a", spare];
            if (setup === undefined && actual.nzConstant(q) !== target) changedFlags = ["n", "z"];
          }
        } else if (edit.before.length === 1 && edit.after.length <= 1) {
          const replacement = edit.after[0];
          if (replacement === undefined) {
            // A load that found its value in the register already changed nothing there. Where the new
            // code differs in that register before it, that difference is followed on its own.
            if (!actual.equalsLoad(q, r, i) && !original.equalsLoad(p, r, i))
              changedRegisters = [r];
            const target =
              literal(i) ??
              (address(i, oldLabels) === undefined
                ? undefined
                : original.constant(p, address(i, oldLabels)!));
            if (target === undefined || actual.nzConstant(q) !== target) changedFlags = ["n", "z"];
          } else if (
            replacement.opcode === "and" &&
            replacement.operand?.kind === "immediate" &&
            replacement.operand.value === 255 &&
            r === "a"
          ) {
            if (!original.equalsLoad(p, r, i)) continue;
          } else if (TRANSFER[replacement.opcode]?.[1] === r) {
            const from = TRANSFER[replacement.opcode]![0];
            const target =
              literal(i) ??
              (address(i, oldLabels) === undefined
                ? undefined
                : original.constant(p, address(i, oldLabels)!));
            const established = target !== undefined && actual.constant(q, from) === target;
            if (!established && !original.equalsLoad(p, from, i)) continue;
            if (established) certifiedInputs.add(newBlock.instructions[q.index]!);
          } else if (LOAD[replacement.opcode] === r) {
            const value =
              literal(i) ??
              (address(i, oldLabels) === undefined
                ? undefined
                : original.constant(p, address(i, oldLabels)!));
            if (value === undefined || literal(replacement) !== value) continue;
          } else continue;
        } else continue;
        refused.delete(edit);
        starts.push({
          edit,
          block: newBlock,
          index: q.index + edit.after.length,
          changed: byteWindowStateMask({
            registers: changedRegisters,
            flags: changedFlags,
          }),
        });
      }
      if (out !== newBlock.instructions.length) return undefined;
    }
  }
  if (used.size !== edits.length) return undefined;
  // Following a difference through code that is itself refused would blame its neighbours.
  if (refused.size > 0) return refused;
  // An input independently proved equal to the original operation's constant
  // does not observe the original register's otherwise dead incoming value.
  const functions = after.functions.map((fn) => ({
    ...fn,
    blocks: fn.blocks.map((b) => ({
      ...b,
      instructions: b.instructions.map((i) =>
        certifiedInputs.has(i)
          ? {
              ...i,
              uses: { ...i.uses, registers: [] },
            }
          : i,
      ),
    })),
  }));
  const proofProgram = { ...after, functions };
  const blocks = new Map(functions.flatMap((f) => f.blocks.map((b) => [b.label, b] as const)));
  const ignored = continuationStateCheck(proofProgram, { programExit: true });
  const changed = starts
    .filter((s) => s.changed !== 0)
    .map((s) => ({ ...s, block: blocks.get(s.block.label)! }));
  if (ignored(changed)) return refused;
  for (const start of changed) if (!ignored([start])) refused.add(start.edit);
  return refused.size > 0 ? refused : undefined;
}
