import type { CpuFacts } from "../target/nmos6510.js";
import { continuationsIgnoreState } from "./byte-update-continuations.js";
import {
  BYTE_WINDOW_CHANGED,
  byteWindowStateMask,
  machineCost,
  machineInstruction,
  machineSuccessors,
} from "./lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "./machine-types.js";
import type { RegisterPosition } from "./register-carries.js";

/** Where a rewritten site leaves state that differs from the original code. */
export interface HeldValueStart {
  /** Block the proof starts in. */
  readonly label: string;
  /** Start after the block's last instruction instead of at its entry. */
  readonly atEnd: boolean;
  /** Register and status components that may differ there. */
  readonly changed: number;
}

/** One block rewritten to use a value the machine already holds. */
export interface HeldValueSite {
  /** Owning machine body. */
  readonly owner: string;
  /** Rewritten block. */
  readonly label: string;
  /** Which of the forms applied. */
  readonly form: "held-comparison" | "shared-constant";
  /** Points from which no different register or status component may be read. */
  readonly starts: readonly HeldValueStart[];
}

/** New index for each old position `0..length` of one block; `undefined` where none survives. */
type PositionMap = readonly (number | undefined)[];

/** One block rewrite, before its state proof. */
interface Rewrite {
  readonly block: MachineBlock;
  readonly form: HeldValueSite["form"];
  readonly positions: PositionMap;
  readonly starts: readonly HeldValueStart[];
}

const { a, n, z, c, x, y } = BYTE_WINDOW_CHANGED;

/**
 * Instructions that leave memory and A alone. Memory effects are optional on
 * machine instructions, so a write is excluded by what an instruction is, not
 * by the effects it happens to list.
 */
const KEEPS_A_AND_MEMORY = new Set([
  "cmp",
  "cpx",
  "cpy",
  "bit",
  "ldx",
  "ldy",
  "inx",
  "iny",
  "dex",
  "dey",
  "tax",
  "tay",
  "clc",
  "sec",
  "clv",
  "nop",
]);

/** No observer association and no volatile memory: the instruction is ordinary code. */
function plain(instruction: MachineInstruction | undefined): instruction is MachineInstruction {
  return (
    instruction !== undefined &&
    instruction.observerOrigins === undefined &&
    instruction.memory.every(({ volatile }) => !volatile)
  );
}

/** The value of `opcode #value`, when that is all the instruction is. */
function immediateOf(instruction: MachineInstruction | undefined, opcode: string) {
  return plain(instruction) &&
    instruction.opcode === opcode &&
    instruction.mode === "immediate" &&
    instruction.operand?.kind === "immediate"
    ? instruction.operand.value
    : undefined;
}

/** The private home one plain access names, if it names exactly one whole byte of it. */
function homeOf(instruction: MachineInstruction | undefined, opcode: string) {
  const operand = instruction?.operand;
  return plain(instruction) &&
    instruction.opcode === opcode &&
    instruction.mode === "storage" &&
    operand?.kind === "storage" &&
    operand.addressByte === undefined
    ? `${operand.requestId}\0${operand.offset ?? 0}`
    : undefined;
}

/** A plain store of A that an index register can make with the same operand. */
function indexableStore(instruction: MachineInstruction | undefined) {
  const operand = instruction?.operand;
  return (
    plain(instruction) &&
    instruction.opcode === "sta" &&
    ["absolute", "zero-page", "storage"].includes(instruction.mode) &&
    (operand?.kind === "label" || operand?.kind === "storage") &&
    operand.addressByte === undefined &&
    (operand.kind !== "label" ||
      (operand.transform === undefined && operand.addressTransform === undefined))
  );
}

/**
 * Instructions that pass control elsewhere. A call's own effects list only the
 * stack, so its callee's register reads and writes are invisible here.
 */
const TRANSFERS = new Set(["jsr", "jmp", "rts", "rti", "brk"]);

const defines = (instruction: MachineInstruction) => byteWindowStateMask(instruction.defines);
const uses = (instruction: MachineInstruction) => byteWindowStateMask(instruction.uses);

/** Positions after dropping the given instructions; the point right after each dropped one goes. */
function dropped(length: number, removed: ReadonlySet<number>): PositionMap {
  let gone = 0;
  return Array.from({ length: length + 1 }, (_, p) => {
    if (p > 0 && removed.has(p - 1)) {
      gone += 1;
      return undefined;
    }
    return p - gone;
  });
}

/**
 * Compare against the value A already holds instead of loading a constant.
 *
 * `LDA #k; CMP m` sets carry when `k >= m`. When the only way into the block
 * leaves `m` itself in A, `CMP #k+1` sets carry when `m > k`, exactly the
 * opposite, so the branch flips (bcs/bcc). The operand is a private home:
 * only this body's code can write it, and nothing between the load and the
 * comparison does. A, N, Z and C may then differ at both successors.
 */
function heldComparison(
  block: MachineBlock,
  predecessor: MachineBlock | undefined,
  cpu: CpuFacts,
): Rewrite | undefined {
  const [load, compare] = block.instructions;
  const edge = block.terminator;
  const k = immediateOf(load, "lda");
  const operand = homeOf(compare, "cmp");
  if (
    block.instructions.length !== 2 ||
    k === undefined ||
    k > 254 ||
    operand === undefined ||
    predecessor === undefined ||
    edge.kind !== "branch" ||
    (edge.opcode !== "bcc" && edge.opcode !== "bcs") ||
    edge.target === edge.fallthrough
  )
    return undefined;
  const ins = predecessor.instructions;
  let held = ins.length - 1;
  while (held >= 0 && (defines(ins[held]!) & a) === 0) held -= 1;
  // After the load, nothing may change A or write memory before the edge.
  if (
    held < 0 ||
    homeOf(ins[held], "lda") !== operand ||
    ins
      .slice(held + 1)
      .some((instruction) => !plain(instruction) || !KEEPS_A_AND_MEMORY.has(instruction.opcode))
  )
    return undefined;
  const opcode = edge.opcode === "bcc" ? "bcs" : "bcc";
  const changed = a | n | z | c;
  return {
    block: Object.freeze({
      ...block,
      instructions: Object.freeze([
        machineInstruction(
          cpu,
          "cmp",
          "immediate",
          { kind: "immediate", value: k + 1 },
          [],
          compare!.source,
        ),
      ]),
      terminator: Object.freeze({ ...edge, opcode, cost: machineCost(cpu, opcode, "relative") }),
    }),
    form: "held-comparison",
    positions: [0, undefined, 1],
    starts: [
      { label: edge.target, atEnd: false, changed },
      { label: edge.fallthrough, atEnd: false, changed },
    ],
  };
}

/**
 * Keep a repeated store constant in an index register nothing else uses.
 *
 * `LDA #v; STA p` … `LDA #v; STA q`, with A loaded with something else in
 * between, becomes `LDX #v; STX p` … `STX q`. `LDX` sets N and Z exactly as
 * `LDA` did. A then keeps whatever it held, and after each dropped load A, N
 * and Z keep the values of the code before it; the proof below follows those
 * differences until they are overwritten, and the rest must be unread after
 * the block, as must the register. No call or other transfer may run in
 * between, because nothing here can see what a callee reads or changes.
 */
function sharedConstant(block: MachineBlock, cpu: CpuFacts): Rewrite | undefined {
  const ins = block.instructions;
  for (let first = 0; first + 1 < ins.length; first += 1) {
    const value = immediateOf(ins[first], "lda");
    if (value === undefined || !indexableStore(ins[first + 1])) continue;
    const repeats: number[] = [];
    let reloaded = false;
    for (let at = first + 2; at + 1 < ins.length; at += 1) {
      if (reloaded && immediateOf(ins[at], "lda") === value && indexableStore(ins[at + 1])) {
        repeats.push(at);
        reloaded = false;
        at += 1;
      } else if ((defines(ins[at]!) & a) !== 0) reloaded = true;
    }
    const rest = ins.slice(first);
    if (rest.some(({ opcode }) => TRANSFERS.has(opcode))) continue;
    const register = ([x, y] as const).find((bit) =>
      rest.every((instruction) => ((uses(instruction) | defines(instruction)) & bit) === 0),
    );
    if (repeats.length === 0 || register === undefined) continue;
    const [load, store] = register === x ? ["ldx", "stx"] : ["ldy", "sty"];
    const stores = new Set([first + 1, ...repeats.map((at) => at + 1)]);
    const loads = new Set(repeats);
    let changed = a | register;
    let refused = false;
    for (let at = first + 1; at < ins.length && !refused; at += 1) {
      if (loads.has(at)) {
        changed |= a | n | z;
        continue;
      }
      if (stores.has(at)) continue;
      if ((uses(ins[at]!) & changed & ~register) !== 0) refused = true;
      changed &= ~defines(ins[at]!) | register;
    }
    if (refused) continue;
    const next = ins.flatMap((instruction, at): MachineInstruction[] => {
      if (loads.has(at)) return [];
      if (at === first)
        return [
          machineInstruction(
            cpu,
            load,
            "immediate",
            { kind: "immediate", value },
            [],
            instruction.source,
          ),
        ];
      if (stores.has(at))
        return [
          machineInstruction(
            cpu,
            store,
            instruction.mode,
            instruction.operand,
            instruction.memory,
            instruction.source,
          ),
        ];
      return [instruction];
    });
    return {
      block: Object.freeze({ ...block, instructions: Object.freeze(next) }),
      form: "shared-constant",
      positions: dropped(ins.length, loads),
      starts: [{ label: block.label, atEnd: true, changed }],
    };
  }
  return undefined;
}

/**
 * Use values the machine already holds instead of loading them again.
 *
 * Two independent forms, each proved per block:
 * - a comparison against a constant becomes a comparison of the operand A
 *   already holds against the next constant, with the branch flipped;
 * - a constant stored several times stays in a free index register.
 *
 * A block takes at most one form. A form that changes registers or status
 * proves on the rewritten program that nothing reads the difference before it
 * is overwritten; a site whose proof fails is left unchanged.
 * @param machine Bodies after every earlier size rewrite.
 * @param cpu Selected CPU facts.
 * @returns Rewritten bodies, each kept site, and a map for positions in
 *   rewritten blocks.
 * @example
 * const held = heldValueForms({ functions, startup }, cpu);
 * held.sites.map(({ form }) => form); // ["held-comparison", "shared-constant"]
 */
export function heldValueForms(
  machine: Pick<MachineProgram, "functions" | "startup">,
  cpu: CpuFacts,
) {
  const bodies = [...machine.functions, machine.startup];
  // A block entered from exactly one other block, and named by nothing else.
  const predecessors = new Map<string, MachineBlock[]>();
  const named = new Set<string>();
  for (const body of bodies)
    for (const block of body.blocks) {
      for (const label of new Set(machineSuccessors(block)))
        predecessors.set(label, [...(predecessors.get(label) ?? []), block]);
      for (const label of block.indirectTargets ?? []) named.add(label);
      for (const { operand } of block.instructions)
        if (operand?.kind === "label") named.add(operand.label);
    }
  const soleEntry = (fn: MachineFunction, block: MachineBlock) => {
    const from = predecessors.get(block.label) ?? [];
    return block !== fn.blocks[0] && from.length === 1 && !named.has(block.label)
      ? from[0]
      : undefined;
  };

  const candidates = new Map<string, Rewrite & { readonly owner: string }>();
  for (const fn of machine.functions) {
    for (const block of fn.blocks) {
      if (block.observerBodies !== undefined) continue;
      const rewrite =
        heldComparison(block, soleEntry(fn, block), cpu) ?? sharedConstant(block, cpu);
      if (rewrite !== undefined) candidates.set(block.label, { ...rewrite, owner: fn.id });
    }
  }

  const apply = () =>
    machine.functions.map((fn) =>
      fn.blocks.some(({ label }) => candidates.has(label))
        ? Object.freeze({
            ...fn,
            blocks: Object.freeze(
              fn.blocks.map((block) => candidates.get(block.label)?.block ?? block),
            ),
          })
        : fn,
    );
  // Drop each site whose difference something reads, then prove the rest again.
  let functions = apply();
  for (;;) {
    const program = { functions, startup: machine.startup };
    const placed = new Map(
      functions.flatMap(({ blocks }) => blocks.map((block) => [block.label, block] as const)),
    );
    const failing = [...candidates].filter(([, rewrite]) =>
      rewrite.starts.some((start) => {
        const block = placed.get(start.label);
        return (
          block === undefined ||
          !continuationsIgnoreState(program, [
            {
              block,
              index: start.atEnd ? block.instructions.length : 0,
              changed: start.changed,
            },
          ])
        );
      }),
    );
    if (failing.length === 0) break;
    for (const [label] of failing) candidates.delete(label);
    functions = apply();
  }

  const sites: HeldValueSite[] = [...candidates.values()].map(({ owner, block, form, starts }) => ({
    owner,
    label: block.label,
    form,
    starts,
  }));
  /** Position in the rewritten program, or `undefined` where the old point no longer exists. */
  const remap = ({ label, index }: RegisterPosition): RegisterPosition | undefined => {
    const positions = candidates.get(label)?.positions;
    if (positions === undefined) return { label, index };
    const next = positions[index];
    return next === undefined ? undefined : { label, index: next };
  };
  return {
    functions: sites.length === 0 ? machine.functions : Object.freeze(functions),
    sites,
    remap,
  };
}
