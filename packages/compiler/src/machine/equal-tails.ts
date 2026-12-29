import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { CpuFacts } from "../target/nmos6510.js";
import { continuationStateCheck } from "./byte-update-continuations.js";
import type { KnownValueEdit } from "./known-values.js";
import {
  byteWindowStateMask,
  machineCost,
  machineInstruction,
  machineSuccessors,
  retargeted,
} from "./lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
  MachineTerminator,
} from "./machine-types.js";

/** A branch that now reaches its end in the shared block. */
export interface TailArm {
  /** Block that kept the code before the shared end. */
  readonly label: string;
  /** Number of its instructions in front of the shared end. */
  readonly at: number;
  /** Clocks by which a store at the start of the shared end can come later within the block. */
  readonly late: number;
}

/** One end of code that several blocks of a function had, and now share. */
export interface SharedTail {
  /** Function that owns every arm and the shared block. */
  readonly functionId: string;
  /** Label of the block with the shared code. */
  readonly label: string;
  /** Every block that goes on in the shared code. */
  readonly arms: readonly TailArm[];
}

/** What the caller knows about times and stores that this rewrite has to leave alone. */
export interface TailRule {
  /**
   * What may be shared in a function: nothing, ends that a jump follows anyway, or also ends with
   * an `RTS`, which becomes a `JMP` to a shared one, three clocks later.
   */
  readonly joins: (functionId: string) => "nothing" | "jumps" | "returns";
  /** Instructions that have to stay where they are, such as a store a published time relies on. */
  readonly fixed: ReadonlySet<MachineInstruction>;
}

/** Compared blocks for each place where code goes on; more are left as they are. */
const COMPARED_BLOCKS = 64;

/** Suffix of the label a block's shared end gets while two programs are compared. */
const VIEW = ".shared-end";

/** Instructions that move the stack, control or the interrupt state, or only pass time. */
const BARRED = new Set("brk cld cli jmp nop pha php pla plp rti rts sed sei tsx txs".split(" "));

/** One block as it is, or with its first stored constant in another register. */
interface Form {
  readonly block: MachineBlock;
  readonly code: readonly MachineInstruction[];
  readonly keys: readonly (string | undefined)[];
  /** Shortest end that contains every rewritten store. */
  readonly least: number;
  readonly edit?: KnownValueEdit;
}

const text = (record: unknown) =>
  JSON.stringify(record, (_key, value: unknown) =>
    typeof value === "bigint" ? String(value) : value,
  );

const bytesOf = (code: readonly MachineInstruction[]) =>
  code.reduce((sum, { cost }) => sum + cost.bytes, 0);

/**
 * Everything about an instruction that has to be equal before two of them can be one, or
 * undefined for one that is never shared. Only the source position may differ.
 */
function tailKey(instruction: MachineInstruction): string | undefined {
  const { source: _from, sourceIteration: _pass, sharedSources: _all, ...rest } = instruction;
  const { storeLabel, observerOrigins, ...plain } = rest;
  if (
    BARRED.has(plain.opcode) ||
    plain.mode === "relative" ||
    plain.interruptPublication !== undefined ||
    plain.resultCalls !== undefined ||
    plain.loadUnitRole !== undefined ||
    storeLabel?.construction !== undefined
  )
    return undefined;
  return text([
    plain,
    storeLabel && [
      storeLabel.kind,
      storeLabel.byte,
      storeLabel.place && bindingIdentityKey(storeLabel.place.root),
      storeLabel.result && [storeLabel.result.pointerRequestId, storeLabel.result.byte],
    ],
    observerOrigins?.map(({ operation: _operation, ...origin }) => origin),
  ]);
}

/**
 * Put the first of two stored constants in X or Y, so that both can be loaded before the stores.
 *
 * `lda #1, sta a, lda #2, sta b` becomes `ldx #1, lda #2, stx a, sta b`: as many bytes and clocks,
 * the same stores in the same order. Two blocks that differ only in the constants then differ only
 * before their first store. The register must not be read afterwards; the flags end up the same.
 */
function withRegister(
  fn: MachineFunction,
  block: MachineBlock,
  register: "x" | "y",
  cpu: CpuFacts,
  unread: ReturnType<typeof continuationStateCheck>,
): readonly [readonly MachineInstruction[], number, KnownValueEdit] | undefined {
  const code = block.instructions;
  const constant = (i: MachineInstruction | undefined) =>
    i?.opcode === "lda" && i.mode === "immediate";
  const second = code.findLastIndex(
    (i, at) => constant(i) && code[at - 1]?.opcode === "sta" && at > 1,
  );
  let first = second - 1;
  while (code[first]?.opcode === "sta" && ["absolute", "zero-page"].includes(code[first]!.mode))
    first -= 1;
  if (second < 0 || first === second - 1 || !constant(code[first])) return undefined;
  const changed = byteWindowStateMask({ registers: [register], flags: [] });
  if (!unread([{ block, index: second + 1, changed }])) return undefined;
  const other = (i: MachineInstruction, opcode: string) => {
    const { uses, defines, cost } = machineInstruction(cpu, opcode, i.mode, i.operand);
    return Object.freeze({ ...i, opcode, uses, defines, cost });
  };
  const before = code.slice(first, second + 1);
  const after = [
    other(code[first]!, `ld${register}`),
    code[second]!,
    ...code.slice(first + 1, second).map((i) => other(i, `st${register}`)),
  ];
  return [
    [...code.slice(0, first), ...after, ...code.slice(second + 1)],
    code.length - first - 2,
    { functionId: fn.id, block: block.label, index: first, before, after },
  ];
}

/**
 * Labels that some instruction names with an offset, so that it means a place inside their block.
 * Such a block keeps all its code: behind a cut the same offset would mean other code.
 * @param program Program with symbolic operands.
 * @returns The labels, of code and of data.
 * @example labelsWithOffset(program).has(block.label)
 */
export function labelsWithOffset({ startup, functions }: MachineProgram): ReadonlySet<string> {
  const code = [startup, ...functions].flatMap(({ blocks }) =>
    blocks.flatMap(({ instructions }) => instructions),
  );
  return new Set(
    code.flatMap(({ operand }) =>
      operand?.kind === "label" && (operand.offset ?? 0) !== 0 ? [operand.label] : [],
    ),
  );
}

/** Blocks of one function that go on at the same place, on the same side of its loops. */
function sameContinuations(fn: MachineFunction): readonly (readonly MachineBlock[])[] {
  const blocks = new Map(fn.blocks.map((block) => [block.label, block]));
  const groups = new Map<string, MachineBlock[]>();
  for (const block of fn.blocks) {
    const end = block.terminator;
    const place =
      end.kind === "return" && end.opcode === "rts"
        ? ""
        : (end.kind === "jump" && end.continuation !== true) || end.kind === "fallthrough"
          ? end.target
          : undefined;
    if (place === undefined || (place !== "" && !blocks.has(place))) continue;
    if (block.instructions.length > 0) groups.set(place, [...(groups.get(place) ?? []), block]);
  }
  return [...groups].flatMap(([place, group]) => {
    if (group.length < 2) return [];
    // Code that cannot be entered without passing the place runs again in a loop from there.
    const entering = new Set<string>();
    const pending = [fn.blocks[0]!.label];
    for (let label = pending.pop(); label !== undefined; label = pending.pop()) {
      const block = blocks.get(label);
      if (block === undefined || label === place || entering.has(label)) continue;
      entering.add(label);
      pending.push(...machineSuccessors(block));
    }
    const sides = [true, false].map((side) => group.filter((b) => entering.has(b.label) === side));
    return sides.map((side) => side.slice(0, COMPARED_BLOCKS)).filter((side) => side.length > 1);
  });
}

/** The end that saves most when all its blocks share it. */
function bestTail(forms: readonly (readonly Form[])[], extra: number) {
  let best: { readonly length: number; readonly arms: readonly Form[] } | undefined;
  let most = 0;
  for (const kind of forms)
    for (const one of kind) {
      const lengths = kind.map((other) => {
        let length = 0;
        const limit = Math.min(one.code.length, other.code.length);
        while (length < limit && one.keys.at(-1 - length) !== undefined) {
          if (one.keys.at(-1 - length) !== other.keys.at(-1 - length)) break;
          length += 1;
        }
        return length < Math.max(one.least, other.least) ? 0 : length;
      });
      for (const length of new Set(lengths)) {
        if (length === 0) continue;
        const arms = kind.filter((_, index) => lengths[index]! >= length);
        // A block that is shared as a whole is entered at the shared code itself, without a jump.
        const jumps = arms.filter(({ code }) => code.length > length).length;
        const bytes = (arms.length - 1) * bytesOf(one.code.slice(-length));
        const saved = bytes - extra * Math.min(jumps, arms.length - 1);
        if (saved > most) [best, most] = [{ length, arms }, saved];
      }
    }
  return best;
}

/**
 * Let blocks that end in the same instructions share one copy of them.
 *
 * Only whole instructions that are equal in every respect but their source position are shared, and
 * only between blocks that go on at the same place, inside the same loops. Every path therefore
 * executes what it did, with the same accesses in the same order; it only reaches the shared part
 * by a jump. Where blocks differ in one stored constant, that constant is loaded into X or Y first,
 * see {@link withRegister}. No home is added or changed.
 * @param program Placed program with bound homes.
 * @param cpu Selected CPU facts.
 * @param rule Functions and stores that must not get later or move.
 * @returns The program with shared ends, still to be placed, the changed loads, and every join.
 * @example const { program, edits, tails } = joinEqualTails(layout.program, profile.cpu, rule);
 */
export function joinEqualTails(program: MachineProgram, cpu: CpuFacts, rule: TailRule) {
  const tails: SharedTail[] = [];
  const edits: KnownValueEdit[] = [];
  const unread = continuationStateCheck(program, { programExit: true });
  const entered = labelsWithOffset(program);
  const jump = (target: string): MachineTerminator =>
    Object.freeze({
      kind: "jump",
      opcode: "jmp",
      target,
      cost: machineCost(cpu, "jmp", "absolute"),
    });
  const functions = program.functions.map((fn) => {
    const allowed = rule.joins(fn.id);
    if (allowed === "nothing") return fn;
    // A proof that names a block speaks about the positions in it.
    const { blocks: _blocks, observerBlocks: _source, cycleBlocks: _cycles, ...records } = fn;
    const proofs = text(records);
    const replaced = new Map<string, readonly MachineBlock[]>();
    for (const group of sameContinuations(fn)) {
      const returns = group[0]!.terminator.kind === "return";
      if (returns && allowed !== "returns") continue;
      const open = group.filter(
        ({ label }) => !entered.has(label) && !proofs.includes(JSON.stringify(label)),
      );
      // The first instruction of a function stays, because its label is what callers name.
      const entry = fn.blocks[0]!.instructions[0];
      const key = (i: MachineInstruction) =>
        i === entry || rule.fixed.has(i) ? undefined : tailKey(i);
      let forms: readonly (readonly Form[])[] = [
        open.map((block) => {
          const code = block.instructions;
          return { block, code, keys: code.map(key), least: 1 };
        }),
        ...(["x", "y"] as const).map((register) =>
          open.flatMap((block): Form[] => {
            const [code, least, edit] = withRegister(fn, block, register, cpu, unread) ?? [];
            if (code === undefined || edit?.before.some((i) => rule.fixed.has(i))) return [];
            return [{ block, code, keys: code.map(key), least: least!, edit: edit! }];
          }),
        ),
      ];
      for (;;) {
        const best = bestTail(forms, returns ? 2 : 0);
        if (best === undefined) break;
        // A block that falls into the next one keeps doing so only when the shared end follows it.
        const falls = ({ block }: Form) => Number(block.terminator.kind === "fallthrough");
        const arms = best.arms.toSorted((a, b) => falls(b) - falls(a));
        const owner = arms[0]!.block;
        const label = `${owner.label}.tail.0`;
        const ends = arms.map(({ code }) => code.slice(-best.length));
        const shared: MachineBlock = Object.freeze({
          label,
          instructions: Object.freeze(
            ends[0]!.map((instruction, at) => {
              const all = ends.map((end) => end[at]!);
              const origins = all.flatMap(({ observerOrigins }) => observerOrigins ?? []);
              // The proof of a result byte belongs to one block, so a shared store has none.
              const { storeLabel, ...rest } = instruction;
              return Object.freeze({
                ...(storeLabel?.result === undefined ? instruction : rest),
                ...(origins.length === 0 ? {} : { observerOrigins: Object.freeze(origins) }),
                sharedSources: Object.freeze(
                  all.flatMap(({ source }) => (source === null ? [] : [source])),
                ),
              });
            }),
          ),
          terminator: returns ? owner.terminator : jump(machineSuccessors(owner)[0]!),
        });
        for (const { block, code, edit } of arms) {
          const head = Object.freeze({
            ...block,
            instructions: Object.freeze(code.slice(0, code.length - best.length)),
            terminator: jump(label),
          });
          replaced.set(block.label, block === owner ? [head, shared] : [head]);
          if (edit !== undefined) edits.push(edit);
        }
        tails.push({
          functionId: fn.id,
          label,
          arms: arms.map(({ block, code, edit }) => ({
            label: block.label,
            at: code.length - best.length,
            late: edit === undefined ? 0 : 2,
          })),
        });
        const joined = new Set(arms.map(({ block }) => block));
        forms = forms.map((kind) => kind.filter(({ block }) => !joined.has(block)));
      }
    }
    if (replaced.size === 0) return fn;
    const added = new Map([...replaced].map(([label, made]) => [label, made.map((b) => b.label)]));
    const owned = <Source>(groups: readonly (readonly [Source, readonly string[]])[] | undefined) =>
      groups?.map(([source, labels]) =>
        Object.freeze([source, labels.flatMap((label) => added.get(label) ?? [label])] as const),
      );
    return Object.freeze({
      ...fn,
      blocks: Object.freeze(fn.blocks.flatMap((block) => replaced.get(block.label) ?? [block])),
      ...(fn.observerBlocks === undefined ? {} : { observerBlocks: owned(fn.observerBlocks)! }),
      ...(fn.cycleBlocks === undefined ? {} : { cycleBlocks: owned(fn.cycleBlocks)! }),
    });
  });
  return { program: Object.freeze({ ...program, functions }), edits, tails };
}

/**
 * Label of an arm's end in the programs of {@link separateTails}.
 * @param arm Arm of a join.
 * @returns The label of its own block, or of the part cut off behind it.
 * @example endLabel({ label: "f.1", at: 0, late: 0 }); // "f.1"
 */
export const endLabel = ({ label, at }: TailArm) => (at === 0 ? label : label + VIEW);

/**
 * Apply the changed loads of a join, and nothing else, in the old blocks.
 * @param program Placed program; the changed instructions take as many bytes as the old ones.
 * @param edits Changed loads and their stores.
 * @returns The same blocks with the edits in them.
 * @example const loads = withEdits(layout.program, edits);
 */
export function withEdits(
  program: MachineProgram,
  edits: readonly KnownValueEdit[],
): MachineProgram {
  const edited = new Map(edits.map((edit) => [edit.block, edit]));
  const functions = program.functions.map((fn) => {
    const blocks = fn.blocks.map((block) => {
      const edit = edited.get(block.label);
      if (edit === undefined) return block;
      const instructions = block.instructions.toSpliced(
        edit.index,
        edit.before.length,
        ...edit.after,
      );
      return { ...block, instructions };
    });
    return blocks.every((block, at) => block === fn.blocks[at]) ? fn : { ...fn, blocks };
  });
  return { ...program, functions };
}

/**
 * Show two programs block by block, one with its own ends and one with shared ends.
 *
 * Every arm of the first program is cut in two where its shared end begins. In the second one
 * every arm gets the shared code as a block of its own, at the address where that code really is.
 * Both then have the same blocks, and a check that compares block by block, or adds up clocks along
 * the edges, sees each path as it runs. A jump into shared code from a block that is no arm keeps
 * its label, which no block has any more, and so fails such a check.
 * @param before Placed program in which every arm still has its own end.
 * @param after Placed program with the shared blocks.
 * @param tails Joins that lead from the first to the second.
 * @returns Both programs with corresponding blocks.
 * @example const [own, shared] = separateTails(before, after, tails);
 */
export function separateTails(
  before: MachineProgram,
  after: MachineProgram,
  tails: readonly SharedTail[],
): readonly [MachineProgram, MachineProgram] {
  const arms = new Map(
    tails.flatMap(({ label, arms }) => arms.map((arm) => [arm.label, { ...arm, shared: label }])),
  );
  const sharedLabels = new Set(tails.map(({ label }) => label));
  const all = (program: MachineProgram) =>
    new Map(program.functions.flatMap(({ blocks }) => blocks.map((b) => [b.label, b] as const)));
  const [own, placed] = [all(before), all(after)];
  const view = (program: MachineProgram, cut: (block: MachineBlock) => MachineBlock[]) => ({
    ...program,
    functions: program.functions.map((fn) => ({ ...fn, blocks: fn.blocks.flatMap(cut) })),
  });
  return [
    view(before, (block) => {
      const { at } = arms.get(block.label) ?? { at: 0 };
      if (at === 0) return [block];
      const head = block.instructions.slice(0, at);
      const label = endLabel(arms.get(block.label)!);
      return [
        { ...block, instructions: head, terminator: { kind: "fallthrough", target: label } },
        {
          ...block,
          label,
          origin: block.origin! + bytesOf(head),
          instructions: block.instructions.slice(at),
        },
      ];
    }),
    view(after, (block) => {
      if (sharedLabels.has(block.label)) return [];
      const arm = arms.get(block.label);
      const code = arm && placed.get(arm.shared);
      const old = own.get(block.label);
      const left = old === undefined ? [] : [...machineSuccessors(old)];
      /** An edge into shared code belongs to the arm it replaces: this one, or an empty one behind. */
      const to = (label: string): string => {
        if (!sharedLabels.has(label)) return label;
        if (arm?.shared === label && arm.at > 0) return endLabel(arm);
        const at = left.findIndex((l) => arms.get(l)?.shared === label && arms.get(l)!.at === 0);
        return at < 0 ? label : left.splice(at, 1)[0]!;
      };
      const onward = (label: string) => (arm?.shared === label ? label : to(label));
      if (arm === undefined || code === undefined)
        return [{ ...block, terminator: retargeted(block.terminator, to) }];
      const end = { ...code, terminator: retargeted(code.terminator, onward) };
      const alias = block.terminator.kind === "fallthrough" && block.origin === code.origin;
      return arm.at === 0
        ? [{ ...end, label: alias ? block.label : arm.shared }]
        : [
            { ...block, terminator: retargeted(block.terminator, to) },
            { ...end, label: endLabel(arm) },
          ];
    }),
  ];
}
