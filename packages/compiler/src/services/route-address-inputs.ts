import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { boundAddressOrigin } from "../machine/bound-address-origins.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { routeAddressValue } from "./route-memory.js";
import type { RouteWorkBudget } from "./route-admission.js";

/**
 * A layout-derived constant is not an input when its resolved number is unchanged.
 * Bound immediates retain their original request independently of consumer spans.
 * Function labels identify the actual machine variant, never the first source-level match.
 * No instruction in the other build is required.
 * @param instruction Actual immediate or address-transform instruction.
 * @param program Construction containing the instruction.
 * @param other Other construction of the same checked source.
 * @param budget Shared finite proof-work allowance.
 * @returns Whether unchanged numeric placement alone discharges this materialization.
 */
export function routeStableAddress(
  instruction: MachineInstruction,
  program: MachineProgram,
  other: MachineProgram,
  budget: RouteWorkBudget,
): boolean {
  if (instruction.operand?.kind === "label") {
    const value = routeAddressValue(instruction, program);
    return value !== undefined && value === routeAddressValue(instruction, other);
  }
  const origin = boundAddressOrigin(instruction);
  if (origin === undefined) return false;
  const request = program.certifiedStorage?.find((item) => item.id === origin.requestId);
  if (request?.binding === undefined || request.binding === null) return false;
  const binding = bindingIdentityKey(request.binding);
  const owner = bindingIdentityKey(request.owner);
  const matches = (other.certifiedStorage ?? []).filter((item) => {
    if (--budget.remaining < 0) return false;
    return (
      item.binding !== null &&
      bindingIdentityKey(item.binding) === binding &&
      bindingIdentityKey(item.owner) === owner &&
      item.storageClass === request.storageClass
    );
  });
  if (budget.remaining < 0 || matches.length !== 1) return false;
  const address = program.cycleStorage?.homes.find(
    (home) => home.requestId === request.id,
  )?.address;
  const counterpart = other.cycleStorage?.homes.find(
    (home) => home.requestId === matches[0]!.id,
  )?.address;
  if (
    address === undefined ||
    counterpart === undefined ||
    !Number.isInteger(origin.offset) ||
    origin.offset < 0 ||
    origin.offset > request.bytes ||
    origin.offset > matches[0]!.bytes
  )
    return false;
  const resolved = address + origin.offset;
  const otherResolved = counterpart + origin.offset;
  if (resolved > 0xffff || otherResolved > 0xffff) return false;
  const byte = (value: number) => (origin.byte === "low" ? value & 0xff : value >> 8);
  return (
    instruction.operand?.kind === "immediate" &&
    instruction.operand.value === byte(resolved) &&
    byte(resolved) === byte(otherResolved)
  );
}
