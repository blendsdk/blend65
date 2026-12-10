import type { WholeProgram } from "../semantic/whole-program.js";
import { machineStorageAccesses } from "../storage/interference.js";
import type { StorageInventory } from "../storage/storage-types.js";
import type { CpuFacts } from "../target/nmos6510.js";
import { ordinaryByteScope } from "./byte-unit-updates.js";
import { directCallSites } from "./call-site-facts.js";
import type { DirectCallSite } from "./call-site-facts.js";
import { machineInstruction } from "./lower-control.js";
import type {
  MachineFunction,
  MachineInstruction,
  MachineOperand,
  MachineProgram,
} from "./machine-types.js";
import type { RegisterPosition } from "./register-carries.js";

/** Untransformed symbolic operands carry the same resident identity through binding. */
type ModuleByte = Extract<MachineOperand, { readonly kind: "label" }>;

/** Match a direct, unobserved operation on a parameter's whole byte. */
function parameterAccess(instruction: MachineInstruction | undefined, request: string): boolean {
  const operand = instruction?.operand;
  return (
    instruction?.mode === "storage" &&
    operand?.kind === "storage" &&
    operand.requestId === request &&
    (operand.offset ?? 0) === 0 &&
    operand.addressByte === undefined &&
    instruction.memory.length === 0 &&
    instruction.observerOrigins === undefined
  );
}

/** Match an ordinary resident byte load, with no indexing, relocation or observer. */
function residentLoad(
  instruction: MachineInstruction | undefined,
  residents: ReadonlySet<string>,
  plain: ReadonlySet<string>,
): ModuleByte | undefined {
  const operand = instruction?.operand;
  if (
    instruction?.opcode === "lda" &&
    instruction.mode === "zero-page" &&
    instruction.memory.length === 0 &&
    instruction.observerOrigins === undefined &&
    operand?.kind === "label" &&
    (operand.offset ?? 0) === 0 &&
    operand.addressByte === undefined &&
    operand.transform === undefined &&
    operand.addressTransform === undefined &&
    residents.has(operand.label) &&
    plain.has(operand.label)
  )
    return operand;
}

/** Read the two load/store pairs immediately before one counted call. */
function argumentWindow(
  { block, index }: DirectCallSite,
  parameters: readonly [string, string],
  residents: ReadonlySet<string>,
  plain: ReadonlySet<string>,
) {
  const [first, firstStore, second, secondStore] = block.instructions.slice(
    Math.max(0, index - 4),
    index,
  );
  const left = residentLoad(first, residents, plain);
  const right = residentLoad(second, residents, plain);
  if (
    index < 4 ||
    left === undefined ||
    right === undefined ||
    firstStore?.opcode !== "sta" ||
    secondStore?.opcode !== "sta" ||
    !parameterAccess(firstStore, parameters[0]) ||
    !parameterAccess(secondStore, parameters[1])
  )
    return;
  return { operands: [left, right] as const, stores: [firstStore, secondStore] as const };
}

/** Mainline code with one ordinary invocation contract and no shared observer body. */
function ordinaryBody(body: MachineFunction): boolean {
  return (
    body.executionContext?.domain === "main" &&
    body.executionContext.activationRoot === undefined &&
    body.observerBodies === undefined
  );
}

/**
 * Specialize one private two-byte leaf whose direct callers all pass the same
 * pair of resident globals. The only crossed work is the two plain loads and
 * parameter stores, then `JSR`. The callee cannot write the globals, and no
 * asynchronous route or raw access admitted by the final layout can change
 * them behind the call. The leaf uses each parameter just once: its entry
 * loads the first, and a comparison reads the second. The new entry load
 * gets the same byte and overwrites all incoming A/N/Z differences before
 * any instruction can see them.
 *
 * Keep the old reservations and mark them unavailable for debugging. An
 * unobserved slot is not made available to another owner by this rewrite.
 * @param program Checked source and its complete effect and entry facts.
 * @param machine Symbolic bodies after resident addressing is selected.
 * @param inventory Declared static storage, including original parameter homes.
 * @param residents Labels proved to be resident by the candidate's final observer.
 * @param cpu Selected CPU used to build the replacement reads.
 * @returns One rewritten leaf and its callers, with remapped instruction positions.
 */
export function specializePrivateByteArguments(
  program: WholeProgram,
  machine: Pick<MachineProgram, "functions" | "startup">,
  inventory: Pick<StorageInventory, "requests">,
  residents: ReadonlySet<string>,
  cpu: CpuFacts,
) {
  const scope = ordinaryByteScope(program);
  if (scope === undefined || residents.size === 0) return;
  const bodies = [...machine.functions, machine.startup];
  const accesses = machineStorageAccesses(bodies);

  /** Prove every entry and every parameter access before replacing any of them. */
  const specialize = (body: MachineFunction) => {
    const source = program.semantic.functions.find(({ id }) => id === body.sourceFunction);
    if (
      source === undefined ||
      source.id === program.semantic.main ||
      source.exported !== false ||
      source.entryKind !== "ordinary" ||
      source.placement != null ||
      source.parameters.length !== 2 ||
      !source.parameters.every(({ type }) => type.kind === "scalar" && type.name === "byte") ||
      !ordinaryBody(body) ||
      bodies.some((other) => other !== body && other.sourceFunction === source.id)
    )
      return;
    const effect = program.effects.find(({ function: owner }) => owner === source.id);
    const graph = program.callGraph.find(({ function: owner }) => owner === source.id);
    if (
      effect === undefined ||
      effect.opaque ||
      effect.reads.length !== 0 ||
      effect.writes.length !== 0 ||
      effect.operationEffects.length !== 0 ||
      graph?.callees.length !== 0 ||
      body.blocks.some(({ instructions }) => instructions.some(({ opcode }) => opcode === "jsr"))
    )
      return;

    const requests = source.parameters.map(({ id }) =>
      inventory.requests.filter(
        (request) =>
          request.binding === id &&
          request.owner === source.id &&
          request.storageClass === "parameter" &&
          request.domain === "main" &&
          request.activationRoot === undefined &&
          request.persistent !== true &&
          request.bytes === 1,
      ),
    );
    const [left, right] = requests;
    if (left?.length !== 1 || right?.length !== 1 || left[0]!.id === right[0]!.id) return;
    const parameters = [left[0]!.id, right[0]!.id] as const;
    const calls = directCallSites(bodies, body);
    if (calls === null || !calls.every(({ caller }) => scope.owns(caller))) return;
    const windows = calls.map((site) => argumentWindow(site, parameters, residents, scope.bytes));
    const operands = windows[0]?.operands;
    if (operands === undefined) return;

    const removed = new Map<string, number[]>();
    const stores = [new Set<MachineInstruction>(), new Set<MachineInstruction>()] as const;
    for (const [at, { block, index }] of calls.entries()) {
      const window = windows[at];
      if (
        window === undefined ||
        window.operands[0].label !== operands[0].label ||
        window.operands[1].label !== operands[1].label
      )
        return;
      stores[0].add(window.stores[0]);
      stores[1].add(window.stores[1]);
      const ends = removed.get(block.label) ?? [];
      ends.push(index);
      removed.set(block.label, ends);
    }

    const entry = body.blocks[0]?.instructions[0];
    const reads = new Map<MachineInstruction, MachineInstruction>();
    for (const index of [0, 1] as const) {
      const request = parameters[index];
      const argumentStores = stores[index];
      const opcode = index === 0 ? "lda" : "cmp";
      let read: MachineInstruction | undefined;
      for (const { function: owner, instruction } of accesses.get(request) ?? []) {
        if (owner !== body) {
          if (!argumentStores.delete(instruction)) return;
          continue;
        }
        if (
          read !== undefined ||
          !parameterAccess(instruction, request) ||
          instruction.opcode !== opcode ||
          (index === 0 && instruction !== entry)
        )
          return;
        read = instruction;
      }
      if (read === undefined || argumentStores.size !== 0) return;
      reads.set(
        read,
        machineInstruction(cpu, opcode, "zero-page", operands[index], [], read.source),
      );
    }
    return { parameters, reads, removed };
  };

  for (const body of machine.functions) {
    const proof = specialize(body);
    if (proof === undefined) continue;
    const { parameters, reads, removed } = proof;
    const functions = machine.functions.map((fn) => {
      const blocks = fn.blocks.map((block) => {
        const ends = removed.get(block.label);
        if (fn !== body && ends === undefined) return block;
        return Object.freeze({
          ...block,
          instructions: Object.freeze(
            block.instructions.flatMap((instruction, index) =>
              ends?.some((end) => end - 4 <= index && index < end)
                ? []
                : [reads.get(instruction) ?? instruction],
            ),
          ),
        });
      });
      if (fn === body)
        return Object.freeze({
          ...fn,
          blocks: Object.freeze(blocks),
          unmaterializedHomes: Object.freeze([...(fn.unmaterializedHomes ?? []), ...parameters]),
        });
      return blocks.every((block, index) => block === fn.blocks[index])
        ? fn
        : Object.freeze({ ...fn, blocks: Object.freeze(blocks) });
    });

    /** Points inside a removed argument window no longer have a corresponding position. */
    const remap = (position: RegisterPosition): RegisterPosition | undefined => {
      let index = position.index;
      for (const end of removed.get(position.label) ?? []) {
        if (end <= position.index) index -= 4;
        else if (end - 4 < position.index) return;
      }
      return { label: position.label, index };
    };
    return { functions: Object.freeze(functions), remap, parameters };
  }
}
