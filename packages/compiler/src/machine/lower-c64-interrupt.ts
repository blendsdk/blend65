import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { BindingId } from "../frontend/semantic-types.js";
import { selectC64KernalFacts } from "../profile/c64-kernal.js";
import type { PlatformOperation, SemanticFunction } from "../semantic/operations.js";
import type { TargetProfile, InterruptVariantFacts } from "../target/profile.js";
import { machineInstruction } from "./lower-control.js";
import { recordInterruptPublication } from "./interrupt-publication-proofs.js";
import type { C64Lowering, C64LoweringSupport } from "./lower-c64.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineMemoryEffect,
  MachineRegister,
} from "./machine-types.js";

/** Machine entry facts also cover an address-only raw callback outside profile sinks. */
type MachineEntryFacts = Omit<InterruptVariantFacts, "id"> & { readonly id: string };

/**
 * Label one handler ABI and predecessor binding. A proved selection uses its
 * actual tail word, or one depth-independent entry when that word is unread.
 * IRQ-only callers retain their existing depth/slot spelling.
 */
export function c64InterruptEntryLabel(
  handler: BindingId,
  variant: InterruptVariantFacts,
  depth: number,
  slotId?: string,
  provedSelection = false,
): string {
  const entry = `interrupt.${bindingIdentityKey(handler)}.${variant.id}`;
  if (provedSelection && slotId === undefined) return `${entry}.entry`;
  return slotId === undefined
    ? `${entry}.depth${depth}`
    : `${entry}.slot${Buffer.from(slotId).toString("hex")}`;
}

/** A raw handler value has the CPU-entry ABI even when no raw installer is exposed. */
export const RAW_HANDLER_ENTRY: MachineEntryFacts = Object.freeze({
  id: "raw_handler_address",
  registerSaveOwner: "compiler",
  handlerEntryStackBytes: 6,
  decimalModeOnBodyEntry: "binary",
  entryStatusPolicy: "restore-by-rti",
  terminal: "rti",
  staticLinkBytes: 0,
});

/**
 * Materialize an installed CINV address with no feasible invocation. The body
 * cannot observe decimal mode or change registers/status, so its ordinary
 * chain or firmware-tail jump suffices. This shell creates no source return or arrival;
 * its real captured word and source placement still belong to the artifact.
 * @param retainSourceIdentity Retain the source binding only for explicitly selected construction.
 * @returns A reference shell; source identity never supplies an execution context or arrival proof.
 */
export function createC64ReferenceInterruptEntry(
  source: SemanticFunction,
  id: string,
  variant: InterruptVariantFacts,
  linkRequestId: string,
  profile: TargetProfile,
  retainSourceIdentity = false,
): MachineFunction {
  if (
    variant.terminal !== "jump-saved-vector" &&
    (variant.terminal !== "jump-firmware-tail" || variant.terminalAddress === undefined)
  )
    throw new Error("Reference-only CINV entry lacks its terminal address");
  const tail =
    variant.terminal === "jump-saved-vector"
      ? machineInstruction(
          profile.cpu,
          "jmp",
          "indirect",
          Object.freeze({ kind: "storage", requestId: linkRequestId, offset: 0 }),
          [],
        )
      : machineInstruction(
          profile.cpu,
          "jmp",
          "absolute",
          Object.freeze({ kind: "absolute", value: variant.terminalAddress! }),
          [],
        );
  return Object.freeze({
    id,
    ...(retainSourceIdentity ? { sourceFunction: source.id } : {}),
    ...(source.name === undefined ? {} : { sourceName: source.name }),
    ...(source.placement ? { placement: source.placement } : {}),
    blocks: Object.freeze([
      Object.freeze({
        label: `${source.entry}.interrupt.${id}.reference`,
        instructions: Object.freeze([tail]),
        terminator: Object.freeze({ kind: "unreachable" as const }),
      }),
    ]),
  });
}

/**
 * Build one fixed, page-safe firmware entry around a callback-only source body.
 * Selected construction provenance remains separate from complete execution proof.
 */
export function createC64InterruptEntry(
  body: MachineFunction,
  id: string,
  variant: MachineEntryFacts,
  linkRequestId: string | null,
  profile: TargetProfile,
  nmiClobbers?: ReadonlySet<MachineRegister>,
): MachineFunction {
  const cpu = profile.cpu;
  const instruction = (
    opcode: string,
    mode: "implied" | "absolute" | "indirect",
    operand: MachineInstruction["operand"] = null,
  ) => machineInstruction(cpu, opcode, mode, operand, []);
  const chain = variant.terminal === "jump-saved-vector";
  const saves = variant.registerSaveOwner === "compiler";
  const selectedNmi =
    (variant.id === "c64_kernal_nminv_chain" || variant.id === "c64_kernal_nminv_exclusive") &&
    nmiClobbers !== undefined;
  const nonempty = body.blocks.some(
    (block) => block.instructions.length > 0 || block.terminator.kind !== "return",
  );
  const saveX = saves && (!selectedNmi || nmiClobbers.has("x"));
  const saveY = saves && (!selectedNmi || nmiClobbers.has("y"));
  // X/Y saves and restores pass through A, so either also requires preserving A.
  const saveA = saves && (!selectedNmi || nmiClobbers.has("a") || saveX || saveY);
  const preserveP = chain && (!selectedNmi || nonempty);
  const saveRegisters = [
    ...(saveA ? [instruction("pha", "implied")] : []),
    ...(saveX ? [instruction("txa", "implied"), instruction("pha", "implied")] : []),
    ...(saveY ? [instruction("tya", "implied"), instruction("pha", "implied")] : []),
  ];
  const restoreRegisters = [
    ...(saveY ? [instruction("pla", "implied"), instruction("tay", "implied")] : []),
    ...(saveX ? [instruction("pla", "implied"), instruction("tax", "implied")] : []),
    ...(saveA ? [instruction("pla", "implied")] : []),
  ];
  const prologue = [
    ...(preserveP ? [instruction("php", "implied")] : []),
    ...(saves ? saveRegisters : []),
    ...(!selectedNmi || nonempty ? [instruction("cld", "implied")] : []),
  ];
  const epilogue = [
    ...(saves ? restoreRegisters : []),
    ...(preserveP ? [instruction("plp", "implied")] : []),
  ];
  if (chain) {
    if (linkRequestId === null) throw new Error("Chained interrupt entry has no saved vector");
    epilogue.push(
      instruction(
        "jmp",
        "indirect",
        Object.freeze({ kind: "storage", requestId: linkRequestId, offset: 0 }),
      ),
    );
  } else if (variant.terminal === "jump-firmware-tail") {
    if (variant.terminalAddress === undefined) throw new Error("Firmware tail has no address");
    epilogue.push(
      instruction(
        "jmp",
        "absolute",
        Object.freeze({ kind: "absolute", value: variant.terminalAddress }),
      ),
    );
  } else {
    epilogue.push(instruction("rti", "implied"));
  }
  const labels = new Map(
    body.blocks.map((block) => [block.label, `${block.label}.${id}`] as const),
  );
  const renamed = (label: string) => labels.get(label) ?? label;
  const blocks: MachineBlock[] = body.blocks.map((block, index) => {
    const terminator = block.terminator;
    const nextTerminator =
      terminator.kind === "return"
        ? Object.freeze({ kind: "unreachable" as const })
        : terminator.kind === "jump"
          ? Object.freeze({ ...terminator, target: renamed(terminator.target) })
          : terminator.kind === "branch"
            ? Object.freeze({
                ...terminator,
                target: renamed(terminator.target),
                fallthrough: renamed(terminator.fallthrough),
              })
            : terminator.kind === "fallthrough"
              ? Object.freeze({ ...terminator, target: renamed(terminator.target) })
              : terminator;
    return Object.freeze({
      ...block,
      label: renamed(block.label),
      instructions: Object.freeze([
        ...(index === 0 ? prologue : []),
        ...block.instructions.map((op) =>
          op.operand?.kind === "label" && labels.has(op.operand.label)
            ? Object.freeze({
                ...op,
                operand: Object.freeze({ ...op.operand, label: renamed(op.operand.label) }),
              })
            : op,
        ),
        ...(terminator.kind === "return" ? epilogue : []),
      ]),
      terminator: nextTerminator,
    });
  });
  return Object.freeze({
    id,
    ...(body.executionContext === undefined
      ? {}
      : {
          ...(body.sourceFunction === undefined ? {} : { sourceFunction: body.sourceFunction }),
          executionContext: body.executionContext,
        }),
    blocks: Object.freeze(blocks),
    ...(body.observerBlocks === undefined
      ? {}
      : {
          observerBlocks: Object.freeze(
            body.observerBlocks.map(([source, labels]) =>
              Object.freeze([source, Object.freeze(labels.map(renamed))] as const),
            ),
          ),
        }),
    ...(body.placement === undefined ? {} : { placement: body.placement }),
    ...(selectedNmi
      ? {
          nmiPublicationEntry: true as const,
          nmiEntryStackBytes: 3 + Number(preserveP) + Number(saveA) + Number(saveX) + Number(saveY),
        }
      : {}),
  });
}

/** Construct one fixed-address volatile firmware-vector or device-register access. */
function fixedEffect(kind: "read" | "write", address: number, order = 0): MachineMemoryEffect {
  return Object.freeze({
    kind,
    address: Object.freeze({ kind: "absolute", value: address }),
    width: 1,
    volatile: true,
    order,
  });
}

/** Lower only recognized C64 vector transactions; other operations remain with their owner. */
export function lowerC64InterruptOperation(
  operation: PlatformOperation,
  profile: TargetProfile,
  support: C64LoweringSupport,
): C64Lowering | null {
  const sink = profile.interrupts.sinks.find(
    ({ capability }) => capability === operation.capability,
  );
  const restoreVector =
    operation.capability === "c64.system.restoreIRQ"
      ? 0x0314
      : operation.capability === "c64.system.restoreRawIRQ"
        ? 0xfffe
        : operation.capability === "c64.system.restoreNMI"
          ? 0x0318
          : null;
  if (sink === undefined && restoreVector === null) return null;
  const binding = support.interruptBinding?.(operation);
  if (binding === undefined || (sink !== undefined && binding.entryLabel === null)) {
    throw new Error("Interrupt vector operation has no static ownership binding");
  }
  const cpu = profile.cpu;
  const source = operation.span;
  const vector = sink?.vector ?? restoreVector!;
  const matchingLowNmi =
    vector === 0x0318 &&
    (sink === undefined ||
      sink.variant === "c64_kernal_nminv_chain" ||
      sink.variant === "c64_kernal_nminv_exclusive");
  if (matchingLowNmi && binding.matchingLowNmi !== true)
    throw new Error("NMI vector transaction lacks its proved matching-low contract");
  const handback = binding.stockCia1Handback ? selectC64KernalFacts(profile.id) : null;
  if (
    binding.stockCia1Handback &&
    (operation.capability !== "c64.system.restoreIRQ" || handback === null)
  ) {
    throw new Error("CIA1 handback requires a proved cooperative final IRQ restore");
  }
  const cia2Handback = binding.stockCia2Handback === true;
  if (cia2Handback && (operation.capability !== "c64.system.restoreNMI" || !matchingLowNmi)) {
    throw new Error("CIA2 handback requires a proved cooperative final NMI restore");
  }
  // Named CIA1 register addresses remain tied to the selected machine. Neither
  // device access nor saved-vector access may move across another volatile effect.
  const cia1 = {
    timerALow: profile.machine.cia1Base + 0x04,
    timerAHigh: profile.machine.cia1Base + 0x05,
    interruptControl: profile.machine.cia1Base + 0x0d,
    controlA: profile.machine.cia1Base + 0x0e,
    controlB: profile.machine.cia1Base + 0x0f,
  };
  const cia2 = {
    interruptControl: profile.machine.cia2Base + 0x0d,
    controlA: profile.machine.cia2Base + 0x0e,
    controlB: profile.machine.cia2Base + 0x0f,
  };
  let memoryOrder = 0;
  /** Keep every consuming read and register write explicit in the machine effects. */
  const deviceAccess = (opcode: "lda" | "sta", address: number) =>
    machineInstruction(
      cpu,
      opcode,
      "absolute",
      Object.freeze({ kind: "absolute", value: address }),
      [fixedEffect(opcode === "lda" ? "read" : "write", address, memoryOrder++)],
      source,
    );
  /** Emit a constant register value or bit operation without requesting scratch storage. */
  const immediate = (opcode: "lda" | "and" | "ora", value: number) =>
    machineInstruction(cpu, opcode, "immediate", { kind: "immediate", value }, [], source);
  const instructions: MachineInstruction[] = [
    machineInstruction(cpu, "php", "implied", null, [], source),
    machineInstruction(cpu, "pha", "implied", null, [], source),
    // A plain matching-low publication leaves IRQ state unchanged. Device
    // handback masks IRQ temporarily, but NMI still needs the proved old-or-new
    // vector contract; SEI never protects an NMI transaction.
    ...(matchingLowNmi && !cia2Handback
      ? []
      : [machineInstruction(cpu, "sei", "implied", null, [], source)]),
  ];
  if (handback !== null) {
    // Stop both timers before acknowledging pending game events. CRA bit 7
    // selects the TOD input and must survive; CRB returns to the stock stopped
    // one-shot mode. The ICR read consumes events, never the unreadable mask.
    instructions.push(
      immediate("lda", 0x1f),
      deviceAccess("sta", cia1.interruptControl),
      deviceAccess("lda", cia1.controlA),
      immediate("and", 0x80),
      deviceAccess("sta", cia1.controlA),
      immediate("lda", 0x08),
      deviceAccess("sta", cia1.controlB),
      deviceAccess("lda", cia1.interruptControl),
      immediate("lda", handback.kernalTimerAReload & 0xff),
      deviceAccess("sta", cia1.timerALow),
      immediate("lda", handback.kernalTimerAReload >>> 8),
      deviceAccess("sta", cia1.timerAHigh),
    );
  }
  if (cia2Handback) {
    // Publish the proved idle stock predecessor before stopping the device.
    // An old application handler can no longer restart a timer after shutdown.
    // The low byte stays $47, and the exact proved high byte needs no RAM read.
    instructions.push(immediate("lda", 0xfe), deviceAccess("sta", vector + 1));
  }
  // Capture both predecessor bytes before publication. Ordinary removal needs
  // only the high byte; the exact stock handback was already published above.
  for (
    let offset = cia2Handback ? 2 : matchingLowNmi && sink === undefined ? 1 : 0;
    offset < 2;
    offset += 1
  ) {
    instructions.push(
      machineInstruction(
        cpu,
        "lda",
        sink === undefined ? "storage" : "absolute",
        sink === undefined
          ? Object.freeze({ kind: "storage", requestId: binding.linkRequestId, offset })
          : Object.freeze({ kind: "absolute", value: vector + offset }),
        sink === undefined
          ? [
              Object.freeze({
                kind: "read",
                address: Object.freeze({
                  kind: "storage",
                  requestId: binding.linkRequestId,
                  offset,
                }),
                width: 1,
                volatile: false,
                order: memoryOrder++,
              }),
            ]
          : [fixedEffect("read", vector + offset, memoryOrder++)],
        source,
      ),
      machineInstruction(
        cpu,
        "sta",
        sink === undefined ? "absolute" : "storage",
        sink === undefined
          ? Object.freeze({ kind: "absolute", value: vector + offset })
          : Object.freeze({ kind: "storage", requestId: binding.linkRequestId, offset }),
        sink === undefined
          ? [fixedEffect("write", vector + offset, memoryOrder++)]
          : [
              Object.freeze({
                kind: "write",
                address: Object.freeze({
                  kind: "storage",
                  requestId: binding.linkRequestId,
                  offset,
                }),
                width: 1,
                volatile: false,
                order: memoryOrder++,
              }),
            ],
        source,
      ),
    );
  }
  if (sink !== undefined) {
    for (let offset = matchingLowNmi ? 1 : 0; offset < 2; offset += 1) {
      instructions.push(
        machineInstruction(
          cpu,
          "lda",
          "immediate",
          Object.freeze({
            kind: "label",
            label: binding.entryLabel!,
            addressByte: offset === 0 ? "low" : "high",
          }),
          [],
          source,
        ),
        machineInstruction(
          cpu,
          "sta",
          "absolute",
          Object.freeze({ kind: "absolute", value: vector + offset }),
          [fixedEffect("write", vector + offset, memoryOrder++)],
          source,
        ),
      );
    }
  }
  if (handback !== null) {
    // The exact saved predecessor is now installed while CPU IRQ entry remains
    // masked. Enable only stock Timer A, then load/start it before restoring P.
    instructions.push(
      immediate("lda", 0x81),
      deviceAccess("sta", cia1.interruptControl),
      deviceAccess("lda", cia1.controlA),
      immediate("ora", 0x11),
      deviceAccess("sta", cia1.controlA),
    );
  }
  if (cia2Handback) {
    // Clear every interrupt mask, stop both timers without a LOAD strobe, then
    // consume the final pending epoch exactly once. Preserve unrelated control
    // fields and leave source-written latches, ports and DDRs untouched.
    instructions.push(
      immediate("lda", 0x1f),
      deviceAccess("sta", cia2.interruptControl),
      deviceAccess("lda", cia2.controlA),
      immediate("and", 0xc6),
      immediate("ora", 0x08),
      deviceAccess("sta", cia2.controlA),
      deviceAccess("lda", cia2.controlB),
      immediate("and", 0x86),
      immediate("ora", 0x08),
      deviceAccess("sta", cia2.controlB),
      deviceAccess("lda", cia2.interruptControl),
    );
  }
  instructions.push(
    machineInstruction(cpu, "pla", "implied", null, [], source),
    machineInstruction(cpu, "plp", "implied", null, [], source),
  );
  return Object.freeze({
    instructions: recordInterruptPublication(
      instructions,
      operation,
      binding.linkRequestId,
      binding.entryLabel,
    ),
    result: null,
    data: Object.freeze([]),
  });
}
