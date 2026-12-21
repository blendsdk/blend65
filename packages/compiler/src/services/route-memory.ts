import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { bindingLabel } from "../machine/lower-control.js";
import { boundAddressInput } from "../machine/bound-address-origins.js";

/** Whether the selected instruction reads a memory byte, even without optional effect metadata. */
export function routeReadsMemory(instruction: MachineInstruction): boolean {
  return (
    instruction.opcode === "pla" ||
    instruction.opcode === "plp" ||
    instruction.memory.some((effect) => effect.kind === "read") ||
    (instruction.mode !== "immediate" &&
      instruction.mode !== "implied" &&
      instruction.mode !== "accumulator" &&
      [
        "lda",
        "ldx",
        "ldy",
        "cmp",
        "cpx",
        "cpy",
        "bit",
        "and",
        "ora",
        "eor",
        "adc",
        "sbc",
        "inc",
        "dec",
        "asl",
        "lsr",
        "rol",
        "ror",
      ].includes(instruction.opcode))
  );
}

/** Resolve only a direct selected byte; an index or indirect pointer is not its effective address. */
export function routeMemoryAddress(
  instruction: MachineInstruction,
  program: MachineProgram,
): number | undefined {
  if (instruction.mode !== "absolute" && instruction.mode !== "zero-page") return undefined;
  const operand = instruction.operand;
  if (operand?.kind === "absolute") return operand.value;
  if (
    operand?.kind !== "label" ||
    operand.addressByte !== undefined ||
    operand.transform !== undefined ||
    operand.addressTransform !== undefined
  )
    return undefined;
  const base = program.cycleData?.find(([label]) => label === operand.label)?.[1];
  return base === undefined ? undefined : base + (operand.offset ?? 0);
}

/** C64 processor-port and I/O bytes are observations, never equal reusable memory inputs. */
export function routeDeviceAddress(address: number): boolean {
  return address < 2 || (address >= 0xd000 && address < 0xe000);
}

/** Whether an operand materializes a layout-dependent value rather than reading a cell. */
export function routePlacementInput(instruction: MachineInstruction): boolean {
  const operand = instruction.operand;
  return (
    boundAddressInput(instruction) ||
    instruction.foldedBlockIndex === true ||
    instruction.foldedVicField === true ||
    (operand?.kind === "label" &&
      (instruction.mode === "immediate" ||
        operand.addressByte !== undefined ||
        operand.transform !== undefined ||
        operand.addressTransform !== undefined))
  );
}

/**
 * Resolve an address value using this construction's final placement.
 * Unresolved target-specific transforms never gain identity from their label spelling.
 */
export function routeAddressValue(
  instruction: MachineInstruction,
  program: MachineProgram,
): number | undefined {
  const operand = instruction.operand;
  if (operand?.kind === "immediate") return operand.value;
  if (operand?.kind !== "label" || operand.transform !== undefined) return undefined;
  const base =
    program.cycleData?.find(([label]) => label === operand.label)?.[1] ??
    [program.startup, ...program.functions].find((fn) => fn.id === operand.label)?.blocks[0]
      ?.origin;
  if (base === undefined) return undefined;
  const address = base + (operand.offset ?? 0);
  if (!Number.isInteger(address) || address < 0 || address > 0xffff) return undefined;
  if (operand.addressTransform === "block-index") return (address >> 6) & 0xff;
  if (operand.addressTransform !== undefined) return undefined;
  return operand.addressByte === "low"
    ? address & 0xff
    : operand.addressByte === "high"
      ? address >> 8
      : address;
}

/** Multiple physical owners cannot supply source-variable identity, even after a write. */
export function routeSharedHome(address: number, program: MachineProgram): boolean {
  const homes =
    program.cycleStorage?.homes.filter(
      (home) => address >= home.address && address < home.address + home.bytes,
    ).length ?? 0;
  const data = program.data.filter((item) => {
    const base = program.cycleData?.find(([label]) => label === item.id)?.[1];
    return base !== undefined && address >= base && address < base + item.bytes.length;
  }).length;
  return homes + data > 1;
}

/**
 * Authenticate a read as one source-variable home or immutable resident byte.
 * Shared frames and anonymous scratch do not inherit source-value equality.
 * @param instruction Actual final read.
 * @param program Construction owning the final certificate and data placement.
 * @param initialized A reaching write or initialization dominates this actual read.
 * @returns Whether this byte can supply a stable symbolic input identity.
 */
export function routeCertifiedRead(
  instruction: MachineInstruction,
  program: MachineProgram,
  initialized = false,
): boolean {
  const operand = instruction.operand;
  const direct =
    instruction.mode === "absolute-x" || instruction.mode === "absolute-y"
      ? { ...instruction, mode: "absolute" }
      : instruction;
  const address = routeMemoryAddress(direct, program);
  if (
    address === undefined ||
    routeDeviceAddress(address) ||
    instruction.memory.some((effect) => effect.volatile)
  )
    return false;
  const homes =
    program.cycleStorage?.homes.filter(
      (home) => address >= home.address && address < home.address + home.bytes,
    ) ?? [];
  const certificate = program.cycleStorage;
  if (
    homes.length === 1 &&
    certificate?.closed === true &&
    certificate.inventoryHash === program.storageInventoryHash &&
    certificate.profileId === program.storageProfileId
  ) {
    const request = program.certifiedStorage?.find((item) => item.id === homes[0]!.requestId);
    if (
      initialized &&
      request?.binding !== null &&
      request?.binding !== undefined &&
      request.bytes === homes[0]!.bytes &&
      (request.storageClass === "local" || request.storageClass === "parameter")
    )
      return true;
  }
  const dataHomes = program.data.filter((data) => {
    const base = program.cycleData?.find(([label]) => label === data.id)?.[1];
    return base !== undefined && address >= base && address < base + data.bytes.length;
  });
  return (
    homes.length === 0 &&
    dataHomes.length === 1 &&
    dataHomes.some((data) => {
      // A selected source-data label is already symbolic source storage. Do not
      // grant that identity to an anonymous absolute address at the same byte.
      const source = program.cycleSource?.semanticBeforeProjection ?? program.cycleSource?.semantic;
      const sourceVariable =
        operand?.kind === "label" &&
        operand.label === data.id &&
        source?.globals.some((global) => data.id === bindingLabel("global", global.id)) === true &&
        (data.kind === "global" || data.kind === "bss");
      if ((!sourceVariable || !initialized) && data.kind !== "immutable" && data.kind !== "asset")
        return false;
      const base = program.cycleData?.find(([label]) => label === data.id)?.[1];
      return base !== undefined && address >= base && address < base + data.bytes.length;
    })
  );
}
