import { bindingIdentityKey, semanticTypeKey } from "../frontend/semantic-types.js";
import type { StorageRequest } from "../storage/storage-types.js";
import type { CpuFacts } from "../target/nmos6510.js";
import { plainEntryLabel } from "./call-site-facts.js";
import { retentionByteAccess, untouchedCallRegister } from "./call-register-retention.js";
import { byteContinuationQuery, BYTE_WINDOW_CHANGED, machineInstruction } from "./lower-control.js";
import type { MachineFunction, MachineInstruction } from "./machine-types.js";

/** Resolve the two direct deliveries, keeping the source object independent of pointer contents. */
function delivery(
  instructions: readonly MachineInstruction[],
  start: number,
): { readonly base: string; readonly pointer: string } | null {
  const [loadLow, storeLow, loadHigh, storeHigh] = instructions.slice(start, start + 4);
  if (
    loadLow?.opcode !== "lda" ||
    loadHigh?.opcode !== "lda" ||
    storeLow?.opcode !== "sta" ||
    storeHigh?.opcode !== "sta" ||
    ![loadLow, storeLow, loadHigh, storeHigh].every(
      (instruction) => instruction.observerOrigins === undefined && instruction.memory.length === 0,
    )
  )
    return null;
  const low = loadLow.operand;
  const high = loadHigh.operand;
  const lowSlot = retentionByteAccess(storeLow, "write");
  const highSlot = retentionByteAccess(storeHigh, "write");
  return loadLow.mode === "immediate" &&
    loadHigh.mode === "immediate" &&
    low?.kind === "storage" &&
    high?.kind === "storage" &&
    low.addressByte === "low" &&
    high.addressByte === "high" &&
    (low.offset ?? 0) === 0 &&
    (high.offset ?? 0) === 0 &&
    low.requestId === high.requestId &&
    lowSlot?.offset === 0 &&
    highSlot?.offset === 1 &&
    lowSlot.requestId === highSlot.requestId
    ? { base: low.requestId, pointer: lowSlot.requestId }
    : null;
}

/** Match a continuation instruction that kills A, or A and the second load's N/Z. */
function replacesAccumulator(instruction: MachineInstruction | undefined, flags = false): boolean {
  return (
    instruction !== undefined &&
    instruction.defines.registers.includes("a") &&
    !instruction.uses.registers.includes("a") &&
    (!flags ||
      (instruction.defines.flags.includes("n") &&
        instruction.defines.flags.includes("z") &&
        !instruction.uses.flags.includes("n") &&
        !instruction.uses.flags.includes("z")))
  );
}

/**
 * Use X for both high-address stores in the final ordinary two-call main.
 * Both deliveries still write their own existing ABI pair at the original
 * point. The first callee must not see the different incoming A or X; the
 * second load's A and N/Z must die before the second call sees them.
 * @param functions Final symbolic callees and caller, with tail decisions already made.
 * @param startup Actual restoration that will consume the terminal jump.
 * @param requests Original declarations and machine-created storage demands.
 * @param cpu Selected instruction forms and costs.
 * @param mainKey Identity of the checked ordinary entry.
 * @returns A new function list if the exact rewrite is proved, otherwise the input list.
 * @example const held = retainFixedHighAddress(functions, startup, requests, cpu, mainKey);
 */
export function retainFixedHighAddress(
  functions: readonly MachineFunction[],
  startup: MachineFunction,
  requests: readonly StorageRequest[],
  cpu: CpuFacts,
  mainKey: string,
): readonly MachineFunction[] {
  const main = functions.find(
    ({ sourceFunction }) =>
      sourceFunction !== undefined && bindingIdentityKey(sourceFunction) === mainKey,
  );
  const block = main?.blocks[0];
  if (
    main === undefined ||
    main.placement !== undefined ||
    main.blocks.length !== 1 ||
    block?.terminator.kind !== "jump" ||
    block.terminator.target !== "startup.restore" ||
    block.indirectTargets !== undefined
  )
    return functions;
  const { instructions } = block;
  const calls = instructions.flatMap((instruction, index) =>
    instruction.opcode === "jsr"
      ? [{ instruction, index, label: plainEntryLabel(instruction) }]
      : [],
  );
  const [first, second] = calls;
  if (calls.length !== 2 || first?.label === undefined || second?.label === undefined)
    return functions;
  const firstBody = functions.find(({ id }) => id === first.label);
  const secondBody = functions.find(({ id }) => id === second.label);
  const early = delivery(instructions, first.index - 4);
  // The static byte parameter follows the borrowed pair and kills A and N/Z.
  const late = delivery(instructions, second.index - 6);
  if (
    firstBody?.sourceFunction === undefined ||
    secondBody?.sourceFunction === undefined ||
    firstBody === secondBody ||
    early === null ||
    late === null ||
    early.base !== late.base ||
    early.pointer === late.pointer ||
    first.index + 4 >= second.index ||
    !replacesAccumulator(firstBody.blocks[0]?.instructions[0]) ||
    !replacesAccumulator(instructions[second.index - 2], true)
  )
    return functions;
  const declared = new Map(requests.map((request) => [request.id, request]));
  const base = declared.get(early.base);
  const result = declared.get(early.pointer);
  const argument = declared.get(late.pointer);
  if (
    base?.storageClass !== "local" ||
    base.persistent === true ||
    bindingIdentityKey(base.owner) !== mainKey ||
    (base.type?.kind !== "array" && base.type?.kind !== "struct") ||
    result?.storageClass !== "pointer" ||
    result.value !== "aggregate-return-destination" ||
    result.owner !== firstBody.sourceFunction ||
    argument?.storageClass !== "parameter" ||
    argument.owner !== secondBody.sourceFunction ||
    argument.bytes !== 2 ||
    argument.type === null ||
    semanticTypeKey(argument.type) !== semanticTypeKey(base.type)
  )
    return functions;
  const bodies = [startup, ...functions];
  if (
    !untouchedCallRegister(bodies, first.instruction, "x") ||
    !untouchedCallRegister(bodies, second.instruction, "x") ||
    !byteContinuationQuery(new Map(startup.blocks.map((item) => [item.label, item])))(
      block.terminator.target,
      0,
      BYTE_WINDOW_CHANGED.x,
    )
  )
    return functions;
  // Apart from the proved direct calls, no instruction may see or alter X
  // before restoration, including implicit indexed addressing.
  if (
    instructions
      .slice(first.index + 1)
      .some(
        (instruction) =>
          instruction !== second.instruction &&
          (instruction.uses.registers.includes("x") ||
            instruction.defines.registers.includes("x") ||
            instruction.mode.endsWith("-x") ||
            ["jmp", "rts", "rti", "brk"].includes(instruction.opcode)),
      )
  )
    return functions;
  const firstHigh = first.index - 2;
  const secondHigh = second.index - 4;
  const next = instructions.flatMap((instruction, index) => {
    if (index === secondHigh) return [];
    if (index === firstHigh || index === firstHigh + 1 || index === secondHigh + 1)
      return [
        machineInstruction(
          cpu,
          index === firstHigh ? "ldx" : "stx",
          instruction.mode,
          instruction.operand,
          instruction.memory,
          instruction.source,
        ),
      ];
    return [instruction];
  });
  const changed = Object.freeze({
    ...main,
    blocks: Object.freeze([Object.freeze({ ...block, instructions: Object.freeze(next) })]),
  });
  return Object.freeze(functions.map((fn) => (fn === main ? changed : fn)));
}
