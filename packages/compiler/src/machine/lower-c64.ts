import type { SourceSpan } from "../project/types.js";
import type { PlatformOperation } from "../semantic/operations.js";
import type { StorageRequest } from "../storage/storage-types.js";
import type { TargetProfile } from "../target/profile.js";
import { lowerC64InterruptOperation } from "./lower-c64-interrupt.js";
import { lowerC64CiaOperation } from "./lower-c64-cia.js";
import {
  machineInstruction,
  modeForValue,
  operandForValue,
  type LoweredValue,
} from "./lower-control.js";
import type {
  MachineDataObject,
  MachineInstruction,
  MachineMemoryEffect,
} from "./machine-types.js";
import type { C64ActiveScreenFact } from "./active-screen.js";
import { loweringFailure } from "./lower-state.js";
import {
  vicFieldAddressRefusal,
  vicFieldFailure,
  vicFieldValue,
  type VicFieldAddressRefusal,
  type VicFieldTransform,
} from "./vic-fields.js";
import { vicFieldTransformOf } from "../target/vic-fetch.js";
export {
  c64InterruptEntryLabel,
  createC64InterruptEntry,
  RAW_HANDLER_ENTRY,
} from "./lower-c64-interrupt.js";

/** Direct storage callback for a dynamic shared-register update. */
export interface C64LoweringSupport {
  /** Optimize fixed slots with live coordinates without changing direct-mode output. */
  readonly specializeSpritePosition?: true;
  /** Unique active VIC screen relation, when the program proves one. */
  readonly activeScreen?: C64ActiveScreenFact;
  /**
   * Why one VIC field's address could not be kept symbolic, keyed by the
   * argument that carried it. The cause is only known where the fold declined,
   * and a refusal that cannot name its cause names nothing the author can act on.
   */
  readonly vicFieldRefusals?: ReadonlyMap<string, VicFieldAddressRefusal>;
  /** Blocks one run-time-selected element spans, so advice can be scaled by it. */
  readonly vicFieldElementBlocks?: ReadonlyMap<string, number>;
  /** Request one finite function-owned temporary. */
  readonly requestScratch: (
    suffix: string,
    bytes: number,
    source: SourceSpan,
    reason: string,
  ) => StorageRequest;
  /** Bind a recognized vector operation to its compile-time predecessor word. */
  readonly interruptBinding?: (operation: PlatformOperation) => {
    readonly linkRequestId: string;
    readonly entryLabel: string | null;
    /** Ordered selected-profile proof permits an NMINV high-byte-only transaction. */
    readonly matchingLowNmi?: boolean;
    /** Compile-time proof for a final IRQ release; no runtime flag or storage is emitted. */
    readonly stockCia1Handback?: boolean;
    /** Exact source/emitted-context proof for final CIA2 shutdown; never a runtime token. */
    readonly stockCia2Handback?: boolean;
  };
}

/** Successful direct platform lowering and its directly consumed immutable tables. */
export interface C64Lowering {
  /** Exact inline machine operations. */
  readonly instructions: readonly MachineInstruction[];
  /** Retained semantic result. */
  readonly result: LoweredValue | null;
  /** Compiler-owned constant tables required by the selected sequence. */
  readonly data: readonly MachineDataObject[];
}

const BIT_MASKS = Object.freeze([0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80]);
const MASK_TABLE: MachineDataObject = Object.freeze({
  id: "compiler.c64.sprite-bit-mask",
  kind: "immutable",
  alignment: 1,
  bytes: BIT_MASKS,
});
const CLEAR_TABLE: MachineDataObject = Object.freeze({
  id: "compiler.c64.sprite-bit-clear",
  kind: "immutable",
  alignment: 1,
  bytes: Object.freeze(BIT_MASKS.map((mask) => mask ^ 0xff)),
});
const SELECTION_TABLE: MachineDataObject = Object.freeze({
  id: "compiler.c64.sprite-bit-selection",
  kind: "immutable",
  alignment: 1,
  bytes: Object.freeze([...new Array<number>(8).fill(0), ...BIT_MASKS]),
});

/** Return one already evaluated argument. */
function argument(
  operation: PlatformOperation,
  values: ReadonlyMap<string, LoweredValue>,
  index: number,
): LoweredValue {
  const value = values.get(operation.arguments[index]!);
  if (value === undefined || value.kind === "condition") {
    throw new Error(`Platform operation '${operation.capability}' is missing argument ${index}`);
  }
  return value;
}

/** Return the mathematical value of one constant argument. */
function constant(value: LoweredValue): number | null {
  return value.kind === "constant" ? value.value : null;
}

/** Construct one exact fixed-address volatile access. */
function fixedEffect(kind: "read" | "write", address: number, order = 0): MachineMemoryEffect {
  return Object.freeze({
    kind,
    address: Object.freeze({ kind: "absolute", value: address }),
    width: 1,
    volatile: true,
    order,
  });
}

/** Construct one indexed device or compiler-table access. */
function indexedEffect(
  kind: "read" | "write",
  label: string,
  volatile: boolean,
): MachineMemoryEffect {
  return Object.freeze({
    kind,
    address: Object.freeze({ kind: "symbolic", label }),
    width: 1,
    volatile,
    order: 0,
  });
}

/** Make one retained byte current in A. */
function loadA(
  instructions: MachineInstruction[],
  profile: TargetProfile,
  value: LoweredValue,
  offset: number,
  source: SourceSpan,
): void {
  if (value.kind === "register") {
    if (offset !== 0) throw new Error("Register value does not retain another byte");
    return;
  }
  instructions.push(
    machineInstruction(
      profile.cpu,
      "lda",
      modeForValue(value, offset),
      operandForValue(value, offset),
      [],
      source,
    ),
  );
}

/** Normalize a runtime sprite index to the eight physical VIC sprite slots. */
function loadSpriteIndexX(
  instructions: MachineInstruction[],
  profile: TargetProfile,
  value: LoweredValue,
  source: SourceSpan,
): void {
  loadA(instructions, profile, value, 0, source);
  instructions.push(
    machineInstruction(
      profile.cpu,
      "and",
      "immediate",
      Object.freeze({ kind: "immediate", value: 0x07 }),
      [],
      source,
    ),
    machineInstruction(profile.cpu, "tax", "implied", null, [], source),
  );
}

/** Load one immediate byte into A. */
function immediate(profile: TargetProfile, value: number, source: SourceSpan): MachineInstruction {
  return machineInstruction(
    profile.cpu,
    "lda",
    "immediate",
    Object.freeze({ kind: "immediate", value: value & 0xff }),
    [],
    source,
  );
}

/** Store A to one fixed register address. */
function store(profile: TargetProfile, address: number, source: SourceSpan): MachineInstruction {
  return machineInstruction(
    profile.cpu,
    "sta",
    "absolute",
    Object.freeze({ kind: "absolute", value: address }),
    [fixedEffect("write", address)],
    source,
  );
}

/** Store A through one X-indexed register array. */
function storeIndexed(
  profile: TargetProfile,
  address: number,
  label: string,
  source: SourceSpan,
): MachineInstruction {
  return machineInstruction(
    profile.cpu,
    "sta",
    "absolute-x",
    Object.freeze({ kind: "absolute", value: address }),
    [indexedEffect("write", label, true)],
    source,
  );
}

/** Read a compiler-owned table through X. */
function tableRead(
  profile: TargetProfile,
  table: MachineDataObject,
  opcode: "lda" | "and" | "ora",
  source: SourceSpan,
): MachineInstruction {
  return machineInstruction(
    profile.cpu,
    opcode,
    "absolute-x",
    Object.freeze({ kind: "label", label: table.id }),
    [indexedEffect("read", table.id, false)],
    source,
  );
}

/** Replace one sprite bit while retaining the other seven register bits. */
function lowerSpriteSharedBit(
  operation: PlatformOperation,
  values: ReadonlyMap<string, LoweredValue>,
  profile: TargetProfile,
  support: C64LoweringSupport,
  targetAddress: number,
  selectedValue: LoweredValue,
  selectedOffset: number,
  suffix: string,
  fixedSlot: number | null = null,
): C64Lowering {
  const source = operation.span;
  const index = argument(operation, values, 0);
  if (fixedSlot !== null) {
    const mask = 1 << fixedSlot;
    const value = constant(selectedValue);
    const instructions: MachineInstruction[] = [];
    const readRegister = machineInstruction(
      profile.cpu,
      "lda",
      "absolute",
      Object.freeze({ kind: "absolute", value: targetAddress }),
      [fixedEffect("read", targetAddress)],
      source,
    );
    if (value !== null || fixedSlot === 0) {
      // These short forms omit all shifts. Keep the original clear carry
      // observable if a following status save is read by the source.
      instructions.push(machineInstruction(profile.cpu, "clc", "implied", null, [], source));
    }
    if (value !== null) {
      const set = ((value >> (selectedOffset * 8)) & 1) !== 0;
      instructions.push(
        readRegister,
        machineInstruction(
          profile.cpu,
          set ? "ora" : "and",
          "immediate",
          Object.freeze({ kind: "immediate", value: set ? mask : 0xff ^ mask }),
          [],
          source,
        ),
      );
    } else {
      // Only the coordinate varies. Keep its one selected bit while reading
      // the shared register, without an index or a mask table.
      const scratch = support.requestScratch(suffix, 1, source, "Selected sprite bit");
      const bit = Object.freeze({ kind: "storage" as const, requestId: scratch.id, offset: 0 });
      loadA(instructions, profile, selectedValue, selectedOffset, source);
      instructions.push(
        machineInstruction(
          profile.cpu,
          "and",
          "immediate",
          Object.freeze({ kind: "immediate", value: 1 }),
          [],
          source,
        ),
      );
      const shiftFromTop = fixedSlot > 4;
      if (shiftFromTop) {
        // The AND left only bit zero. Move it through carry to bit seven
        // before shifting down, rather than doing up to seven ASLs.
        instructions.push(
          machineInstruction(profile.cpu, "lsr", "accumulator", null, [], source),
          machineInstruction(profile.cpu, "ror", "accumulator", null, [], source),
        );
      }
      const shifts = shiftFromTop ? 7 - fixedSlot : fixedSlot;
      for (let shift = 0; shift < shifts; shift++) {
        instructions.push(
          machineInstruction(
            profile.cpu,
            shiftFromTop ? "lsr" : "asl",
            "accumulator",
            null,
            [],
            source,
          ),
        );
      }
      instructions.push(
        machineInstruction(profile.cpu, "sta", "storage", bit, [], source),
        readRegister,
        machineInstruction(
          profile.cpu,
          "and",
          "immediate",
          Object.freeze({ kind: "immediate", value: 0xff ^ mask }),
          [],
          source,
        ),
        machineInstruction(profile.cpu, "ora", "storage", bit, [], source),
      );
    }
    instructions.push(store(profile, targetAddress, source));
    return Object.freeze({
      instructions: Object.freeze(instructions),
      result: null,
      data: Object.freeze([]),
    });
  }
  const scratch = support.requestScratch(suffix, 2, source, "Selected sprite bit and table index");
  const instructions: MachineInstruction[] = [];
  loadA(instructions, profile, selectedValue, selectedOffset, source);
  instructions.push(
    machineInstruction(
      profile.cpu,
      "and",
      "immediate",
      Object.freeze({ kind: "immediate", value: 1 }),
      [],
      source,
    ),
    machineInstruction(profile.cpu, "asl", "accumulator", null, [], source),
    machineInstruction(profile.cpu, "asl", "accumulator", null, [], source),
    machineInstruction(profile.cpu, "asl", "accumulator", null, [], source),
    machineInstruction(
      profile.cpu,
      "sta",
      "storage",
      Object.freeze({ kind: "storage", requestId: scratch.id, offset: 0 }),
      [],
      source,
    ),
  );
  loadA(instructions, profile, index, 0, source);
  instructions.push(
    machineInstruction(
      profile.cpu,
      "and",
      "immediate",
      Object.freeze({ kind: "immediate", value: 0x07 }),
      [],
      source,
    ),
    machineInstruction(
      profile.cpu,
      "ora",
      "storage",
      Object.freeze({ kind: "storage", requestId: scratch.id, offset: 0 }),
      [],
      source,
    ),
    machineInstruction(profile.cpu, "tax", "implied", null, [], source),
    tableRead(profile, SELECTION_TABLE, "lda", source),
    machineInstruction(
      profile.cpu,
      "sta",
      "storage",
      Object.freeze({ kind: "storage", requestId: scratch.id, offset: 1 }),
      [],
      source,
    ),
  );
  loadSpriteIndexX(instructions, profile, index, source);
  instructions.push(
    machineInstruction(
      profile.cpu,
      "lda",
      "absolute",
      Object.freeze({ kind: "absolute", value: targetAddress }),
      [fixedEffect("read", targetAddress)],
      source,
    ),
    tableRead(profile, CLEAR_TABLE, "and", source),
    machineInstruction(
      profile.cpu,
      "ora",
      "storage",
      Object.freeze({ kind: "storage", requestId: scratch.id, offset: 1 }),
      [],
      source,
    ),
    machineInstruction(
      profile.cpu,
      "sta",
      "absolute",
      Object.freeze({ kind: "absolute", value: targetAddress }),
      [fixedEffect("write", targetAddress)],
      source,
    ),
  );
  return Object.freeze({
    instructions: Object.freeze(instructions),
    result: null,
    data: Object.freeze([CLEAR_TABLE, SELECTION_TABLE]),
  });
}

/**
 * Lower one admitted C64 operation directly, with no call, dispatcher, or runtime service.
 * @param operation Target-neutral semantic operation.
 * @param values Values already evaluated in source order.
 * @param profile Exact selected C64 profile.
 * @param support Direct finite storage callback for shared-register staging.
 * @returns Inline instructions, retained result and directly consumed constant data.
 */
export function lowerC64Operation(
  operation: PlatformOperation,
  values: ReadonlyMap<string, LoweredValue>,
  profile: TargetProfile,
  support: C64LoweringSupport,
): C64Lowering {
  const cpu = profile.cpu;
  const machine = profile.machine;
  const source = operation.span;

  const interrupt = lowerC64InterruptOperation(operation, profile, support);
  if (interrupt !== null) return interrupt;

  const cia = lowerC64CiaOperation(operation, values, profile, support);
  if (cia !== null) return cia;

  if (
    operation.capability === "c64.vic.readAndClearSpriteSpriteCollisions" ||
    operation.capability === "c64.vic.readAndClearSpriteBackgroundCollisions"
  ) {
    const address =
      operation.capability === "c64.vic.readAndClearSpriteSpriteCollisions"
        ? machine.spriteSpriteCollisions
        : machine.spriteBackgroundCollisions;
    // Reading consumes only this latch; preserve all participant bits and never acknowledge IRQs.
    return Object.freeze({
      instructions: Object.freeze([
        machineInstruction(
          cpu,
          "lda",
          "absolute",
          Object.freeze({ kind: "absolute", value: address }),
          [fixedEffect("read", address)],
          source,
        ),
      ]),
      result: Object.freeze({ kind: "register", registers: "a", bytes: 1, signed: false }),
      data: Object.freeze([]),
    });
  }

  if (operation.capability === "c64.video.waitNextFrame") {
    const instructions = [0, 1].flatMap((order) => [
      machineInstruction(
        cpu,
        "lda",
        "absolute",
        Object.freeze({ kind: "absolute", value: machine.vicRaster }),
        [fixedEffect("read", machine.vicRaster, order)],
        source,
      ),
      machineInstruction(
        cpu,
        "cmp",
        "immediate",
        Object.freeze({ kind: "immediate", value: machine.frameWaitRasterLine }),
        [],
        source,
      ),
    ]);
    return Object.freeze({
      instructions: Object.freeze(instructions),
      result: null,
      data: Object.freeze([]),
    });
  }

  if (
    operation.capability === "c64.input.readJoystick1" ||
    operation.capability === "c64.input.readJoystick2"
  ) {
    const address =
      operation.capability === "c64.input.readJoystick1" ? machine.joystick1 : machine.joystick2;
    return Object.freeze({
      instructions: Object.freeze([
        machineInstruction(
          cpu,
          "lda",
          "absolute",
          Object.freeze({ kind: "absolute", value: address }),
          [fixedEffect("read", address)],
          source,
        ),
      ]),
      result: Object.freeze({ kind: "register", registers: "a", bytes: 1, signed: false }),
      data: Object.freeze([]),
    });
  }

  const joystickMasks: Readonly<Record<string, number>> = Object.freeze({
    "c64.input.joystickUp": 0x01,
    "c64.input.joystickDown": 0x02,
    "c64.input.joystickLeft": 0x04,
    "c64.input.joystickRight": 0x08,
    "c64.input.joystickFire": 0x10,
  });
  const joystickMask = joystickMasks[operation.capability];
  if (joystickMask !== undefined) {
    const instructions: MachineInstruction[] = [];
    loadA(instructions, profile, argument(operation, values, 0), 0, source);
    instructions.push(
      machineInstruction(
        cpu,
        "and",
        "immediate",
        Object.freeze({ kind: "immediate", value: joystickMask }),
        [],
        source,
      ),
    );
    return Object.freeze({
      instructions: Object.freeze(instructions),
      result: Object.freeze({ kind: "condition", whenTrue: "beq", usesFlag: "z" }),
      data: Object.freeze([]),
    });
  }

  const vicTransform: VicFieldTransform | null = vicFieldTransformOf(operation.capability);
  if (vicTransform !== null) {
    const addressValue = argument(operation, values, 0);
    const address = constant(addressValue);
    if (
      address === null &&
      (addressValue.kind === "label" || addressValue.kind === "symbol-address")
    ) {
      return Object.freeze({
        instructions: Object.freeze([]),
        result: Object.freeze({
          kind: "label",
          label: addressValue.label,
          bytes: 1,
          signed: false,
          transform: vicTransform,
          ...(addressValue.kind === "label" && addressValue.offset !== undefined
            ? { offset: addressValue.offset }
            : {}),
        }),
        data: Object.freeze([]),
      });
    }
    if (address === null) {
      // The field is one immediate byte written into the chip's registers, so
      // its address has to be settled by the time the artifact is written.
      // Saying the field "requires a constant or symbolic address" named nothing
      // the author could change, because `&buffer` already is one. Four distinct
      // things land here and each has its own answer, so the cause recorded
      // where the address stopped being resolvable is what selects the sentence.
      const refused = vicFieldAddressRefusal(
        vicTransform,
        support.vicFieldRefusals?.get(operation.arguments[0] ?? ""),
        support.vicFieldElementBlocks?.get(operation.arguments[0] ?? ""),
      );
      throw loweringFailure(refused.requirement, source, {
        code: "E10273",
        contributors: [`field=${vicTransform}`, `value=${addressValue.kind}`],
        help: refused.help,
      });
    }
    const failure = vicFieldFailure(
      vicTransform,
      address,
      machine.vicBankStart,
      machine.characterRomStart,
      machine.characterRomEnd,
    );
    if (failure !== null) {
      throw loweringFailure(failure.message, source, {
        code: "E10273",
        contributors: [
          `field=${vicTransform}`,
          `address=$${address.toString(16).padStart(4, "0")}`,
          `reason=${failure.reason}`,
        ],
      });
    }
    const value = vicFieldValue(
      vicTransform,
      address,
      machine.vicBankStart,
      machine.characterRomStart,
      machine.characterRomEnd,
    );
    if (value === null) {
      throw loweringFailure(
        `VIC field '${vicTransform}' requires an aligned, VIC-visible address in the selected VIC bank`,
        source,
        { code: "E10273", contributors: [`field=${vicTransform}`] },
      );
    }
    return Object.freeze({
      instructions: Object.freeze([]),
      result: Object.freeze({ kind: "constant", value, bytes: 1, signed: false }),
      data: Object.freeze([]),
    });
  }

  if (operation.capability === "c64.vic.setBorderColor") {
    const instructions: MachineInstruction[] = [];
    loadA(instructions, profile, argument(operation, values, 0), 0, source);
    instructions.push(store(profile, machine.borderColor, source));
    return Object.freeze({
      instructions: Object.freeze(instructions),
      result: null,
      data: Object.freeze([]),
    });
  }

  const indexValue = argument(operation, values, 0);
  const index = constant(indexValue);
  if (index !== null && (!Number.isInteger(index) || index < 0 || index > 7)) {
    throw new Error("C64 sprite index must be in 0..7");
  }

  if (operation.capability === "c64.vic.setSpriteEnabled") {
    const enabledValue = argument(operation, values, 1);
    const enabled = constant(enabledValue);
    if (index !== null && enabled !== null) {
      const mask = 1 << index;
      return Object.freeze({
        instructions: Object.freeze([
          machineInstruction(
            cpu,
            "lda",
            "absolute",
            Object.freeze({ kind: "absolute", value: machine.spriteEnable }),
            [fixedEffect("read", machine.spriteEnable)],
            source,
          ),
          machineInstruction(
            cpu,
            enabled !== 0 ? "ora" : "and",
            "immediate",
            Object.freeze({ kind: "immediate", value: enabled !== 0 ? mask : 0xff ^ mask }),
            [],
            source,
          ),
          machineInstruction(
            cpu,
            "sta",
            "absolute",
            Object.freeze({ kind: "absolute", value: machine.spriteEnable }),
            [fixedEffect("write", machine.spriteEnable)],
            source,
          ),
        ]),
        result: null,
        data: Object.freeze([]),
      });
    }
    if (enabled === null) {
      return lowerSpriteSharedBit(
        operation,
        values,
        profile,
        support,
        machine.spriteEnable,
        enabledValue,
        0,
        "sprite-enable-bit",
      );
    }
    const instructions: MachineInstruction[] = [];
    loadSpriteIndexX(instructions, profile, indexValue, source);
    const table = enabled !== 0 ? MASK_TABLE : CLEAR_TABLE;
    instructions.push(
      machineInstruction(
        cpu,
        "lda",
        "absolute",
        Object.freeze({ kind: "absolute", value: machine.spriteEnable }),
        [fixedEffect("read", machine.spriteEnable)],
        source,
      ),
      tableRead(profile, table, enabled !== 0 ? "ora" : "and", source),
      machineInstruction(
        cpu,
        "sta",
        "absolute",
        Object.freeze({ kind: "absolute", value: machine.spriteEnable }),
        [fixedEffect("write", machine.spriteEnable)],
        source,
      ),
    );
    return Object.freeze({
      instructions: Object.freeze(instructions),
      result: null,
      data: Object.freeze([table]),
    });
  }

  if (operation.capability === "c64.vic.setSpritePosition") {
    const xValue = argument(operation, values, 1);
    const yValue = argument(operation, values, 2);
    const x = constant(xValue);
    const y = constant(yValue);
    if (index !== null && x !== null && y !== null) {
      const xAddress = machine.spritePositionBase + index * 2;
      const yAddress = xAddress + 1;
      const mask = 1 << index;
      return Object.freeze({
        instructions: Object.freeze([
          immediate(profile, x, source),
          store(profile, xAddress, source),
          immediate(profile, y, source),
          store(profile, yAddress, source),
          machineInstruction(
            cpu,
            "lda",
            "absolute",
            Object.freeze({ kind: "absolute", value: machine.spriteXHigh }),
            [fixedEffect("read", machine.spriteXHigh)],
            source,
          ),
          machineInstruction(
            cpu,
            x >= 0x100 ? "ora" : "and",
            "immediate",
            Object.freeze({ kind: "immediate", value: x >= 0x100 ? mask : 0xff ^ mask }),
            [],
            source,
          ),
          machineInstruction(
            cpu,
            "sta",
            "absolute",
            Object.freeze({ kind: "absolute", value: machine.spriteXHigh }),
            [fixedEffect("write", machine.spriteXHigh)],
            source,
          ),
        ]),
        result: null,
        data: Object.freeze([]),
      });
    }

    const instructions: MachineInstruction[] = [];
    const positionSlot = support.specializeSpritePosition === true ? index : null;
    if (positionSlot === null) {
      loadSpriteIndexX(instructions, profile, indexValue, source);
      instructions.push(
        machineInstruction(cpu, "txa", "implied", null, [], source),
        machineInstruction(cpu, "asl", "accumulator", null, [], source),
        machineInstruction(cpu, "tax", "implied", null, [], source),
      );
    }
    const xAddress = machine.spritePositionBase + 2 * (positionSlot ?? 0);
    loadA(instructions, profile, xValue, 0, source);
    instructions.push(
      positionSlot === null
        ? storeIndexed(profile, xAddress, "vic.sprite-x[index]", source)
        : store(profile, xAddress, source),
    );
    loadA(instructions, profile, yValue, 0, source);
    instructions.push(
      positionSlot === null
        ? storeIndexed(profile, xAddress + 1, "vic.sprite-y[index]", source)
        : store(profile, xAddress + 1, source),
    );
    if (xValue.kind === "condition" || (xValue.bytes < 2 && x === null)) {
      throw new Error("Dynamic sprite X position does not retain its high byte");
    }
    const highBit =
      x === null
        ? lowerSpriteSharedBit(
            operation,
            values,
            profile,
            support,
            machine.spriteXHigh,
            xValue,
            1,
            "sprite-x-high-bit",
            positionSlot,
          )
        : lowerSpriteSharedBit(
            operation,
            values,
            profile,
            support,
            machine.spriteXHigh,
            Object.freeze({
              kind: "constant",
              value: (x >> 8) & 1,
              bytes: 1,
              signed: false,
            }),
            0,
            "sprite-x-high-bit",
            positionSlot,
          );
    instructions.push(...highBit.instructions);
    return Object.freeze({
      instructions: Object.freeze(instructions),
      result: null,
      data: highBit.data,
    });
  }

  if (
    operation.capability === "c64.vic.setSpritePointer" ||
    operation.capability === "c64.vic.setSpriteColor"
  ) {
    const value = argument(operation, values, 1);
    const pointer = operation.capability === "c64.vic.setSpritePointer";
    if (pointer) {
      const active = support.activeScreen ?? Object.freeze({ kind: "default" as const });
      if (active.kind === "unproved") {
        throw loweringFailure(
          "Cannot prove one active VIC screen for 'setSpritePointer' — select one screen with 'vicScreenSelect' or set the pointer table explicitly",
          source,
          {
            code: "E10273",
            contributors: ["c64.vic.setSpritePointer", "c64.vic.vicScreenSelect"],
          },
        );
      }
      if (active.kind === "label") {
        // The label is the screen asset. The pointer table is its final
        // eighth-KiB tail; a later layout pass resolves the symbolic address.
        const offset = 0x3f8 + (index ?? 0);
        const instructions: MachineInstruction[] = [];
        if (index === null) loadSpriteIndexX(instructions, profile, indexValue, source);
        loadA(instructions, profile, value, 0, source);
        instructions.push(
          machineInstruction(
            cpu,
            "sta",
            index === null ? "absolute-x" : "absolute",
            Object.freeze({
              kind: "label",
              label: active.label,
              offset,
              addressTransform: "sprite-pointer-table",
            }),
            [
              Object.freeze({
                kind: "write",
                address: Object.freeze({
                  kind: "symbolic",
                  label: active.label,
                  offset,
                }),
                width: 1,
                volatile: true,
                order: 0,
              }),
            ],
            source,
          ),
        );
        return Object.freeze({
          instructions: Object.freeze(instructions),
          result: null,
          data: Object.freeze([]),
        });
      }
      const base = active.kind === "constant" ? active.address + 0x3f8 : machine.spritePointerBase;
      const instructions: MachineInstruction[] = [];
      if (index === null) loadSpriteIndexX(instructions, profile, indexValue, source);
      loadA(instructions, profile, value, 0, source);
      instructions.push(
        index === null
          ? storeIndexed(profile, base, "vic.sprite-pointer[index]", source)
          : store(profile, base + index, source),
      );
      return Object.freeze({
        instructions: Object.freeze(instructions),
        result: null,
        data: Object.freeze([]),
      });
    }
    const base = machine.spriteColorBase;
    const instructions: MachineInstruction[] = [];
    if (index === null) loadSpriteIndexX(instructions, profile, indexValue, source);
    loadA(instructions, profile, value, 0, source);
    instructions.push(
      index === null
        ? storeIndexed(profile, base, "vic.sprite-color[index]", source)
        : store(profile, base + index, source),
    );
    return Object.freeze({
      instructions: Object.freeze(instructions),
      result: null,
      data: Object.freeze([]),
    });
  }

  throw new Error(`Unknown C64 platform capability '${operation.capability}'`);
}
