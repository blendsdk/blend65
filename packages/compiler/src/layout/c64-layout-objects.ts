import { fallsIntoAnotherBody, jumpIntoNext, leastSavingToEnd } from "./c64-layout-continuation.js";
import type { SourceSpan } from "../project/types.js";
import type { StorageClosureCertificate } from "../storage/storage-types.js";
import type { TargetProfile } from "../target/profile.js";
import { repairMachineBranches } from "../machine/block-layout.js";
import { machineCost, machineSuccessors } from "../machine/lower-control.js";
import { foldedAddressOperand } from "../machine/bound-address-origins.js";
import { transformCachedStoreRegions } from "../machine/result-store-proofs.js";
import { vicConsumerAlignment, vicFieldFailure, vicFieldValue } from "../machine/vic-fields.js";
import type { MachineInstruction } from "../machine/machine-types.js";
import type {
  MachineBlock,
  MachineDataObject,
  MachineFunction,
  MachineProgram,
} from "../machine/machine-types.js";
import type { C64LayoutInterval } from "./c64-layout.js";
import { overlaps } from "./c64-layout-placement.js";

/** Return the selected encoded size of one machine function. */
export function functionBytes(fn: MachineFunction): number | null {
  let bytes = 0;
  for (const block of fn.blocks) {
    for (const instruction of block.instructions) bytes += instruction.cost.bytes;
    const terminator = block.terminator;
    if (terminator.kind === "branch") bytes += 2;
    else if (terminator.kind === "long-branch") bytes += 5;
    else if (terminator.kind === "jump") bytes += 3;
    else if (terminator.kind === "return") bytes += terminator.cost?.bytes ?? 1;
  }
  return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null;
}

/** Return the selected encoded size of one machine block. */
export function blockBytes(block: MachineFunction["blocks"][number]): number | null {
  return functionBytes(Object.freeze({ id: block.label, blocks: Object.freeze([block]) }));
}

/** Compare stable identities without locale-dependent collation. */
export function compareIds(left: { readonly id: string }, right: { readonly id: string }): number {
  return Buffer.compare(Buffer.from(left.id), Buffer.from(right.id));
}

/** Add one interval only if it is valid and non-overlapping. */
export function addInterval(intervals: C64LayoutInterval[], interval: C64LayoutInterval): boolean {
  if (
    interval.start < 0 ||
    interval.end > 0xffff ||
    interval.end < interval.start ||
    intervals.some((existing) =>
      overlaps(interval.start, interval.end, existing.start, existing.end),
    )
  ) {
    return false;
  }
  intervals.push(Object.freeze(interval));
  return true;
}

/** Return resident bytes for one data object, validating their byte range. */
export function dataBytes(data: MachineDataObject): readonly number[] | null {
  if (data.bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 0xff)) {
    return null;
  }
  return Object.freeze([...data.bytes]);
}

/** Validate certified overlays and return their distinct occupied unions. */
export function storageIntervals(
  certificate: StorageClosureCertificate,
): readonly C64LayoutInterval[] | null {
  const homes = [...certificate.homes].sort(
    (left, right) =>
      left.address - right.address || compareIds({ id: left.requestId }, { id: right.requestId }),
  );
  const conflicts = new Set(
    certificate.interference.map(({ left, right }) =>
      left < right ? `${left}\u0000${right}` : `${right}\u0000${left}`,
    ),
  );
  for (let left = 0; left < homes.length; left += 1) {
    const first = homes[left]!;
    if (
      !Number.isInteger(first.address) ||
      !Number.isInteger(first.bytes) ||
      first.bytes < 0 ||
      first.address < 0 ||
      first.address + first.bytes - 1 > 0xffff
    ) {
      return null;
    }
    if (first.bytes === 0) continue;
    for (let right = left + 1; right < homes.length; right += 1) {
      const second = homes[right]!;
      if (second.address > first.address + first.bytes - 1) break;
      if (second.bytes === 0) continue;
      const key =
        first.requestId < second.requestId
          ? `${first.requestId}\u0000${second.requestId}`
          : `${second.requestId}\u0000${first.requestId}`;
      if (conflicts.has(key)) return null;
    }
  }

  const groups: { start: number; end: number; ids: string[] }[] = [];
  for (const home of homes) {
    // A zero-byte object owns an address marker, not a resident byte interval.
    if (home.bytes === 0) continue;
    const end = home.address + home.bytes - 1;
    const last = groups.at(-1);
    if (last !== undefined && home.address <= last.end) {
      last.end = Math.max(last.end, end);
      last.ids.push(home.requestId);
    } else {
      groups.push({ start: home.address, end, ids: [home.requestId] });
    }
  }
  return Object.freeze(
    groups.map(({ start, end, ids }) =>
      Object.freeze({
        id: ids.length === 1 ? ids[0]! : `sfa.overlay:${ids.sort().join("+")}`,
        kind: "sfa" as const,
        start,
        end,
        bytes: null,
      }),
    ),
  );
}

/** Fold one immediate `lda` followed by a constant logical operation. */
function foldConstantImmediateOps(
  instructions: readonly MachineInstruction[],
): readonly MachineInstruction[] {
  const folded: MachineInstruction[] = [];
  for (const instruction of instructions) {
    const previous = folded.at(-1);
    if (
      previous !== undefined &&
      previous.opcode === "lda" &&
      previous.mode === "immediate" &&
      previous.operand?.kind === "immediate" &&
      instruction.mode === "immediate" &&
      instruction.operand?.kind === "immediate" &&
      (instruction.opcode === "ora" || instruction.opcode === "and" || instruction.opcode === "eor")
    ) {
      const left = previous.operand.value;
      const right = instruction.operand.value;
      const value =
        instruction.opcode === "ora"
          ? left | right
          : instruction.opcode === "and"
            ? left & right
            : left ^ right;
      folded[folded.length - 1] = Object.freeze({
        ...previous,
        operand: foldedAddressOperand(
          Object.freeze({ kind: "immediate" as const, value: value & 0xff }),
          [previous.operand, instruction.operand],
        ),
      });
      // Keep the logical instruction with its identity operand. Removing it
      // would shorten the block after sizing and leave executable zero fill at
      // the next fallthrough target. The size-neutral identity form preserves
      // the folded value while a dedicated sizing pass owns the real byte win.
      const identity = instruction.opcode === "and" ? 0xff : 0;
      folded.push(
        Object.freeze({
          ...instruction,
          operand: Object.freeze({ kind: "immediate" as const, value: identity }),
          foldedIdentity: true as const,
        }),
      );
      continue;
    }
    folded.push(instruction);
  }
  return Object.freeze(folded);
}

/**
 * Placement classes that hold data at an address the video chip can fetch from.
 *
 * Code, function-execution storage, the startup stub and alignment fill are
 * excluded: their bytes are not data this program addresses, so naming one in a
 * VIC field is a mistake worth reporting rather than an address worth resolving.
 */
const VIC_FIELD_INTERVALS: ReadonlySet<C64LayoutInterval["kind"]> = new Set([
  "asset",
  "immutable",
  "global",
  "bss",
]);

/** Detailed placement-transform outcome with the exact failing source and contributors. */
export type PlacementTransformResult =
  | { readonly kind: "complete"; readonly program: MachineProgram }
  | {
      readonly kind: "error";
      readonly message: string;
      readonly source: SourceSpan | null;
      readonly contributors: readonly string[];
      /** One concrete action, kept out of the message so the template holds. */
      readonly help?: string;
    };

/** Resolve one layout-owned immediate transform after every asset has a final address. */
export function resolvePlacementTransforms(
  program: MachineProgram,
  intervals: readonly C64LayoutInterval[],
  profile: TargetProfile,
): PlacementTransformResult {
  const placed = new Map(intervals.map((interval) => [interval.id, interval] as const));
  let failure: Extract<PlacementTransformResult, { kind: "error" }> | null = null;
  const fail = (
    instruction: MachineInstruction,
    message: string,
    contributors: readonly string[],
    help?: string,
  ): null => {
    failure ??= Object.freeze({
      kind: "error" as const,
      message,
      source: instruction.source,
      contributors: Object.freeze([...contributors]),
      ...(help === undefined ? {} : { help }),
    });
    return null;
  };
  const screenLabels = new Set<string>();
  for (const fn of [program.startup, ...program.functions]) {
    for (const block of fn.blocks) {
      for (const instruction of block.instructions) {
        const operand = instruction.operand;
        if (operand?.kind === "label" && operand.transform === "vic-screen-select") {
          screenLabels.add(operand.label);
        }
      }
    }
  }
  const activeScreenLabel = screenLabels.size === 1 ? [...screenLabels][0]! : null;
  const resolveEffect = (
    effect: MachineInstruction["memory"][number],
    instruction: MachineInstruction,
  ) => {
    if (effect.address.kind !== "symbolic" || effect.address.label !== activeScreenLabel) {
      return effect;
    }
    const interval = placed.get(effect.address.label);
    if (interval === undefined || interval.kind !== "asset") {
      return fail(
        instruction,
        `VIC pointer table '${effect.address.label}' has no placed screen asset`,
        [`label=${effect.address.label}`, "field=sprite-pointer-table"],
      );
    }
    return Object.freeze({
      ...effect,
      address: Object.freeze({
        kind: "absolute" as const,
        value: interval.start + (effect.address.offset ?? 0),
      }),
    });
  };
  const resolveFunction = (fn: MachineFunction): MachineFunction | null => {
    const blocks = fn.blocks.map((block) => {
      const instructions = block.instructions.map((instruction) => {
        const operand = instruction.operand;
        if (operand?.kind === "label" && operand.addressTransform === "sprite-pointer-table") {
          if (activeScreenLabel === null) {
            return fail(
              instruction,
              "Sprite pointer table requires exactly one active VIC screen selected by 'vicScreenSelect'",
              ["field=sprite-pointer-table", "c64.vic.vicScreenSelect"],
            );
          }
          const interval = placed.get(activeScreenLabel);
          if (interval === undefined || interval.kind !== "asset") {
            return fail(
              instruction,
              `Active screen '${activeScreenLabel}' has no placed VIC asset`,
              [`label=${activeScreenLabel}`, "field=sprite-pointer-table"],
            );
          }
          const address = interval.start + (operand.offset ?? 0);
          if (address < 0 || address > 0xffff) {
            return fail(
              instruction,
              `Sprite pointer table address $${address.toString(16)} is outside cpu16`,
              [`label=${activeScreenLabel}`, "field=sprite-pointer-table"],
            );
          }
          const memory = instruction.memory.map((effect) => resolveEffect(effect, instruction));
          if (memory.some((effect) => effect === null)) return null;
          return Object.freeze({
            ...instruction,
            operand: Object.freeze({ kind: "absolute" as const, value: address }),
            memory: Object.freeze(
              memory.filter((effect): effect is NonNullable<typeof effect> => effect !== null),
            ),
          });
        }
        if (operand?.kind === "label" && operand.addressTransform === "block-index") {
          const interval = placed.get(operand.label);
          if (interval === undefined) {
            return fail(instruction, `Block index '${operand.label}' has no placed storage`, [
              `label=${operand.label}`,
            ]);
          }
          const address = interval.start + (operand.offset ?? 0);
          if (address < 0 || address > 0xffff) {
            return fail(
              instruction,
              `Block index address $${address.toString(16)} is outside cpu16`,
              [`label=${operand.label}`],
            );
          }
          if ((address & 0x3f) !== 0) {
            return fail(
              instruction,
              `Block index '${operand.label}' requires 64-byte alignment; $${address.toString(16)} is not aligned`,
              [`label=${operand.label}`, `address=$${address.toString(16)}`],
            );
          }
          const value = (address >> 6) & 0xff;
          const memory = instruction.memory.map((effect) => resolveEffect(effect, instruction));
          if (memory.some((effect) => effect === null)) return null;
          return Object.freeze({
            ...instruction,
            operand: Object.freeze({ kind: "immediate" as const, value }),
            foldedBlockIndex: true as const,
            memory: Object.freeze(
              memory.filter((effect): effect is NonNullable<typeof effect> => effect !== null),
            ),
          });
        }
        if (operand?.kind !== "label" || operand.transform === undefined) {
          const memory = instruction.memory.map((effect) => resolveEffect(effect, instruction));
          if (memory.some((effect) => effect === null)) return null;
          return Object.freeze({
            ...instruction,
            memory: Object.freeze(
              memory.filter((effect): effect is NonNullable<typeof effect> => effect !== null),
            ),
          });
        }
        const interval = placed.get(operand.label);
        const address = interval === undefined ? -1 : interval.start + (operand.offset ?? 0);
        // The chip fetches bytes, and it cannot tell which stage of the compiler
        // decided where they live. An asset, an initialised module object and one
        // the program fills at run time are all data at a resolved address, so
        // all three answer this field; only storage that holds no addressable
        // data of the program's own cannot.
        if (interval === undefined || !VIC_FIELD_INTERVALS.has(interval.kind)) {
          return fail(
            instruction,
            `VIC field '${operand.transform}' requires data the video chip can address; '${operand.label}' is ${interval === undefined ? "not placed" : `placed as ${interval.kind}`}`,
            [
              `field=${operand.transform}`,
              `label=${operand.label}`,
              `interval=${interval?.kind ?? "missing"}`,
            ],
          );
        }
        // An offset inside the addressed object is reported before the final
        // address is judged, because it is the failure aligning the object
        // cannot fix: alignment moves the object's first byte, and a distance
        // into it that is not a multiple of the field's granule stays off the
        // boundary wherever that first byte lands.
        //
        // An author could still pick an address where the sum happens to align,
        // and this refuses that too. Deliberately: the demand pass records no
        // run at all for a non-multiple offset, so judging the address first
        // would admit a displaced block with nothing constraining it.
        const fieldAlignment = vicConsumerAlignment(operand.transform);
        const fieldOffset = operand.offset ?? 0;
        if (fieldOffset % fieldAlignment !== 0) {
          return fail(
            instruction,
            `VIC field '${operand.transform}' requires ${fieldAlignment}-byte alignment; the offset ${fieldOffset} inside the object it addresses is not a multiple of ${fieldAlignment}, so aligning the object cannot put it on a boundary`,
            [
              `field=${operand.transform}`,
              `label=${operand.label}`,
              `offset=${fieldOffset}`,
              `alignment=${fieldAlignment}`,
            ],
            `Address the object itself, or a position whose distance into it is a multiple of ${fieldAlignment} bytes; this one is ${fieldOffset} bytes in.`,
          );
        }
        const fieldFailure = vicFieldFailure(
          operand.transform,
          address,
          profile.machine.vicBankStart,
          profile.machine.characterRomStart,
          profile.machine.characterRomEnd,
        );
        if (fieldFailure !== null) {
          return fail(
            instruction,
            fieldFailure.message,
            [
              `field=${operand.transform}`,
              `label=${operand.label}`,
              `address=$${address.toString(16).padStart(4, "0")}`,
              `reason=${fieldFailure.reason}`,
              `vic-bank=$${profile.machine.vicBankStart.toString(16)}-$${(profile.machine.vicBankStart + 0x3fff).toString(16)}`,
              `character-rom=$${profile.machine.characterRomStart.toString(16)}-$${profile.machine.characterRomEnd.toString(16)}`,
            ],
            // The object reached a final address, so the only thing left for the
            // author to change is the constraint that chose it.
            `Move 'place(at:)' on this object to an address that satisfies the requirement above, or remove it and let the compiler choose a home that does.`,
          );
        }
        const value = vicFieldValue(
          operand.transform,
          address,
          profile.machine.vicBankStart,
          profile.machine.characterRomStart,
          profile.machine.characterRomEnd,
        );
        if (value === null) {
          return fail(instruction, `VIC field '${operand.transform}' cannot be derived`, [
            `field=${operand.transform}`,
            `label=${operand.label}`,
          ]);
        }
        const memory = instruction.memory.map((effect) => resolveEffect(effect, instruction));
        if (memory.some((effect) => effect === null)) return null;
        return Object.freeze({
          ...instruction,
          operand: Object.freeze({ kind: "immediate" as const, value }),
          foldedVicField: true as const,
          memory: Object.freeze(
            memory.filter((effect): effect is NonNullable<typeof effect> => effect !== null),
          ),
        });
      });
      if (instructions.some((instruction) => instruction === null)) return null;
      return Object.freeze({
        ...block,
        instructions: foldConstantImmediateOps(
          instructions.filter(
            (instruction): instruction is MachineInstruction => instruction !== null,
          ),
        ),
      });
    });
    if (blocks.some((block) => block === null)) return null;
    const resolved = Object.freeze({
      ...fn,
      blocks: Object.freeze(blocks.filter((block) => block !== null)),
    });
    return transformCachedStoreRegions(fn, resolved, resolveFunction);
  };
  const startup = resolveFunction(program.startup);
  const functions = program.functions.map(resolveFunction);
  if (startup === null || functions.some((fn) => fn === null)) {
    return (
      failure ?? {
        kind: "error",
        message: "Placement transform could not be resolved",
        source: null,
        contributors: [],
      }
    );
  }
  return Object.freeze({
    kind: "complete" as const,
    program: Object.freeze({
      ...program,
      startup,
      functions: Object.freeze(functions.filter((fn) => fn !== null)),
    }),
  });
}

/**
 * Remove post-layout identity operands from ordinary functions and repair their
 * branch forms at the existing origins.
 *
 * The startup path keeps its identity form because its contiguous entry and
 * fallthrough relation is not moved by this residual slice. A function whose
 * repaired form would grow keeps the original identity form so a valid program
 * is never rejected for a two-byte code-payload win. A function that falls into
 * the body after it shrinks only when a jump to that body fits in what it frees;
 * unless it is the program's entry falling back into the start-up code, no
 * route to the jump may get slower either. The body after it never moves.
 * @param program The placed program.
 * @param cpu The selected CPU, which prices a jump put back at a body's end.
 * @returns The program with every function that could shrink shrunk.
 * @example
 * const compacted = compactFoldedFunctions(placed, profile.cpu);
 */
export function compactFoldedFunctions(
  program: MachineProgram,
  cpu: TargetProfile["cpu"],
): MachineProgram {
  const foldArithmetic = (blocks: readonly MachineBlock[]): readonly MachineBlock[] => {
    const byLabel = new Map(blocks.map((block) => [block.label, block] as const));
    const memo = new Map<string, boolean>();
    const visiting = new Set<string>();
    const flagsSafe = (label: string, index: number, deadC = false, deadV = false): boolean => {
      const key = `${label}\0${index}\0${deadC ? 1 : 0}\0${deadV ? 1 : 0}`;
      const cached = memo.get(key);
      if (cached !== undefined) return cached;
      if (visiting.has(key)) return false;
      visiting.add(key);
      const block = byLabel.get(label);
      if (block === undefined) return true;
      let c = deadC;
      let v = deadV;
      let safe = true;
      for (let cursor = index; cursor < block.instructions.length; cursor += 1) {
        const instruction = block.instructions[cursor]!;
        if (c && v) break;
        if (instruction.opcode === "jsr") {
          c = true;
          v = true;
          break;
        }
        if (!c && instruction.uses.flags.includes("c")) {
          safe = false;
          break;
        }
        if (!v && instruction.uses.flags.includes("v")) {
          safe = false;
          break;
        }
        if (instruction.defines.flags.includes("c")) c = true;
        if (instruction.defines.flags.includes("v")) v = true;
      }
      if (safe && !(c && v)) {
        const terminal = block.terminator;
        if (terminal.kind === "branch" || terminal.kind === "long-branch") {
          const target = terminal.kind === "branch" ? terminal.target : terminal.jump.target;
          safe =
            (c || !terminal.uses.flags.includes("c")) &&
            (v || !terminal.uses.flags.includes("v")) &&
            flagsSafe(target, 0, c, v) &&
            flagsSafe(terminal.fallthrough, 0, c, v);
        } else if (terminal.kind === "jump" || terminal.kind === "fallthrough") {
          safe = flagsSafe(terminal.target, 0, c, v);
        }
      }
      visiting.delete(key);
      memo.set(key, safe);
      return safe;
    };
    return blocks.map((block) => {
      const instructions: MachineInstruction[] = [];
      const source = block.instructions;
      for (let index = 0; index < source.length; index += 1) {
        const first = source[index]!;
        if (
          first.opcode === "lda" &&
          first.mode === "immediate" &&
          first.operand?.kind === "immediate" &&
          first.foldedVicField === true
        ) {
          const second = source[index + 1];
          const third = source[index + 2];
          const left = first.operand.value;
          let folded: number | undefined;
          let consumed = 0;
          if (
            second?.opcode === "clc" &&
            third?.opcode === "adc" &&
            third.mode === "immediate" &&
            third.operand?.kind === "immediate"
          ) {
            folded = (left + third.operand.value) & 0xff;
            consumed = 2;
          } else if (
            second?.opcode === "sec" &&
            third?.opcode === "sbc" &&
            third.mode === "immediate" &&
            third.operand?.kind === "immediate"
          ) {
            folded = (left - third.operand.value) & 0xff;
            consumed = 2;
          } else if (second?.opcode === "asl" && second.mode === "accumulator") {
            folded = (left << 1) & 0xff;
            consumed = 1;
          } else if (second?.opcode === "lsr" && second.mode === "accumulator") {
            folded = (left >> 1) & 0xff;
            consumed = 1;
          }
          if (folded !== undefined && flagsSafe(block.label, index + consumed + 1)) {
            instructions.push(
              Object.freeze({
                ...first,
                operand: Object.freeze({ kind: "immediate" as const, value: folded }),
              }),
            );
            index += consumed;
            continue;
          }
        }
        instructions.push(first);
      }
      return Object.freeze({ ...block, instructions: Object.freeze(instructions) });
    });
  };
  // Every label something can reach a block by from outside its own body:
  // instruction operands and addresses anywhere, and the edges of other bodies.
  const named = new Set<string>();
  for (const fn of [program.startup, ...program.functions]) {
    const own = new Set(fn.blocks.map(({ label }) => label));
    for (const block of fn.blocks) {
      for (const { operand, memory } of block.instructions) {
        if (operand?.kind === "label") named.add(operand.label);
        for (const { address } of memory) if (address.kind === "symbolic") named.add(address.label);
      }
      for (const label of machineSuccessors(block)) if (!own.has(label)) named.add(label);
    }
  }
  // The body the start-up code passes control to, and whose last block falls
  // back into the start-up code: the program's own exit, taken once. A body the
  // entry continues into has taken that exit over and is not the entry.
  const entered = new Set(program.startup.blocks.flatMap(machineSuccessors));
  const startupLabels = new Set(program.startup.blocks.map(({ label }) => label));
  const exitsFromEntry = (fn: MachineFunction): boolean => {
    const end = fn.blocks.at(-1)?.terminator;
    return (
      (entered.has(fn.id) || entered.has(fn.blocks[0]?.label ?? fn.id)) &&
      end?.kind === "fallthrough" &&
      startupLabels.has(end.target)
    );
  };
  const jump = machineCost(cpu, "jmp", "absolute");
  const compact = (fn: MachineFunction): MachineFunction => {
    if (
      fn.origin === undefined ||
      fn.nmiPublicationEntry === true ||
      !fn.blocks.some((block) =>
        block.instructions.some(
          (instruction) =>
            instruction.foldedIdentity === true || instruction.foldedVicField === true,
        ),
      )
    ) {
      return fn;
    }
    const stripped = fn.blocks.map((block) =>
      Object.freeze({
        ...block,
        instructions: Object.freeze(
          block.instructions.filter((instruction) => instruction.foldedIdentity !== true),
        ),
      }),
    );
    const blocks = foldArithmetic(stripped);
    // A body that falls into the next one must keep that one where it is. It
    // can still shrink if it jumps there again, but the jump has to fit in the
    // bytes it frees. A body other than the entry must also save on even its
    // cheapest route at least what the jump costs, or the fall-through, which
    // already saved a whole jump, stays. The entry's exit into the start-up
    // code runs at most once per program, while a fold inside a loop saves on
    // every turn, so a fitting jump is always the better trade there.
    const falls = fallsIntoAnotherBody(fn);
    if (falls && !exitsFromEntry(fn) && (leastSavingToEnd(fn, blocks, named) ?? 0) < jump.maxCycles)
      return fn;
    const shrunk = Object.freeze({ ...fn, blocks });
    const repaired = repairMachineBranches(falls ? jumpIntoNext(shrunk, jump) : shrunk, fn.origin);
    if (repaired.kind === "error") return fn;
    const original = functionBytes(fn);
    if (original === null || repaired.byteLength > original) return fn;
    return transformCachedStoreRegions(fn, repaired.function, compact);
  };
  return Object.freeze({
    ...program,
    functions: Object.freeze(program.functions.map(compact)),
  });
}

/**
 * Partition one bounded address window into free ranges around occupied intervals.
 *
 * Ranges outside the window are ignored and ranges crossing a boundary are
 * clipped to it. Overlapping or unsorted input still yields a deterministic
 * partition because clipped ranges are sorted before merging.
 */
export function freeIntervalsInWindow(
  start: number,
  end: number,
  occupied: readonly { readonly start: number; readonly end: number }[],
): readonly { readonly start: number; readonly end: number; readonly size: number }[] {
  const inside = occupied
    .filter((range) => range.start < end && range.end >= start)
    .map((range) => ({
      start: Math.max(start, range.start),
      end: Math.min(end, range.end) + 1,
    }))
    .sort((left, right) => left.start - right.start);
  const free: { start: number; end: number; size: number }[] = [];
  let cursor = start;
  for (const range of inside) {
    if (cursor < range.start) {
      free.push({ start: cursor, end: range.start, size: range.start - cursor });
    }
    cursor = Math.max(cursor, range.end);
  }
  if (cursor < end) free.push({ start: cursor, end, size: end - cursor });
  return Object.freeze(free.map((range) => Object.freeze(range)));
}
