import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { routeMemoryAddress } from "./route-memory.js";
import type { RouteWorkBudget } from "./route-admission.js";

/**
 * Identify physical accesses from exact source positions and existing request lifetimes.
 * A call's argument stores additionally need its actual JSR and unique callee parameter.
 * Missing requests, ambiguous live demands and absent anchors never choose an owner.
 * @param program Final construction with its closed storage certificate.
 * @param budget Shared finite proof-work allowance.
 * @returns Unique request owners, or no usable result after budget exhaustion.
 */
export function routeStorageOwners(
  program: MachineProgram,
  budget: RouteWorkBudget,
): Map<MachineInstruction, string> | undefined {
  const result = new Map<MachineInstruction, string>();
  const certificate = program.cycleStorage;
  if (
    certificate?.closed !== true ||
    certificate.inventoryHash !== program.storageInventoryHash ||
    certificate.profileId !== program.storageProfileId
  )
    return result;
  for (const fn of program.functions) {
    if (fn.sourceFunction === undefined) continue;
    const owner = bindingIdentityKey(fn.sourceFunction);
    for (const block of fn.blocks) {
      const anchors =
        fn.cycleBlocks
          ?.filter(([, labels]) => labels.includes(block.label))
          .map(([source]) => source) ?? [];
      for (const [index, instruction] of block.instructions.entries()) {
        if (--budget.remaining < 0) return undefined;
        const address = routeMemoryAddress(instruction, program);
        if (
          address === undefined ||
          instruction.source === null ||
          instruction.memory.some((effect) => effect.kind === "write" && effect.volatile)
        )
          continue;
        const homes = certificate.homes.filter(
          (home) => address >= home.address && address < home.address + home.bytes,
        );
        if (homes.length === 0) continue;
        const requests = homes.map((home) =>
          program.certifiedStorage?.find((request) => request.id === home.requestId),
        );
        if (requests.some((request) => request === undefined)) continue;
        const positions = anchors.flatMap((source) =>
          source.operations
            .map((operation, position) => ({ operation, position, block: source.id }))
            .filter(
              ({ operation }) =>
                JSON.stringify(operation.span) === JSON.stringify(instruction.source),
            ),
        );
        const selected = new Set<string>();
        for (const request of requests) {
          if (--budget.remaining < 0) return undefined;
          if (request === undefined || bindingIdentityKey(request.owner) !== owner) continue;
          if (
            positions.some((position) =>
              [request.lifetime.definition, ...request.lifetime.liveAt].some(
                (at) => at.block === position.block && at.operation === position.position,
              ),
            )
          )
            selected.add(request.id);
        }
        // A caller can write a callee's parameter before entering that callee.
        // Require both the source call and its real machine target; address overlap alone is not ownership.
        if (["sta", "stx", "sty"].includes(instruction.opcode)) {
          const call = block.instructions.slice(index + 1).find((item) => item.opcode === "jsr");
          const operand = call?.operand;
          const callee =
            operand?.kind === "label"
              ? program.functions.find((item) => item.id === operand.label)
              : undefined;
          const calleeSource = callee?.sourceFunction;
          if (
            calleeSource !== undefined &&
            call?.source !== null &&
            JSON.stringify(call?.source) === JSON.stringify(instruction.source) &&
            positions.some(
              ({ operation }) =>
                operation.kind === "call" &&
                bindingIdentityKey(operation.callee) === bindingIdentityKey(calleeSource),
            )
          ) {
            for (const request of requests)
              if (
                request?.storageClass === "parameter" &&
                bindingIdentityKey(request.owner) === bindingIdentityKey(calleeSource)
              )
                selected.add(request.id);
          }
        }
        if (selected.size === 1) result.set(instruction, selected.values().next().value!);
      }
    }
  }
  return result;
}
