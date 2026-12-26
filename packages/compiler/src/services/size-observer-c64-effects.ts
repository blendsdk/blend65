import { isDeepStrictEqual } from "node:util";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { bindingLabel } from "../machine/lower-control.js";
import { startupStateByte } from "../layout/startup-unread-saves.js";
import type { MachineBlock, MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { instructionAccessEnvelope } from "../machine/nmos6510-access.js";
import { narrowResidentAccess } from "../machine/zero-page-residents.js";
import { literalResolver, valueDefinitions } from "../semantic/aggregate-place-proof.js";
import type { PlatformOperation, SemanticOperation } from "../semantic/operations.js";
import { reachableBlocks } from "../semantic/value-lifetimes.js";
import { isPalKernalPrg } from "../target/profile.js";
import type { TargetProfile } from "../target/profile.js";
import { failure, lentZeroPage } from "./size-observer-raw-layout.js";
import type { ResidualFailure } from "./size-observer-raw-layout.js";
import type { FinalObserverInput } from "./size-observers.js";

type FinalLayout = FinalObserverInput["candidate"]["shared"]["layout"];
type DataInterval = FinalLayout["intervals"][number];

/** Full startup puts every inline initializer at the end of its first block. */
function inlineInitializerTail(layout: FinalLayout): readonly MachineInstruction[] | undefined {
  const { c64Startup, startup } = layout.program;
  const initializers = c64Startup?.initializers;
  if (
    c64Startup?.startupPolicy !== "full" ||
    initializers === undefined ||
    initializers.length === 0 ||
    initializers.some(({ kind }) => kind !== "inline")
  )
    return undefined;
  const tail = initializers.flatMap((row) => (row.kind === "inline" ? row.instructions : []));
  const instructions = startup.blocks[0]?.instructions;
  return tail.length > 0 && isDeepStrictEqual(instructions?.slice(-tail.length), tail)
    ? tail
    : undefined;
}

/**
 * Reconstruct the four narrower stores from the original tail and the actual
 * placed resident bytes. Exact prefix equality keeps all capture PCs and
 * timing; exact tail equality preserves loads, values, order and flags.
 */
function sameNarrowedInitializerEntry(
  before: FinalLayout,
  after: FinalLayout,
  profile: TargetProfile,
  left: MachineBlock,
  right: MachineBlock,
): boolean {
  const original = inlineInitializerTail(before);
  const selected = inlineInitializerTail(after);
  const residents = after.program.storageSelection?.sourceFacts.zeroPageResidents;
  if (
    !isPalKernalPrg(profile) ||
    before.program.storageSelection?.sourceFacts.narrowResidentInitializers === true ||
    after.program.c64Startup?.restoreRequired !== false ||
    residents?.length !== 4 ||
    original === undefined ||
    selected === undefined ||
    left.instructions.length !== right.instructions.length ||
    original.length !== selected.length ||
    !isDeepStrictEqual(
      left.instructions.slice(0, -original.length),
      right.instructions.slice(0, -selected.length),
    )
  )
    return false;

  const intervals = new Map(after.intervals.map((interval) => [interval.id, interval]));
  const borrowed = new Set(after.program.c64Startup.borrowedZeroPage);
  const addresses = new Map(
    residents.map(({ global, address }) => [bindingLabel("global", global), address]),
  );
  const labels = new Set(addresses.keys());
  const changed = new Set<string>();
  const matches = original.every((instruction, index) => {
    const next = selected[index];
    if (instruction.opcode === "lda")
      return instruction.mode === "immediate" && isDeepStrictEqual(instruction, next);
    const operand = instruction.operand;
    if (
      instruction.opcode !== "sta" ||
      instruction.mode !== "absolute" ||
      operand?.kind !== "label"
    )
      return false;
    if (isDeepStrictEqual(instruction, next)) return true;
    const target = intervals.get(operand.label);
    if (
      target?.kind !== "bss" ||
      target.start !== target.end ||
      target.start !== addresses.get(operand.label) ||
      target.start < 3 ||
      target.start > 0xff ||
      !lentZeroPage(profile.storage.zeroPage, target) ||
      !borrowed.has(target.start) ||
      changed.has(operand.label) ||
      !isDeepStrictEqual(narrowResidentAccess(instruction, labels, profile.cpu), next)
    )
      return false;
    changed.add(operand.label);
    return true;
  });
  return matches && changed.size === 4;
}

/** Ordinary CPU RAM that the startup may initialize without touching a port, stack or device. */
function ordinaryStartupRam({ start, end }: DataInterval): boolean {
  return start >= 0x0200 && end <= 0xcfff;
}

/**
 * Whether no startup instruction after `index` can access `byte`. `index` counts
 * in this layout's own startup, which can differ from the other layout's. Startup
 * reads every borrowed zero-page byte to capture it; a store to that byte is safe
 * only once the capture is behind it and nothing reads or writes it again.
 */
function untouchedAfter(
  layout: FinalLayout,
  index: number,
  byte: number,
  profile: TargetProfile,
): boolean {
  const [block] = layout.program.startup.blocks;
  if (block?.origin === undefined) return false;
  const labels = new Map(layout.intervals.map(({ id, start }) => [id, start]));
  let pc = block.origin;
  for (const [at, instruction] of block.instructions.entries()) {
    if (at > index) {
      const envelope = instructionAccessEnvelope({ cpu: profile.cpu, instruction, pc, labels });
      if (envelope === null) return false;
      if (
        envelope.some(
          ({ role, ranges }) =>
            role !== "fetch" && ranges.some(({ start, end }) => start <= byte && byte <= end),
        )
      )
        return false;
    }
    pc += instruction.cost.bytes;
  }
  return true;
}

/** Memory and VIC registers whose read changes nothing, so leaving the read out is harmless. */
function hasQuietRead({ mode, operand }: MachineInstruction): boolean {
  if ((mode !== "absolute" && mode !== "zero-page") || operand?.kind !== "absolute") return false;
  const { value } = operand;
  // Reading a collision register ($D01E, $D01F) clears it; CIA and SID reads are never dropped.
  return value >= 0x02 && value <= 0xd02e && value !== 0xd01e && value !== 0xd01f;
}

/**
 * What an original entry must look like in a build that leaves out saves nobody reads.
 *
 * This lists the capture sequences one by one instead of asking the constructor, so an error on
 * either side shows up as a difference. Anything that is not such a sequence stays in the result.
 * @param entry Original entry block.
 * @param before Program that owns the original entry.
 * @param after Selected program.
 * @returns The expected entry, or undefined when the selected program may not leave saves out.
 */
export function expectedStartupEntry(
  entry: MachineBlock | undefined,
  before: MachineProgram,
  after: MachineProgram,
): MachineBlock | undefined {
  if (after.c64Startup?.omitUnreadSaves === before.c64Startup?.omitUnreadSaves) return entry;
  const named = [after.startup, ...after.functions].some(({ blocks }) =>
    blocks.some(({ instructions }) =>
      instructions.some((item) => startupStateByte(item) !== undefined),
    ),
  );
  if (entry === undefined || named || after.c64Startup?.restoreRequired !== false) return undefined;
  const items = entry.instructions;
  const saves = (index: number, opcode: string): boolean => {
    const item = items[index];
    return item?.opcode === opcode && startupStateByte(item) !== undefined;
  };
  /** The next instruction that touches the register replaces its value. */
  const replaced = (register: "a" | "x", from: number): boolean => {
    const next = items
      .slice(from)
      .find(({ uses, defines }) => [...uses.registers, ...defines.registers].includes(register));
    return next !== undefined && !next.uses.registers.includes(register);
  };
  const kept: MachineInstruction[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    if (["sta", "stx", "sty"].some((opcode) => saves(index, opcode))) continue;
    if (item.opcode === "lda" && saves(index + 1, "sta") && replaced("a", index + 2)) {
      if (!hasQuietRead(item)) return undefined;
    } else if (item.opcode === "php" && items[index + 1]?.opcode === "pla") {
      if (!saves(index + 2, "sta") || !replaced("a", index + 3)) return undefined;
      index += 1;
    } else if (!(item.opcode === "tsx" && saves(index + 1, "stx") && replaced("x", index + 2)))
      kept.push(item);
  }
  return { ...entry, instructions: kept };
}

/**
 * Full startup has one straight-line entry block. Equal selected instructions at
 * the same PC keep interruptible capture boundaries intact. A symbolic absolute
 * data operand may move only as the same byte of the same object, in ordinary
 * RAM or, for a store, in the zero-page window the profile lends to programs
 * once no later startup instruction can touch that byte. Each layout is checked
 * from the store's place in its own entry. The explicit narrow recipe may
 * re-encode four certified stores in the tail after capture. A build without
 * unread saves is compared with the entry that leaves out exactly those.
 * @param before Feasible layout with the original full startup.
 * @param after Feasible layout with the selected full startup.
 * @param profile Selected machine facts for physical access checks.
 * @returns Whether the placed entry preserves the admitted observations.
 */
export function sameFullEntry(
  before: FinalLayout,
  after: FinalLayout,
  profile: TargetProfile,
): boolean {
  const [original] = before.program.startup.blocks;
  const left = expectedStartupEntry(original, before.program, after.program);
  const [right] = after.program.startup.blocks;
  if (
    left?.label !== "startup.entry" ||
    right?.label !== left.label ||
    left.origin === undefined ||
    left.origin !== right.origin ||
    left.terminator.kind !== "fallthrough" ||
    left.terminator.target !== before.program.c64Startup?.mainLabel ||
    right.terminator.kind !== "fallthrough" ||
    right.terminator.target !== left.terminator.target ||
    right.terminator.target !== after.program.c64Startup?.mainLabel ||
    !(after.program.storageSelection?.sourceFacts.narrowResidentInitializers === true
      ? sameNarrowedInitializerEntry(before, after, profile, left, right)
      : isDeepStrictEqual(left.instructions, right.instructions))
  )
    return false;
  const beforeData = new Map(before.intervals.map((interval) => [interval.id, interval]));
  const afterData = new Map(after.intervals.map((interval) => [interval.id, interval]));
  // `left` keeps the original instructions in order but may leave saves out in front of a store,
  // so the store stands further along in the original entry than in the selected one.
  let next = 0;
  const originalIndexes = left.instructions.map((instruction) => {
    const found = original?.instructions.indexOf(instruction, next) ?? -1;
    if (found >= 0) next = found + 1;
    return found;
  });
  if (originalIndexes.includes(-1)) return false;
  return left.instructions.every(({ mode, opcode, operand }, index) => {
    if (opcode === "jsr" || opcode === "jmp") return false;
    if (operand?.kind !== "label")
      return (
        mode === "implied" || mode === "immediate" || mode === "absolute" || mode === "zero-page"
      );
    if (
      mode !== "absolute" ||
      operand.addressByte !== undefined ||
      operand.transform !== undefined ||
      operand.addressTransform !== undefined
    )
      return false;
    const placed = beforeData.get(operand.label);
    const relocated = afterData.get(operand.label);
    const offset = operand.offset ?? 0;
    const store = opcode === "sta" || opcode === "stx" || opcode === "sty";
    const initializable = (layout: FinalLayout, at: number, interval: DataInterval) =>
      ordinaryStartupRam(interval) ||
      (store &&
        lentZeroPage(profile.storage.zeroPage, interval) &&
        untouchedAfter(layout, at, interval.start + offset, profile));
    return (
      placed?.kind === "bss" &&
      relocated?.kind === "bss" &&
      placed.end - placed.start === relocated.end - relocated.start &&
      Number.isSafeInteger(offset) &&
      offset >= 0 &&
      offset <= placed.end - placed.start &&
      initializable(before, originalIndexes[index]!, placed) &&
      initializable(after, index, relocated)
    );
  });
}

/** One effective bus access that must occur at an unchanged typed device site. */
interface DeviceAccess {
  /** CPU bus direction. */
  readonly kind: "read" | "write";
  /** The physical byte in the selected device or sprite pointer table. */
  readonly address: number;
}

/**
 * State the exact supported calls' effects independently of their instruction lists.
 * A null result keeps the ordinary fallback for capabilities outside this proof.
 */
function deviceAccesses(
  operation: PlatformOperation,
  machine: TargetProfile["machine"],
  literal: (value: string) => bigint | undefined,
  spriteProofs: ReadonlySet<SemanticOperation>,
  stockScreenPointers: boolean,
): readonly DeviceAccess[] | null {
  switch (operation.capability) {
    case "c64.vic.vicSpriteBlock":
      return spriteProofs.has(operation) ? [] : null;
    case "c64.input.joystickLeft":
    case "c64.input.joystickRight":
    case "c64.input.joystickFire":
      return operation.effect === "pure" ? [] : null;
    case "c64.input.readJoystick2":
      return [{ kind: "read", address: machine.joystick2 }];
    case "c64.video.waitNextFrame":
      return [
        { kind: "read", address: machine.vicRaster },
        { kind: "read", address: machine.vicRaster },
      ];
    case "c64.vic.setBorderColor":
      return [{ kind: "write", address: machine.borderColor }];
    case "c64.vic.setSpriteColor":
    case "c64.vic.setSpritePointer":
    case "c64.vic.setSpritePosition": {
      const slot = literal(operation.arguments[0]!);
      if (slot === undefined || slot < 0n || slot > 7n) return null;
      const n = Number(slot);
      if (operation.capability === "c64.vic.setSpritePointer")
        return spriteProofs.has(operation) || stockScreenPointers
          ? [{ kind: "write", address: machine.spritePointerBase + n }]
          : null;
      if (operation.capability === "c64.vic.setSpriteColor")
        return [{ kind: "write", address: machine.spriteColorBase + n }];
      return [
        { kind: "write", address: machine.spritePositionBase + n * 2 },
        { kind: "write", address: machine.spritePositionBase + n * 2 + 1 },
        { kind: "read", address: machine.spriteXHigh },
        { kind: "write", address: machine.spriteXHigh },
      ];
    }
    default:
      return null;
  }
}

/** Both actual polling branches must repeat on the required comparison result. */
function sameRasterWait(
  profile: TargetProfile,
  continuation: string | undefined,
  first: MachineBlock | undefined,
  second: MachineBlock | undefined,
): boolean {
  if (first === undefined || second === undefined) return false;
  const [leaving, seeking] = [first.terminator, second.terminator];
  if (
    leaving.kind !== "branch" ||
    leaving.opcode !== "beq" ||
    leaving.target !== first.label ||
    leaving.fallthrough !== second.label ||
    seeking.kind !== "branch" ||
    seeking.opcode !== "bne" ||
    seeking.target !== second.label ||
    seeking.fallthrough !== continuation
  )
    return false;
  return [first, second].every(({ instructions }) => {
    const [sample, compare] = instructions;
    return (
      instructions.length === 2 &&
      sample?.opcode === "lda" &&
      compare?.opcode === "cmp" &&
      compare.mode === "immediate" &&
      compare.operand?.kind === "immediate" &&
      compare.operand.value === profile.machine.frameWaitRasterLine
    );
  });
}

/**
 * Validate real device bytes and source order before adding their instructions
 * to the residual footprint proof. Both the reference and the candidate must
 * use the same fixed device contract and the actual per-site poll branches.
 * @param input Exact checked source and its two authenticated layouts.
 * @param operations Source operations already admitted, including pure sprite uses and checked raw sites.
 * @param covered Actual final instructions whose bus envelopes must not be reclassified as ordinary RAM.
 * @param stockScreenPointers The raw proof permits only the stock screen and no source enable.
 * @returns The first unproved device obligation, or null when both layouts close.
 */
export function validateOriginalC64Effects(
  input: FinalObserverInput,
  operations: Set<SemanticOperation>,
  covered: Set<MachineInstruction>,
  stockScreenPointers = false,
): ResidualFailure | null {
  if (input.reference.kind !== "feasible")
    return failure("rejected", "Typed device effects require two actual layouts");
  if (
    !sameFullEntry(
      input.reference.shared.layout,
      input.candidate.shared.layout,
      input.checked.profile,
    )
  )
    return failure(
      "rejected",
      "The selected program changes the executed C64 startup",
      input.checked.program.semantic.main.span,
    );
  const { program, profile } = input.checked;
  const reachable = new Set(program.reachableFunctions.map(bindingIdentityKey));
  const both = [input.reference.shared, input.candidate.shared].map(({ layout }) => ({
    functions: new Map(
      layout.program.functions.flatMap((fn) =>
        fn.sourceFunction === undefined || fn.executionContext?.domain !== "main"
          ? []
          : [[bindingIdentityKey(fn.sourceFunction), fn] as const],
      ),
    ),
    labels: new Map(layout.intervals.map(({ id, start }) => [id, start])),
  }));
  for (const source of program.semantic.functions) {
    const owner = bindingIdentityKey(source.id);
    if (!reachable.has(owner)) continue;
    const sourceBlocks = reachableBlocks(source.entry, source.blocks);
    const definitions = valueDefinitions(sourceBlocks);
    const literal = literalResolver(definitions);
    const views = both.map(({ functions, labels }) => {
      const fn = functions.get(owner);
      return {
        bySource: new Map(fn?.observerBlocks),
        byLabel: new Map(fn?.blocks.map((machineBlock) => [machineBlock.label, machineBlock])),
        labels,
      };
    });
    for (const block of sourceBlocks) {
      const expected = new Map<PlatformOperation, readonly DeviceAccess[]>();
      const order: SemanticOperation[] = [];
      for (const operation of block.operations) {
        if (operation.kind === "platform") {
          const accesses = deviceAccesses(
            operation,
            profile.machine,
            literal,
            operations,
            stockScreenPointers,
          );
          if (accesses === null)
            return failure(
              "rejected",
              "Typed device capability has no exact effect proof",
              operation.span,
            );
          expected.set(operation, accesses);
          if (accesses.length !== 0) order.push(operation);
        } else if (
          operations.has(operation) &&
          (operation.kind === "memory-read" || operation.kind === "memory-write")
        )
          order.push(operation);
      }
      if (expected.size === 0) continue;

      const orderedEffects = new Set(order);
      for (const { bySource, byLabel, labels } of views) {
        const selected = bySource.get(block);
        if (selected === undefined || selected.length === 0)
          return failure(
            "rejected",
            "Typed effects have no actual source block association",
            source.source,
          );
        const actual = new Map<PlatformOperation, DeviceAccess[]>();
        const pollBlocks = new Map<PlatformOperation, MachineBlock[]>();
        const observed: SemanticOperation[] = [];
        for (const label of selected) {
          const machineBlock = byLabel.get(label);
          if (machineBlock?.origin === undefined)
            return failure("error", "Typed effect block has no final address", source.source);
          let pc = machineBlock.origin;
          for (const instruction of machineBlock.instructions) {
            const at = pc;
            pc += instruction.cost.bytes;
            for (const origin of instruction.observerOrigins ?? []) {
              const operation = origin.operation;
              if (origin.kind === "raw" && origin.byte !== null && orderedEffects.has(operation)) {
                if (observed.at(-1) !== operation) observed.push(operation);
                continue;
              }
              if (
                origin.kind !== "platform" ||
                operation.kind !== "platform" ||
                !expected.has(operation)
              )
                continue;
              const envelope = instructionAccessEnvelope({
                cpu: profile.cpu,
                instruction,
                pc: at,
                labels,
              });
              if (envelope === null)
                return failure(
                  "rejected",
                  "Typed device template has an unproved footprint",
                  operation.span,
                );
              for (const access of envelope) {
                const pointer = profile.machine.spritePointerBase;
                const touchesDevice = access.ranges.some(
                  ({ start, end }) =>
                    (start < 0xe000 && end >= 0xd000) || (start < pointer + 8 && end >= pointer),
                );
                if (!touchesDevice) continue;
                const [range] = access.ranges;
                if (
                  access.role !== "data" ||
                  instruction.mode !== "absolute" ||
                  access.ranges.length !== 1 ||
                  range === undefined ||
                  range.start !== range.end ||
                  (access.kind !== "read" && access.kind !== "write")
                )
                  return failure(
                    "rejected",
                    "Typed device template has an extra bus effect",
                    operation.span,
                  );
                if (
                  envelope.some(
                    ({ role, ranges }) =>
                      role !== "data" &&
                      ranges.some(({ start, end }) => start < 0x0200 || end >= 0xd000),
                  )
                )
                  return failure(
                    "rejected",
                    "Typed device instruction has an unproved fetch",
                    operation.span,
                  );
                const entries = actual.get(operation) ?? [];
                entries.push({ kind: access.kind, address: range.start });
                actual.set(operation, entries);
                if (observed.at(-1) !== operation) observed.push(operation);
                covered.add(instruction);
                if (operation.capability === "c64.video.waitNextFrame") {
                  const waits = pollBlocks.get(operation) ?? [];
                  waits.push(machineBlock);
                  pollBlocks.set(operation, waits);
                }
              }
            }
          }
        }
        for (const [operation, accesses] of expected) {
          const seen = actual.get(operation) ?? [];
          if (
            seen.length !== accesses.length ||
            seen.some(
              ({ kind, address }, index) =>
                kind !== accesses[index]!.kind || address !== accesses[index]!.address,
            )
          )
            return failure(
              "rejected",
              "Typed device effects differ from the source site",
              operation.span,
            );
          const [first, second] = pollBlocks.get(operation) ?? [];
          const next =
            second === undefined ? undefined : selected[selected.indexOf(second.label) + 1];
          if (
            operation.capability === "c64.video.waitNextFrame" &&
            !sameRasterWait(profile, next, first, second)
          )
            return failure(
              "rejected",
              "Raster wait has unproved final poll branches",
              operation.span,
            );
        }
        if (observed.length !== order.length || observed.some((op, index) => op !== order[index]))
          return failure(
            "rejected",
            "Typed and raw device operations cross source order",
            source.source,
          );
      }
      for (const operation of expected.keys()) operations.add(operation);
    }
  }
  return null;
}
