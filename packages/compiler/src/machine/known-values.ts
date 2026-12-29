import { continuationStateCheck } from "./byte-update-continuations.js";
import { plainEntryLabel } from "./call-site-facts.js";
import { byteWindowStateMask, machineInstruction, machineSuccessors } from "./lower-control.js";
import { pruneKnownValueStores } from "./known-values-dead-stores.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "./machine-types.js";
import type { CpuFacts } from "../target/nmos6510.js";

/** Physical RAM bytes whose contents firmware and asynchronous code cannot change. */
export interface KnownValueMemory {
  /** Actual ordinary, nonvolatile bytes available for copy facts. */
  readonly bytes: ReadonlySet<number>;
  /** Compiler-only bytes, by owning function; never declared variables. */
  readonly privateBytes: ReadonlyMap<string, ReadonlySet<number>>;
}

/** One proposed replacement; the final checker authenticates both instruction sequences. */
export interface KnownValueEdit {
  /** Exact source body and block, unchanged by the pass. */
  readonly functionId: string;
  /** Existing block identity. */
  readonly block: string;
  /** First original instruction replaced. */
  readonly index: number;
  /** Complete removed sequence, not a permission to omit its effects. */
  readonly before: readonly MachineInstruction[];
  /** Proposed replacement sequence. */
  readonly after: readonly MachineInstruction[];
}

/**
 * Name the place of one change by its original instruction, so a retry finds the same place.
 * @example withheld.add(knownValueSite(edit.functionId, edit.block, edit.index));
 */
export function knownValueSite(functionId: string, block: string, index: number): string {
  return `${functionId}\0${block}\0${index}`;
}

/** The same place, when only its stores from another register are ruled out. */
const plainForm = (site: string): string => `${site}\0plain`;

/**
 * Name what the next attempt leaves out after one change was refused. A constant that was to be
 * stored from another register gets its plain form first: that can still save the load.
 * @param edit The refused change.
 * @param withheld What this attempt left out already.
 * @example withheld.add(nextWithheld(edit, withheld));
 */
export function nextWithheld(edit: KnownValueEdit, withheld: ReadonlySet<string>): string {
  const site = knownValueSite(edit.functionId, edit.block, edit.index);
  const plain = plainForm(site);
  return edit.before.length > 1 && !withheld.has(plain) ? plain : site;
}

/** Register byte, represented by any common constant or current memory-copy identity. */
type Value = readonly string[];
type Register = "a" | "x" | "y";
/** Separate byte values and N/Z provenance at one instruction. */
interface State {
  registers: Record<Register, Value>;
  memory: Map<number, string>;
  nz: Value;
}
const REGISTERS = ["a", "x", "y"] as const;
const LOADS: Readonly<Record<string, Register>> = {
  lda: "a",
  ldx: "x",
  ldy: "y",
};
const STORES: Readonly<Record<string, Register>> = {
  sta: "a",
  stx: "x",
  sty: "y",
};
const TRANSFERS: Readonly<Record<string, readonly [Register, Register]>> = {
  tax: ["a", "x"],
  tay: ["a", "y"],
  txa: ["x", "a"],
  tya: ["y", "a"],
};
const RMW = new Set(["inc", "dec", "asl", "lsr", "rol", "ror"]);

/** Fresh unknown state: function entry and every call have no inherited facts. */
function empty(): State {
  return {
    registers: { a: [], x: [], y: [] },
    memory: new Map(),
    nz: [],
  };
}
function clone(s: State): State {
  return { ...s, registers: { ...s.registers }, memory: new Map(s.memory) };
}
function common(a: Value, b: Value): Value {
  return a.filter((v) => b.includes(v));
}
function agrees(a: Value, b: Value): boolean {
  return common(a, b).length !== 0;
}

/** Only immediate constants and structured address bytes are constants, not memory reads. */
function literal(i: MachineInstruction): string | undefined {
  if (i.mode !== "immediate") return undefined;
  const o = i.operand;
  if (o?.kind === "immediate") return `c:${o.value}`;
  if ((o?.kind === "label" || o?.kind === "storage") && o.addressByte !== undefined)
    return `s:${JSON.stringify(o)}`;
  return undefined;
}
/** Only a fixed physical direct byte is eligible for a memory-copy fact. */
function address(i: MachineInstruction, labels: ReadonlyMap<string, number>): number | undefined {
  if (i.mode !== "absolute" && i.mode !== "zero-page") return undefined;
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
  const at = base === undefined ? undefined : base + (operand.offset ?? 0);
  return at !== undefined && Number.isSafeInteger(at) && at >= 0 && at <= 0xffff ? at : undefined;
}
/** Volatile effective reads are never candidates, even when their value appears known. */
function readable(
  i: MachineInstruction,
  memory: KnownValueMemory,
  labels: ReadonlyMap<string, number>,
): boolean {
  return (
    !i.memory.some((m) => m.volatile) &&
    !i.observerOrigins?.some((o) => o.kind === "raw" && o.byte !== null) &&
    (literal(i) !== undefined ||
      (address(i, labels) !== undefined && memory.bytes.has(address(i, labels)!)))
  );
}
function loaded(
  i: MachineInstruction,
  s: State,
  memory: KnownValueMemory,
  labels: ReadonlyMap<string, number>,
): Value {
  const value = literal(i);
  if (value !== undefined) return [value];
  const a = address(i, labels);
  if (a === undefined || !readable(i, memory, labels)) return [];
  const constant = s.memory.get(a);
  return constant === undefined ? [`m:${a}`] : [constant, `m:${a}`];
}
/** A write invalidates every alias to its byte, not just the operand's source identity. */
function kill(s: State, a?: number): void {
  if (a === undefined) s.memory.clear();
  else s.memory.delete(a);
  const keep = (v: string) => !v.startsWith("m:") || (a !== undefined && v !== `m:${a}`);
  for (const r of REGISTERS) s.registers[r] = s.registers[r].filter(keep);
  s.nz = s.nz.filter(keep);
}
/** Transfer constants and copies only; arithmetic deliberately yields unknown bytes. */
function step(
  s: State,
  i: MachineInstruction,
  memory: KnownValueMemory,
  labels: ReadonlyMap<string, number>,
): State {
  if (["jsr", "brk", "rti", "plp"].includes(i.opcode)) return empty();
  const next = clone(s);
  const a = address(i, labels);
  const store = STORES[i.opcode];
  if (store !== undefined) {
    if (a === undefined && i.observerOrigins?.some((origin) => origin.kind === "raw"))
      return empty();
    const value = s.registers[store];
    kill(next, a === undefined || a < 2 ? undefined : a);
    if (a !== undefined && memory.bytes.has(a)) {
      const constant = value.find((v) => v.startsWith("c:") || v.startsWith("s:"));
      if (constant !== undefined) next.memory.set(a, constant);
      for (const r of REGISTERS)
        if (r === store || agrees(value, s.registers[r]))
          next.registers[r] = [...new Set([...next.registers[r], `m:${a}`])];
    }
    return next;
  }
  if (RMW.has(i.opcode) && i.mode !== "accumulator") kill(next, a);
  for (const m of i.memory) if (m.kind === "write") kill(next);
  const load = LOADS[i.opcode];
  const transfer = TRANSFERS[i.opcode];
  const identity = i.opcode === "and" && i.operand?.kind === "immediate" && i.operand.value === 255;
  for (const r of REGISTERS) if (i.defines.registers.includes(r)) next.registers[r] = [];
  if (load !== undefined) next.registers[load] = loaded(i, s, memory, labels);
  if (transfer !== undefined) next.registers[transfer[1]] = s.registers[transfer[0]];
  if (identity) next.registers.a = s.registers.a;
  if (i.defines.flags.includes("n") || i.defines.flags.includes("z")) {
    next.nz =
      load !== undefined
        ? next.registers[load]
        : transfer !== undefined
          ? next.registers[transfer[1]]
          : identity
            ? next.registers.a
            : [];
  }
  return next;
}
function meet(states: readonly State[]): State {
  const out = clone(states[0]!);
  for (const s of states.slice(1)) {
    for (const r of REGISTERS) out.registers[r] = common(out.registers[r], s.registers[r]);
    out.nz = common(out.nz, s.nz);
    for (const [a, v] of out.memory) if (s.memory.get(a) !== v) out.memory.delete(a);
  }
  return out;
}
function key(s: State): string {
  return JSON.stringify([s.registers, [...s.memory].sort((a, b) => a[0] - b[0]), s.nz]);
}
/** Solve reachable local joins, including backedges, without assuming first-trip facts persist. */
function entries(
  fn: MachineFunction,
  roots: ReadonlySet<string>,
  predecessors: ReadonlyMap<string, readonly string[]>,
  memory: KnownValueMemory,
  labels: ReadonlyMap<string, number>,
): Map<string, State> {
  const blocks = new Map(fn.blocks.map((b) => [b.label, b]));
  const ins = new Map<string, State>();
  const outs = new Map<string, State>();
  const pending = new Set(roots);
  // An absent output is an unreached edge, not an unknown reachable input.
  // Once reached, each input can only lose facts as additional paths arrive.
  // The domain is finite (instruction literals and physical byte identities),
  // so successor scheduling reaches its fixed point without a guessed round cap.
  while (pending.size !== 0) {
    const label = pending.values().next().value!;
    pending.delete(label);
    const b = blocks.get(label)!;
    const states = predecessors
      .get(label)!
      .flatMap((label) => (outs.has(label) ? [outs.get(label)!] : []));
    if (roots.has(label)) states.push(empty());
    const incoming = meet(states);
    const outgoing = b.instructions.reduce((s, i) => step(s, i, memory, labels), incoming);
    ins.set(label, incoming);
    if (outs.has(label) && key(outs.get(label)!) === key(outgoing)) continue;
    outs.set(label, outgoing);
    for (const successor of machineSuccessors(b)) if (blocks.has(successor)) pending.add(successor);
  }
  return ins;
}

/**
 * Reuse exact function-local constants and current RAM copies, without allocating storage.
 * Calls clear all facts. The returned edits still require an independent final-code check.
 * Places and whole functions in `withheld` keep their original code. Everything around them
 * is solved again from that code, so no change keeps relying on one that is left out.
 * @example const proposed = reuseKnownValues(placed, cpu, memory);
 */
export function reuseKnownValues(
  program: MachineProgram,
  cpu: CpuFacts,
  memory: KnownValueMemory,
  withheld: ReadonlySet<string> = new Set(),
): {
  readonly program: MachineProgram;
  readonly edits: readonly KnownValueEdit[];
} {
  const edits: KnownValueEdit[] = [];
  const labels = new Map(program.cycleData);
  const bodies = [program.startup, ...program.functions];
  const owners = new Map(bodies.flatMap((fn) => fn.blocks.map((b) => [b.label, fn] as const)));
  const callable = new Set(
    bodies.flatMap((fn) => (fn.blocks[0] === undefined ? [fn.id] : [fn.id, fn.blocks[0].label])),
  );
  const external = new Set<string>();
  const predecessors = new Map([...owners.keys()].map((label) => [label, [] as string[]]));
  for (const fn of bodies)
    for (const b of fn.blocks) {
      for (const label of machineSuccessors(b)) {
        if (owners.get(label) !== fn) external.add(label);
        else predecessors.get(label)!.push(b.label);
      }
      for (const label of b.indirectTargets ?? []) external.add(label);
      for (const i of b.instructions) {
        if (i.operand?.kind === "label") external.add(i.operand.label);
        for (const effect of i.memory)
          if (effect.address.kind === "symbolic") external.add(effect.address.label);
      }
    }
  const continuation = continuationStateCheck(program, { programExit: true });
  const safeCache = new Map<string, boolean>();
  const admitted = new Set<string>();
  const functions = program.functions.map((fn) => {
    if (
      withheld.has(fn.id) ||
      fn.blocks.some((b) =>
        b.instructions.some(
          (i) =>
            i.mode === "relative" ||
            i.opcode === "jmp" ||
            (i.opcode === "jsr" &&
              (i.observerOrigins?.some((origin) => origin.kind === "raw") ||
                !callable.has(plainEntryLabel(i) ?? ""))),
        ),
      )
    )
      return fn;
    admitted.add(fn.id);
    const roots = new Set(
      fn.blocks.filter((b, index) => index === 0 || external.has(b.label)).map((b) => b.label),
    );
    const originalIncoming = entries(fn, roots, predecessors, memory, labels);
    let selected = fn;
    const seen = new Set<string>();
    while (true) {
      const incoming = entries(selected, roots, predecessors, memory, labels);
      const ownEdits: KnownValueEdit[] = [];
      const blocks = fn.blocks.map((block) => {
        const current = incoming.get(block.label);
        const original = originalIncoming.get(block.label);
        // Only entry facts shared by the old and edited graph justify rewriting
        // an original load. A spare register may change the predecessor's A.
        let state =
          current === undefined || original === undefined ? undefined : meet([current, original]);
        if (state === undefined) return block;
        const instructions: MachineInstruction[] = [];
        const safe = (index: number, registers: Register[], flags: ("n" | "z")[]) => {
          const changed = byteWindowStateMask({ registers, flags });
          const key = `${block.label}\0${index}\0${changed}`;
          let value = safeCache.get(key);
          if (value === undefined) {
            value = continuation([{ block, index, changed }]);
            safeCache.set(key, value);
          }
          return value;
        };
        const held = new Set<string | undefined>();
        for (let index = 0; index < block.instructions.length; index++) {
          const i = block.instructions[index]!;
          let replacement: readonly MachineInstruction[] = [i];
          let count = 1;
          const load = LOADS[i.opcode];
          const value = loaded(i, state, memory, labels);
          const following = block.instructions[index + 1];
          const site = knownValueSite(fn.id, block.label, index);
          const kept = withheld.has(site);
          const plain = kept || withheld.has(plainForm(site));
          // Later stores of the same constant would only start the withheld setup again.
          if (plain) held.add(literal(i));
          // A spare index register can supply repeated constant stores. Its value
          // must be unobserved by the original continuation, including call entry.
          if (
            !plain &&
            i.opcode === "lda" &&
            literal(i) !== undefined &&
            following?.opcode === "sta" &&
            following.operand !== null &&
            ["absolute", "zero-page"].includes(following.mode) &&
            safe(index + 2, ["a"], ["n", "z"])
          ) {
            const spare = (["x", "y"] as const).find((r) => {
              if (agrees(state!.registers[r], value)) return true;
              const rest = block.instructions.slice(index + 2);
              const boundary = rest.findIndex(
                (j) =>
                  j.opcode === "jsr" ||
                  j.uses.registers.includes(r) ||
                  j.defines.registers.includes(r),
              );
              const stretch = boundary < 0 ? rest : rest.slice(0, boundary);
              return (
                !held.has(literal(i)) &&
                stretch.some(
                  (j) => j.defines.registers.includes("a") && literal(j) !== literal(i),
                ) &&
                stretch.filter((j) => j.opcode === "lda" && literal(j) === literal(i)).length >=
                  1 &&
                safe(index + 2, [r], [])
              );
            });
            if (spare !== undefined) {
              const setup = agrees(state.registers[spare], value)
                ? []
                : [machineInstruction(cpu, `ld${spare}`, "immediate", i.operand, [], i.source)];
              replacement = [
                ...setup,
                {
                  ...following,
                  ...machineInstruction(
                    cpu,
                    `st${spare}`,
                    following.mode,
                    following.operand,
                    following.memory,
                    following.source,
                  ),
                },
              ];
              count = 2;
            } else if (
              agrees(state.registers.a, value) &&
              (agrees(state.nz, value) || safe(index + 1, [], ["n", "z"]))
            ) {
              replacement = [];
            }
          } else if (!kept && load !== undefined && readable(i, memory, labels)) {
            const same = agrees(state.registers[load], value);
            const nzSame = agrees(state.nz, value);
            if (same && (nzSame || safe(index + 1, [], ["n", "z"]))) replacement = [];
            else if (same && load === "a" && literal(i) === undefined)
              replacement = [
                machineInstruction(
                  cpu,
                  "and",
                  "immediate",
                  { kind: "immediate", value: 255 },
                  [],
                  i.source,
                ),
              ];
            else {
              const from = REGISTERS.find(
                (r) =>
                  r !== load && agrees(state!.registers[r], value) && (r === "a" || load === "a"),
              );
              const opcode =
                from === "a" ? (load === "x" ? "tax" : "tay") : from === "x" ? "txa" : "tya";
              if (from !== undefined)
                replacement = [machineInstruction(cpu, opcode, "implied", null, [], i.source)];
              else {
                const constant = value.find((v) => v.startsWith("c:"));
                if (constant !== undefined && i.cost.bytes > 2)
                  replacement = [
                    machineInstruction(
                      cpu,
                      i.opcode,
                      "immediate",
                      { kind: "immediate", value: Number(constant.slice(2)) },
                      [],
                      i.source,
                    ),
                  ];
              }
            }
          }
          const original = block.instructions.slice(index, index + count);
          if (replacement.length !== 1 || replacement[0] !== i)
            ownEdits.push({
              functionId: fn.id,
              block: block.label,
              index,
              before: original,
              after: replacement,
            });
          for (const j of replacement) {
            instructions.push(j);
            state = step(state, j, memory, labels);
          }
          index += count - 1;
        }
        return { ...block, instructions };
      });
      const signature = (blocks: readonly MachineBlock[]) =>
        JSON.stringify(
          blocks.map((b) => b.instructions.map((i) => [i.opcode, i.mode, i.operand, i.memory])),
        );
      const next = { ...fn, blocks };
      const key = signature(blocks);
      if (key === signature(selected.blocks)) {
        edits.push(...ownEdits);
        return next;
      }
      // Recipes have a finite set of outcomes. A repeated non-final outcome
      // supplies no fixed-point proof, so retain this function unchanged.
      if (seen.has(key)) {
        admitted.delete(fn.id);
        return fn;
      }
      seen.add(key);
      selected = next;
    }
  });
  return pruneKnownValueStores(
    program,
    { program: { ...program, functions }, edits },
    {
      ...memory,
      privateBytes: new Map([...memory.privateBytes].filter(([id]) => admitted.has(id))),
    },
    withheld,
  );
}
