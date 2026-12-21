import type { MachineBlock, MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import type { RouteWorkBudget } from "./route-admission.js";
import { routeValueGraph } from "./route-value-graph.js";
import type { RouteValueNode as FlowNode } from "./route-value-graph.js";
import { routeStorageOwners } from "./route-storage-owners.js";
import { resetRouteLocalWrites } from "./route-local-reset.js";
import {
  routeAddressValue,
  routeMemoryAddress,
  routeReadsMemory,
  routeSharedHome,
} from "./route-memory.js";

/** Entry storage observed at one physical read, joined over all actual call contexts. */
export interface RouteReadInput {
  /** One resolved effective address in every reaching context, or no proved address. */
  address: number | undefined;
  /** Entry bytes or shared storage without a proved same-owner reaching write. */
  entry: boolean;
  /** Some reaching path may already have written this byte. */
  earlierWrite: boolean;
}

/** Attempt-local facts; mutable maps are filled only after the finite flow reaches closure. */
export interface RouteValueFacts {
  /** Reads dominated by initialization or a write in every actual invocation. */
  readonly initialized: Set<MachineInstruction>;
  /** Entry-value observations, including unresolved indirect reads. */
  readonly reads: Map<MachineInstruction, RouteReadInput>;
  /** Tainted architectural state immediately before an instruction or terminator. */
  readonly before: Map<MachineInstruction | MachineBlock, Set<string>>;
  /** Operations producing a tainted value, including stores and memory reads. */
  readonly produced: Set<MachineInstruction>;
  /** Exact contiguous loaded prefix; BSS is not included. */
  image: readonly [number, number] | undefined;
}

/** Fresh state prevents a cached direct-build table from retaining a challenger's facts. */
export function createRouteValueFacts(): RouteValueFacts {
  return {
    initialized: new Set(),
    reads: new Map(),
    before: new Map(),
    produced: new Set(),
    image: undefined,
  };
}

/** Architectural dependency names shared by instructions and decisions. */
export function routeStateNames(state: MachineInstruction["uses"]): string[] {
  return [...state.registers.map((name) => `r:${name}`), ...state.flags.map((name) => `p:${name}`)];
}

/** A missing reaching state is not evidence that a consumer is clean. */
export function routeUntainted(
  facts: RouteValueFacts,
  point: MachineInstruction | MachineBlock,
  names: readonly string[],
): boolean {
  const taint = facts.before.get(point);
  return taint !== undefined && names.every((name) => !taint.has(name));
}

/**
 * Finite may-taint/must-write state. With dirtyDefault=true, memoryBits are
 * known-clean exceptions; otherwise they are tainted bytes. This lets a
 * resolved clean overwrite kill taint even after an unknown-address store.
 */
interface FlowState {
  /** A unique source request owns the last reaching write on every incoming path. */
  readonly ownedWrites: ReadonlyMap<number, string>;
  readonly written: bigint;
  readonly maybeWritten: bigint;
  readonly unknownWrite: boolean;
  readonly registers: ReadonlySet<string>;
  readonly dirtyDefault: boolean;
  readonly memoryBits: bigint;
  readonly constants: ReadonlyMap<string, number>;
  readonly control: boolean;
  /** Explicit pushes only; an unknown or inconsistent depth refuses a matching pop. */
  readonly stack:
    | readonly { readonly taint: boolean; readonly value: number | undefined }[]
    | undefined;
}

/** Actual stores include official read/modify/write opcodes without effect metadata. */
function writes(instruction: MachineInstruction): boolean {
  return (
    instruction.memory.some((effect) => effect.kind === "write") ||
    (instruction.mode !== "accumulator" &&
      ["sta", "stx", "sty", "inc", "dec", "asl", "lsr", "rol", "ror", "pha", "php"].includes(
        instruction.opcode,
      ))
  );
}

/** Layout serializes the entire prefix through the last code or non-BSS object. */
function loadedImage(program: MachineProgram): readonly [number, number] | undefined {
  let end = 0x080c;
  for (const fn of [program.startup, ...program.functions])
    for (const block of fn.blocks) {
      if (block.origin === undefined) return undefined;
      const terminal = block.terminator.kind;
      const width =
        terminal === "fallthrough" || terminal === "unreachable"
          ? 0
          : terminal === "return"
            ? 1
            : terminal === "branch"
              ? 2
              : terminal === "long-branch"
                ? 5
                : 3;
      end = Math.max(
        end,
        block.origin +
          width +
          block.instructions.reduce((sum, instruction) => sum + instruction.cost.bytes, 0) -
          1,
      );
    }
  for (const data of program.data) {
    if (data.kind === "bss" || data.zeropage) continue;
    const address = program.cycleData?.find(([label]) => label === data.id)?.[1];
    if (address === undefined) return undefined;
    end = Math.max(end, address + Math.max(data.bytes.length, data.vicScreenRole ? 1024 : 0) - 1);
  }
  return [0x0801, end];
}

/** Run one finite contextual forward analysis, then publish only its closed reaching states. */
export function deriveRouteValueFacts(
  program: MachineProgram,
  facts: RouteValueFacts,
  seeds: ReadonlySet<MachineInstruction>,
  budget: RouteWorkBudget,
): boolean {
  facts.initialized.clear();
  facts.reads.clear();
  facts.before.clear();
  facts.produced.clear();
  facts.image = loadedImage(program);
  if (facts.image === undefined) return false;
  const roots = routeValueGraph(program, budget);
  if (roots === undefined) return false;
  const owners = routeStorageOwners(program, budget);
  if (owners === undefined) return false;
  const ids = new Map<number, bigint>();
  const bit = (address: number): bigint => {
    let value = ids.get(address);
    if (value === undefined) {
      value = 1n << BigInt(ids.size);
      ids.set(address, value);
    }
    return value;
  };
  // Serialized fill bytes are not initialization of function homes or BSS.
  // A screen's reserved tail likewise has no source-object bytes to initialize.
  const excluded: { start: number; end: number }[] = [];
  for (const home of program.cycleStorage?.homes ?? [])
    excluded.push({ start: home.address, end: home.address + home.bytes });
  for (const data of program.data) {
    if (--budget.remaining < 0) return false;
    const start = program.cycleData?.find(([label]) => label === data.id)?.[1];
    if (start === undefined) continue;
    if (data.kind === "bss") excluded.push({ start, end: start + data.bytes.length });
    else if (data.vicScreenRole && data.bytes.length < 1024)
      excluded.push({ start: start + data.bytes.length, end: start + 1024 });
  }
  const loaded = (address: number) =>
    address >= facts.image![0] &&
    address <= facts.image![1] &&
    !excluded.some((range) => {
      budget.remaining--;
      return address >= range.start && address < range.end;
    });
  let stackMask = 0n;
  for (let address = 0x100; address < 0x200; address++) stackMask |= bit(address);
  const dirty = (state: FlowState, address: number) =>
    state.dirtyDefault !== ((state.memoryBits & bit(address)) !== 0n);
  const initial: FlowState = {
    ownedWrites: new Map(),
    written: 0n,
    maybeWritten: 0n,
    unknownWrite: false,
    registers: new Set(),
    dirtyDefault: false,
    memoryBits: 0n,
    constants: new Map(),
    control: false,
    stack: [],
  };
  const inputs = new Map<FlowNode, FlowState>();
  const pending = new Set<FlowNode>();
  /** Joins preserve may-taint but intersect dominating writes and equal numeric constants. */
  const join = (node: FlowNode, incoming: FlowState): void => {
    const old = inputs.get(node);
    if (old === undefined) {
      inputs.set(node, incoming);
      pending.add(node);
      return;
    }
    const registers = new Set([...old.registers, ...incoming.registers]);
    const constants = new Map(
      [...old.constants].filter(([key, value]) => incoming.constants.get(key) === value),
    );
    const dirtyDefault = old.dirtyDefault || incoming.dirtyDefault;
    const stack =
      old.stack !== undefined &&
      incoming.stack !== undefined &&
      old.stack.length === incoming.stack.length
        ? old.stack.map((item, index) => ({
            taint: item.taint || incoming.stack![index]!.taint,
            value: item.value === incoming.stack![index]!.value ? item.value : undefined,
          }))
        : undefined;
    const memoryBits = !dirtyDefault
      ? old.memoryBits | incoming.memoryBits
      : old.dirtyDefault && incoming.dirtyDefault
        ? old.memoryBits & incoming.memoryBits
        : old.dirtyDefault
          ? old.memoryBits & ~incoming.memoryBits
          : incoming.memoryBits & ~old.memoryBits;
    const ownedWrites = new Map(
      [...old.ownedWrites].filter(
        ([address, owner]) => incoming.ownedWrites.get(address) === owner,
      ),
    );
    const next: FlowState = {
      ownedWrites,
      written: old.written & incoming.written,
      maybeWritten: old.maybeWritten | incoming.maybeWritten,
      unknownWrite: old.unknownWrite || incoming.unknownWrite,
      registers,
      constants,
      dirtyDefault,
      memoryBits,
      control: old.control || incoming.control,
      stack,
    };
    if (
      next.ownedWrites.size === old.ownedWrites.size &&
      next.written === old.written &&
      next.maybeWritten === old.maybeWritten &&
      next.unknownWrite === old.unknownWrite &&
      next.control === old.control &&
      next.dirtyDefault === old.dirtyDefault &&
      next.memoryBits === old.memoryBits &&
      registers.size === old.registers.size &&
      constants.size === old.constants.size &&
      JSON.stringify(stack) === JSON.stringify(old.stack)
    )
      return;
    inputs.set(node, next);
    pending.add(node);
  };
  /** Only a closed numeric pointer/index supplies a physical address; unknown values stay unknown. */
  const effective = (instruction: MachineInstruction, state: FlowState): number | undefined => {
    const direct = routeMemoryAddress(instruction, program);
    if (direct !== undefined) return direct;
    const mode = instruction.mode;
    if (["absolute-x", "absolute-y", "zero-page-x", "zero-page-y"].includes(mode)) {
      const base = routeMemoryAddress({ ...instruction, mode: "absolute" }, program);
      const index = state.constants.get(mode.endsWith("x") ? "r:x" : "r:y");
      return base === undefined || index === undefined
        ? undefined
        : (base + index) & (mode.startsWith("zero-page") ? 0xff : 0xffff);
    }
    if (mode === "indirect-indexed-y") {
      const operand = instruction.operand;
      const pointer = operand?.kind === "absolute" ? operand.value : undefined;
      const low = pointer === undefined ? undefined : state.constants.get(`m:${pointer}`);
      const high =
        pointer === undefined ? undefined : state.constants.get(`m:${(pointer + 1) & 0xff}`);
      const y = state.constants.get("r:y");
      return low === undefined || high === undefined || y === undefined
        ? undefined
        : (low + high * 256 + y) & 0xffff;
    }
    return undefined;
  };
  /** CPU data dependencies, explicit stack bytes and actual stores carry taint forward. */
  const transfer = (node: FlowNode, before: FlowState): FlowState => {
    if (node.entering !== undefined)
      return { ...before, ...resetRouteLocalWrites(program, node.entering, before, bit) };
    const instruction = node.instruction;
    if (instruction === undefined) {
      const end = node.block.terminator;
      const control =
        (end.kind === "branch" || end.kind === "long-branch") &&
        routeStateNames(end.uses).some((name) => before.registers.has(name));
      return control ? { ...before, control: true } : before;
    }
    // The callee and its return edges, not JSR's syntactic register uses,
    // define the state after this boundary.
    if (instruction.opcode === "jsr") return before;
    const address = effective(instruction, before);
    const read = routeReadsMemory(instruction);
    const popped =
      instruction.opcode === "pla" || instruction.opcode === "plp"
        ? before.stack?.at(-1)
        : undefined;
    const pointer =
      instruction.mode === "indirect-indexed-y" && instruction.operand?.kind === "absolute"
        ? instruction.operand.value
        : undefined;
    const pointerTaint =
      pointer !== undefined && (dirty(before, pointer) || dirty(before, (pointer + 1) & 0xff));
    const taint =
      before.control ||
      seeds.has(instruction) ||
      pointerTaint ||
      routeStateNames(instruction.uses).some((name) => before.registers.has(name)) ||
      (read &&
        (instruction.opcode === "pla" || instruction.opcode === "plp"
          ? popped?.taint !== false
          : address === undefined
            ? before.dirtyDefault || before.memoryBits !== 0n
            : dirty(before, address)));
    const constants = new Map(before.constants);
    const literal =
      instruction.mode === "immediate" ? routeAddressValue(instruction, program) : undefined;
    const operand =
      literal ??
      popped?.value ??
      (read && address !== undefined ? constants.get(`m:${address}`) : undefined);
    const opcode = instruction.opcode;
    const target =
      opcode === "ldx" ||
      opcode === "tax" ||
      opcode === "tsx" ||
      opcode === "inx" ||
      opcode === "dex" ||
      opcode === "cpx"
        ? "x"
        : opcode === "ldy" ||
            opcode === "tay" ||
            opcode === "iny" ||
            opcode === "dey" ||
            opcode === "cpy"
          ? "y"
          : opcode === "txs"
            ? "s"
            : "a";
    let value = ["lda", "ldx", "ldy", "pla"].includes(opcode)
      ? operand
      : opcode === "tax" || opcode === "tay"
        ? constants.get("r:a")
        : opcode === "txa" || opcode === "txs"
          ? constants.get("r:x")
          : opcode === "tya"
            ? constants.get("r:y")
            : opcode === "tsx"
              ? constants.get("r:s")
              : undefined;
    const old = constants.get(`r:${target}`);
    const carry = constants.get("p:c");
    let carryValue = opcode === "clc" ? 0 : opcode === "sec" ? 1 : undefined;
    let compared: number | undefined;
    if (["inx", "iny", "dex", "dey"].includes(opcode) && old !== undefined)
      value = (old + (opcode.startsWith("in") ? 1 : -1)) & 0xff;
    if (["inc", "dec"].includes(opcode) && operand !== undefined)
      value = (operand + (opcode === "inc" ? 1 : -1)) & 0xff;
    if (old !== undefined && operand !== undefined) {
      if (opcode === "and") value = old & operand;
      if (opcode === "ora") value = old | operand;
      if (opcode === "eor") value = old ^ operand;
      if (
        (opcode === "adc" || opcode === "sbc") &&
        carry !== undefined &&
        before.constants.get("p:d") === 0
      ) {
        const sum = opcode === "adc" ? old + operand + carry : old - operand - (1 - carry);
        value = sum & 0xff;
        carryValue = opcode === "adc" ? Number(sum > 0xff) : Number(sum >= 0);
      }
      if (["cmp", "cpx", "cpy"].includes(opcode)) {
        compared = (old - operand) & 0xff;
        carryValue = Number(old >= operand);
      }
    }
    const shifted = instruction.mode === "accumulator" ? old : operand;
    if (shifted !== undefined) {
      if (opcode === "asl" || (opcode === "rol" && carry !== undefined)) {
        value = ((shifted << 1) | (opcode === "rol" ? carry! : 0)) & 0xff;
        carryValue = shifted >> 7;
      }
      if (opcode === "lsr" || (opcode === "ror" && carry !== undefined)) {
        value = (shifted >> 1) | (opcode === "ror" ? carry! << 7 : 0);
        carryValue = shifted & 1;
      }
    }
    const registers = new Set(before.registers);
    for (const name of routeStateNames(instruction.defines)) {
      const changed =
        name === "r:s" && ["pha", "php", "pla", "plp"].includes(opcode)
          ? before.registers.has("r:s")
          : taint;
      if (changed) registers.add(name);
      else registers.delete(name);
      constants.delete(name);
    }
    if (value !== undefined && instruction.defines.registers.includes(target))
      constants.set(`r:${target}`, value);
    if (opcode === "cld" || opcode === "sed") constants.set("p:d", opcode === "cld" ? 0 : 1);
    if (opcode === "cli" || opcode === "sei") constants.set("p:i", opcode === "cli" ? 0 : 1);
    if (carryValue !== undefined && instruction.defines.flags.includes("c"))
      constants.set("p:c", carryValue);
    const flagged = compared ?? value;
    if (flagged !== undefined) {
      if (instruction.defines.flags.includes("z")) constants.set("p:z", Number(flagged === 0));
      if (instruction.defines.flags.includes("n")) constants.set("p:n", flagged >> 7);
    }
    const ownedWrites = new Map(before.ownedWrites);
    let written = before.written,
      maybeWritten = before.maybeWritten;
    let dirtyDefault = before.dirtyDefault,
      memoryBits = before.memoryBits,
      unknownWrite = before.unknownWrite;
    if (writes(instruction)) {
      const stored =
        opcode === "sta"
          ? before.constants.get("r:a")
          : opcode === "stx"
            ? before.constants.get("r:x")
            : opcode === "sty"
              ? before.constants.get("r:y")
              : value;
      if (address === undefined) {
        const stack = opcode === "pha" || opcode === "php";
        if (stack) maybeWritten |= stackMask;
        else {
          unknownWrite = true;
          ownedWrites.clear();
        }
        for (const key of constants.keys())
          if (
            key.startsWith("m:") &&
            (!stack || (Number(key.slice(2)) >= 0x100 && Number(key.slice(2)) < 0x200))
          )
            constants.delete(key);
        if (taint) {
          if (!stack) {
            dirtyDefault = true;
            memoryBits = 0n;
          } else if (dirtyDefault) memoryBits &= ~stackMask;
          else memoryBits |= stackMask;
        }
      } else {
        const owner = owners.get(instruction);
        const ownerlessHome =
          owner === undefined &&
          program.cycleStorage?.homes.some(
            (home) => address >= home.address && address < home.address + home.bytes,
          ) === true;
        const writeTaint = taint || ownerlessHome;
        if (owner === undefined) ownedWrites.delete(address);
        else ownedWrites.set(address, owner);
        // A physical write initializes the byte even when its value is not a clean source value.
        written |= bit(address);
        maybeWritten |= bit(address);
        if (stored === undefined || ownerlessHome) constants.delete(`m:${address}`);
        else constants.set(`m:${address}`, stored);
        if (writeTaint !== dirtyDefault) memoryBits |= bit(address);
        else memoryBits &= ~bit(address);
      }
    }
    let stack = before.stack;
    if (opcode === "pha" || opcode === "php")
      stack =
        stack !== undefined && stack.length >= 256
          ? undefined
          : [
              ...(stack ?? []),
              { taint, value: opcode === "pha" ? before.constants.get("r:a") : undefined },
            ];
    else if (opcode === "pla" || opcode === "plp") stack = stack?.slice(0, -1);
    else if (opcode === "txs") stack = undefined;
    return {
      ownedWrites,
      written,
      maybeWritten,
      unknownWrite,
      registers,
      constants,
      dirtyDefault,
      memoryBits,
      control: before.control,
      stack,
    };
  };
  for (const [index, root] of roots.entries())
    join(
      root,
      index === 0
        ? initial
        : {
            ...initial,
            registers: new Set([
              "r:a",
              "r:x",
              "r:y",
              "r:s",
              "p:c",
              "p:z",
              "p:n",
              "p:v",
              "p:d",
              "p:i",
            ]),
          },
    );
  while (pending.size > 0) {
    if (--budget.remaining < 0) return false;
    const node = pending.values().next().value!;
    pending.delete(node);
    const state = inputs.get(node)!;
    const result = transfer(node, state);
    for (const successor of node.successors) join(successor, result);
  }
  const uninitialized = new Set<MachineInstruction>();
  for (const [node, state] of inputs) {
    if (--budget.remaining < 0) return false;
    if (node.entering !== undefined) continue;
    const point = node.instruction ?? node.block;
    const previous = facts.before.get(point) ?? new Set<string>();
    for (const name of state.registers) previous.add(name);
    facts.before.set(point, previous);
    const instruction = node.instruction;
    if (instruction === undefined || instruction.opcode === "jsr") continue;
    const after = transfer(node, state);
    if (
      routeStateNames(instruction.defines).some((name) => after.registers.has(name)) ||
      (writes(instruction) && (after.dirtyDefault || after.memoryBits !== state.memoryBits))
    )
      facts.produced.add(instruction);
    if (!routeReadsMemory(instruction)) continue;
    const address = effective(instruction, state);
    const initialized =
      instruction.opcode === "pla" || instruction.opcode === "plp"
        ? (state.stack?.length ?? 0) > 0
        : address !== undefined && ((state.written & bit(address)) !== 0n || loaded(address));
    const owner = owners.get(instruction);
    const sameOwner =
      initialized &&
      address !== undefined &&
      owner !== undefined &&
      state.ownedWrites.get(address) === owner;
    const entry =
      !initialized || (address !== undefined && routeSharedHome(address, program) && !sameOwner);
    if (!initialized) uninitialized.add(instruction);
    else facts.initialized.add(instruction);
    const read = facts.reads.get(instruction);
    const earlierWrite =
      state.unknownWrite || (address !== undefined && (state.maybeWritten & bit(address)) !== 0n);
    facts.reads.set(instruction, {
      address: read === undefined || read.address === address ? address : undefined,
      entry: entry || read?.entry === true,
      earlierWrite: earlierWrite || read?.earlierWrite === true,
    });
  }
  for (const instruction of uninitialized) facts.initialized.delete(instruction);
  return budget.remaining >= 0;
}
