import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { BindingId } from "../frontend/semantic-types.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import type { StorageInventory } from "../storage/storage-types.js";
import type { CpuFacts } from "../target/nmos6510.js";
import { ordinaryByteScope } from "./byte-unit-updates.js";
import { plainEntryLabel } from "./call-site-facts.js";
import { bindingLabel, machineInstruction } from "./lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "./machine-types.js";
import type { RegisterPosition, RegisterStart, YCarry } from "./register-carries.js";

/** A comparison that now reads its module byte after the call. */
export interface CallFirstSite {
  /** Owning machine body. */
  readonly owner: string;
  /** Block holding the call and the comparison. */
  readonly label: string;
  /** Label of the module byte the comparison now reads directly. */
  readonly operand: string;
  /** Successor entries where A, N, Z, C and V may differ; empty when nothing differs. */
  readonly successors: readonly string[];
}

/** The private home named by one plain direct access, if that is all the instruction is. */
function homeAccess(instruction: MachineInstruction | undefined, opcode: string) {
  const operand = instruction?.operand;
  return instruction?.opcode === opcode &&
    instruction.mode === "storage" &&
    operand?.kind === "storage" &&
    (operand.offset ?? 0) === 0 &&
    operand.addressByte === undefined &&
    instruction.observerOrigins === undefined
    ? operand.requestId
    : undefined;
}

/** A plain direct load of one ordinary module byte, carrying no observer association. */
function byteLoad(instruction: MachineInstruction | undefined, bytes: ReadonlySet<string>) {
  const operand = instruction?.operand;
  return instruction?.opcode === "lda" &&
    (instruction.mode === "absolute" || instruction.mode === "zero-page") &&
    operand?.kind === "label" &&
    operand.transform === undefined &&
    operand.addressByte === undefined &&
    bytes.has(operand.label) &&
    instruction.observerOrigins === undefined &&
    instruction.memory.every(({ volatile }) => !volatile)
    ? operand.label
    : undefined;
}

/**
 * Whether one instruction of an argument list can be crossed: a load of a
 * non-volatile operand or a store to a private home other than the capture.
 * Neither can write a module byte.
 */
function argumentStep(instruction: MachineInstruction, capture: string): boolean {
  if (instruction.observerOrigins !== undefined) return false;
  if (instruction.memory.some(({ volatile }) => volatile)) return false;
  if (["lda", "ldx", "ldy"].includes(instruction.opcode))
    return ["immediate", "absolute", "zero-page", "storage"].includes(instruction.mode);
  const id =
    homeAccess(instruction, "sta") ??
    homeAccess(instruction, "stx") ??
    homeAccess(instruction, "sty");
  return id !== undefined && id !== capture;
}

/**
 * Whether a call to one source function leaves a module variable unchanged.
 * Every function the call can reach must have known effects, free of volatile
 * raw memory and ordered platform operations, that do not write the variable.
 *
 * Effect summaries follow direct calls only: a call through a function value
 * contributes nothing to its caller's summary. The call graph instead lists
 * every proved target of such a call, and an unresolved one as a callee
 * without a summary, so walking the graph covers both and refuses the unknown.
 * @param program Checked source with effects and the reachable call graph.
 * @param callee Source function entered by the call.
 * @param global Declaration of the module variable.
 */
export function callLeavesGlobal(
  program: Pick<WholeProgram, "effects" | "callGraph">,
  callee: BindingId,
  global: BindingId,
): boolean {
  const effects = new Map(
    program.effects.map((effect) => [bindingIdentityKey(effect.function), effect]),
  );
  const callees = new Map(
    program.callGraph.map((node) => [bindingIdentityKey(node.function), node.callees]),
  );
  const target = bindingIdentityKey(global);
  const pending = [bindingIdentityKey(callee)];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const key = pending.pop()!;
    if (seen.has(key)) continue;
    seen.add(key);
    const effect = effects.get(key);
    const next = callees.get(key);
    if (
      effect === undefined ||
      next === undefined ||
      effect.opaque ||
      effect.writes.some(({ binding }) => bindingIdentityKey(binding) === target)
    )
      return false;
    pending.push(...next.map(bindingIdentityKey));
  }
  return true;
}

/** New index for each old position `0..length` of one block; `undefined` where none survives. */
type PositionMap = readonly (number | undefined)[];

/**
 * Read a plain module byte after a call instead of saving it before.
 *
 * Source order evaluates `g == f(…)` or `g < f(…)` by copying `g` to a
 * private home, passing the arguments, calling, then comparing the result
 * with the copy. When nothing between the copy and the comparison can write
 * `g`, the comparison may read `g` itself. The crossed region holds only plain
 * loads and stores to parameter homes and starts by loading A again, so
 * nothing sees the A, N and Z the removed load left. The callee's transitive
 * effects neither write `g` nor reach volatile memory, and no interrupt
 * handler can run. Then:
 *
 * - `CMP copy` becomes `CMP g`. Every register and flag ends as before.
 * - `STA result; LDA copy; CMP result; BCS/BCC` becomes `CLC; SBC g; BCC/BCS`.
 *   With the result in A, carry after `CLC; SBC g` is set exactly when the
 *   result exceeds `g`, the opposite of the original carry, so the branch
 *   flips. A, N, Z, C and V may differ at both successors.
 *
 * Both private homes stop receiving values. A home certified from the source
 * keeps its reserved slot; a machine-created home nothing names any more is
 * released from the required storage.
 * @param program Checked source with transitive effects.
 * @param machine Bodies after every earlier size rewrite.
 * @param inventory Storage requests, so persistent homes are never dropped.
 * @param cpu Selected CPU facts.
 * @returns Rewritten bodies, each site, every home no longer written, and a map
 *   for positions in rewritten blocks.
 */
export function callFirstComparisons(
  program: WholeProgram,
  machine: Pick<MachineProgram, "functions" | "startup">,
  inventory: Pick<StorageInventory, "requests">,
  cpu: CpuFacts,
) {
  const sites: CallFirstSite[] = [];
  const released: string[] = [];
  const moved = new Map<string, PositionMap>();
  /** Position in the rewritten program, or `undefined` where the old point no longer exists. */
  const remap = ({ label, index }: RegisterPosition): RegisterPosition | undefined => {
    const positions = moved.get(label);
    if (positions === undefined) return { label, index };
    const next = positions[index];
    return next === undefined ? undefined : { label, index: next };
  };
  const scope = ordinaryByteScope(program);
  if (scope === undefined) return { functions: machine.functions, sites, released, remap };
  const globals = new Map(
    program.semantic.globals.map((global) => [bindingLabel("global", global.id), global.id]),
  );
  const entries = new Map<string, MachineFunction>();
  for (const body of machine.functions) {
    entries.set(body.id, body);
    if (body.blocks[0] !== undefined) entries.set(body.blocks[0].label, body);
  }
  const mentions = new Map<string, MachineInstruction[]>();
  for (const { blocks } of [...machine.functions, machine.startup])
    for (const { instructions } of blocks)
      for (const instruction of instructions) {
        const operand = instruction.operand;
        const id =
          operand?.kind === "storage" || operand?.kind === "indirect-y"
            ? operand.requestId
            : undefined;
        if (id !== undefined) mentions.set(id, [...(mentions.get(id) ?? []), instruction]);
      }
  /** A non-persistent home mentioned by exactly these instructions anywhere in the program. */
  const onlyHere = (id: string, here: readonly MachineInstruction[]) => {
    const request = inventory.requests.find((row) => row.id === id);
    const all = mentions.get(id) ?? [];
    return (
      request !== undefined &&
      request.persistent !== true &&
      all.length === here.length &&
      all.every((instruction) => here.includes(instruction))
    );
  };

  /** Rewrite the first eligible comparison in one block. */
  const rewrite = (fn: MachineFunction, block: MachineBlock, homes: Set<string>) => {
    const ins = block.instructions;
    for (let k = 0; k + 2 < ins.length; k += 1) {
      const load = ins[k]!;
      const label = byteLoad(load, scope.bytes);
      const copy = homeAccess(ins[k + 1], "sta");
      // The removed load also supplied A, N and Z. The arguments must load A
      // again before anything, the call included, could use those.
      const reload = ins[k + 2];
      if (
        label === undefined ||
        copy === undefined ||
        reload?.opcode !== "lda" ||
        !argumentStep(reload, copy)
      )
        continue;
      let j = k + 2;
      while (j < ins.length && ins[j]!.opcode !== "jsr" && argumentStep(ins[j]!, copy)) j += 1;
      const call = ins[j];
      const global = globals.get(label);
      const callee = call === undefined ? undefined : entries.get(plainEntryLabel(call) ?? "");
      if (
        call?.opcode !== "jsr" ||
        global === undefined ||
        callee?.sourceFunction === undefined ||
        !callLeavesGlobal(program, callee.sourceFunction, global)
      )
        continue;
      const use = ins[j + 1];
      const crossed = ins.slice(k + 2, j + 1);
      const read = (opcode: string, source: MachineInstruction) =>
        machineInstruction(cpu, opcode, load.mode, load.operand, load.memory, source.source);
      // Old positions before the copy keep their index; the two removed
      // instructions shift everything after them down by two.
      const shifted = (p: number) => (p <= k ? p : p === k + 1 ? undefined : p - 2);
      if (homeAccess(use, "cmp") === copy && onlyHere(copy, [ins[k + 1]!, use!])) {
        homes.add(copy);
        moved.set(
          block.label,
          Array.from({ length: ins.length + 1 }, (_, p) => shifted(p)),
        );
        sites.push({ owner: fn.id, label: block.label, operand: label, successors: [] });
        return Object.freeze({
          ...block,
          instructions: Object.freeze([
            ...ins.slice(0, k),
            ...crossed,
            read("cmp", use!),
            ...ins.slice(j + 2),
          ]),
        });
      }
      const result = homeAccess(use, "sta");
      const terminator = block.terminator;
      if (
        result === undefined ||
        result === copy ||
        j + 4 !== ins.length ||
        homeAccess(ins[j + 2], "lda") !== copy ||
        homeAccess(ins[j + 3], "cmp") !== result ||
        terminator.kind !== "branch" ||
        (terminator.opcode !== "bcs" && terminator.opcode !== "bcc") ||
        terminator.target === terminator.fallthrough ||
        !onlyHere(copy, [ins[k + 1]!, ins[j + 2]!]) ||
        !onlyHere(result, [use!, ins[j + 3]!])
      )
        continue;
      homes.add(copy);
      homes.add(result);
      // The replaced compare sequence has no surviving inner points; its end
      // moves down by three.
      moved.set(
        block.label,
        Array.from({ length: ins.length + 1 }, (_, p) =>
          p <= j + 1 ? shifted(p) : p === ins.length ? p - 3 : undefined,
        ),
      );
      sites.push({
        owner: fn.id,
        label: block.label,
        operand: label,
        successors: [terminator.target, terminator.fallthrough],
      });
      const compare = ins[j + 3]!;
      return Object.freeze({
        ...block,
        instructions: Object.freeze([
          ...ins.slice(0, k),
          ...crossed,
          machineInstruction(cpu, "clc", "implied", null, [], compare.source),
          read("sbc", compare),
        ]),
        terminator: Object.freeze({
          ...terminator,
          opcode: terminator.opcode === "bcs" ? "bcc" : "bcs",
        }),
      });
    }
    return block;
  };

  const functions = machine.functions.map((fn) => {
    if (!scope.owns(fn)) return fn;
    const homes = new Set<string>();
    const blocks = fn.blocks.map((block) => rewrite(fn, block, homes));
    if (homes.size === 0) return fn;
    released.push(...homes);
    return Object.freeze({
      ...fn,
      blocks: Object.freeze(blocks),
      unmaterializedHomes: Object.freeze([...(fn.unmaterializedHomes ?? []), ...homes]),
    });
  });
  return {
    functions: sites.length === 0 ? machine.functions : Object.freeze(functions),
    sites,
    released,
    remap,
  };
}

/**
 * Move proved register positions into blocks the rewrite shortened.
 * @param result Register starts and Y carries proved before the rewrite.
 * @param remap Position map returned with the rewritten bodies.
 * @returns The same obligations at their new positions, or undefined when one
 *   named a point the rewrite removed.
 */
export function remapRegisterObligations(
  result: { readonly starts: readonly RegisterStart[]; readonly carries: readonly YCarry[] },
  remap: (position: RegisterPosition) => RegisterPosition | undefined,
): { readonly starts: readonly RegisterStart[]; readonly carries: readonly YCarry[] } | undefined {
  const all = (positions: readonly RegisterPosition[]) => {
    const moved = positions.map(remap);
    return moved.every((position) => position !== undefined) ? moved : undefined;
  };
  const starts: RegisterStart[] = [];
  for (const start of result.starts) {
    const position = remap(start);
    if (position === undefined) return undefined;
    starts.push({ ...position, changed: start.changed });
  }
  const carries: YCarry[] = [];
  for (const carry of result.carries) {
    const from = remap(carry.from);
    const uses = all(carry.uses);
    const ends = all(carry.ends);
    const calls = all(carry.calls);
    if (from === undefined || uses === undefined || ends === undefined || calls === undefined)
      return undefined;
    carries.push({ from, uses, ends, calls });
  }
  return { starts, carries };
}
