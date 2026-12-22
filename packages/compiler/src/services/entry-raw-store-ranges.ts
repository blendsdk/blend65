import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import type { ResultStoreRegion } from "../machine/result-store-proofs.js";
import { requiresStoreRegion, storeRegion } from "../machine/result-store-proofs.js";
import { validRawStoreRange } from "../machine/typed-store-range.js";
import type { StorageRange } from "../storage/storage-types.js";
import { proofInputsVisible } from "./entry-proof-inputs.js";
import { resultRegionUpdates } from "./entry-result-regions.js";
import { ordinaryStorageBody } from "./entry-storage-requests.js";
import { storeFormationMatches } from "./entry-store-formation.js";

/**
 * Authenticate raw address envelopes with the existing complete store-region recipe.
 * Source guards, intervening writes and control edges are captured together. Changed
 * guards, moved stores, copied packets or different final homes withdraw the proof.
 * @param program Actual placed construction and its original source/certificate.
 * @param charge Existing finite address-analysis allowance.
 * @param mapping Proved CPU read mapping, or only unbanked proof inputs qualify.
 * @returns Physical inclusive intervals keyed by the actual writer identity.
 */
export function rawStoreRanges(
  program: MachineProgram,
  charge: (amount: number) => boolean,
  mapping?: number,
): ReadonlyMap<MachineInstruction, readonly StorageRange[]> {
  const result = new Map<MachineInstruction, readonly StorageRange[]>();
  const source = program.cycleSource;
  const certificate = program.cycleStorage;
  if (
    !source ||
    !certificate?.closed ||
    certificate.inventoryHash !== program.storageInventoryHash ||
    certificate.profileId !== program.storageProfileId
  )
    return result;
  const homes = new Map(certificate.homes.map((home) => [home.requestId, home]));
  const checked = new Map<ResultStoreRegion, boolean>();
  for (const fn of program.functions) {
    if (!charge(1 + fn.blocks.reduce((total, block) => total + block.instructions.length, 0)))
      return new Map();
    if (
      !fn.blocks.some((block) =>
        block.instructions.some((instruction) => instruction.storeLabel?.access?.kind === "raw"),
      )
    )
      continue;
    if (!ordinaryStorageBody(program, fn)) continue;
    const owner = source.semantic.functions.find((owner) => owner.id === fn.sourceFunction);
    if (!owner || !proofInputsVisible(fn, program.certifiedStorage ?? [], homes, charge, mapping))
      continue;
    for (const block of fn.blocks)
      for (const [index, instruction] of block.instructions.entries()) {
        if (!charge(1)) return new Map();
        const label = instruction.storeLabel;
        const operation = label?.access?.operation;
        const range = label?.range;
        if (
          !range ||
          !label ||
          label.access?.kind !== "raw" ||
          operation?.kind !== "memory-write" ||
          range.program !== source ||
          label.span !== operation.span ||
          instruction.source !== label.span ||
          instruction.opcode !== "sta" ||
          !validRawStoreRange(range, operation, label.byte) ||
          !requiresStoreRegion(range) ||
          !Number.isSafeInteger(range.start) ||
          !Number.isSafeInteger(range.end) ||
          range.start < 0 ||
          range.start > 65535 ||
          range.end < range.start ||
          range.end - range.start >= 65536
        )
          continue;
        const sourceBlock = owner.blocks.find((block) => block.operations.includes(operation));
        const occurrence = (fn.cycleBlocks ?? fn.observerBlocks)?.find(
          ([block]) => block === sourceBlock,
        )?.[1];
        const region = storeRegion(label.formation, certificate.homes);
        if (
          !sourceBlock ||
          !(occurrence ?? [sourceBlock.id]).includes(block.label) ||
          !region ||
          !storeFormationMatches(block.instructions, index, label.formation, charge)
        )
          continue;
        let valid = checked.get(region);
        if (valid === undefined) {
          valid = resultRegionUpdates(region, program, charge) !== null;
          checked.set(region, valid);
        }
        if (!valid) continue;
        result.set(
          instruction,
          range.end <= 65535
            ? [{ start: range.start, end: range.end }]
            : [
                { start: range.start, end: 65535 },
                { start: 0, end: range.end & 65535 },
              ],
        );
      }
  }
  if (result.size === 0) return result;
  // Unlike a typed object store, a raw destination may cover the compiler's
  // own pointer or captured value homes. A source range alone cannot prove
  // later address bytes survive such a write. Keep every obligation instead
  // of using another conditional range after private input storage is exposed.
  const overlapsPrivate = (ranges: readonly StorageRange[]): boolean =>
    certificate.homes.some((home) =>
      ranges.some((range) => range.start < home.address + home.bytes && range.end >= home.address),
    );
  for (const ranges of result.values()) {
    if (!charge(1 + certificate.homes.length * ranges.length)) return new Map();
    if (overlapsPrivate(ranges)) return new Map();
  }
  const rawSites = new Set<string>();
  const site = (span: {
    readonly sourceId: string;
    readonly start: number;
    readonly end: number;
  }) => `${span.sourceId}:${span.start}:${span.end}`;
  const semantic = source.semanticBeforeProjection ?? source.semantic;
  for (const body of [...semantic.functions, ...semantic.globals])
    for (const block of body.blocks) {
      if (!charge(1 + block.operations.length)) return new Map();
      for (const operation of block.operations)
        if (operation.kind === "memory-write") rawSites.add(site(operation.span));
    }
  for (const fn of [program.startup, ...program.functions])
    for (const block of fn.blocks)
      for (const instruction of block.instructions) {
        if (!charge(1)) return new Map();
        if (
          instruction.source !== null &&
          rawSites.has(site(instruction.source)) &&
          instruction.memory.some((effect) => effect.kind === "write" && effect.volatile) &&
          instruction.operand?.kind === "absolute" &&
          ["absolute", "zero-page"].includes(instruction.mode)
        ) {
          if (!charge(certificate.homes.length)) return new Map();
          if (
            overlapsPrivate([{ start: instruction.operand.value, end: instruction.operand.value }])
          )
            return new Map();
        }
      }
  return result;
}
