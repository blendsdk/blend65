import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "../machine/machine-types.js";
import { selectTargetProfile } from "../target/profile.js";
import { c64MmioRangeOverlaps } from "../target/c64-mmio-mirrors.js";
import type { InterruptLinkBinding } from "../semantic/interrupt-context-facts.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";
import type { StoredWriter } from "./entry-stored-writers.js";
import {
  storedDirectAddress,
  storedFunctionEntries,
  storedTransferLabel,
} from "./entry-stored-writers.js";

/** External effects retain the instruction identity whose execution produces them. */
export interface ExternalStoredWrites {
  /**
   * Unknown RAM values on paths that continue to a later program observation;
   * an undefined range means any RAM address. A non-returning firmware branch
   * has no successor read and contributes no returning write range.
   */
  readonly writes: readonly (readonly LoopWriteRange[] | undefined)[];
  /** An ordinary external call or returning tail can leave decimal mode changed. */
  readonly hasCalls: boolean;
  /** Known terminating alternatives and unknown external routes may end this program. */
  readonly mayTerminate: boolean;
}

/** Resolve a wrapper's source by retained source-block identities when its ABI annotation is absent. */
function sourceOwner(
  program: MachineProgram,
  fn: MachineFunction,
  charge: (amount: number) => boolean,
) {
  const functions = program.cycleSource?.semantic.functions ?? [];
  if (!charge(functions.length)) return undefined;
  if (fn.sourceFunction !== undefined)
    return functions.find((owner) => owner.id === fn.sourceFunction);
  const instructions = fn.blocks.flatMap((block) => block.instructions);
  const operations = functions.reduce(
    (sum, fn) => sum + fn.blocks.reduce((sum, block) => sum + block.operations.length + 1, 0),
    0,
  );
  if (!charge((instructions.length + 1) * operations)) return undefined;
  const owners = functions.filter(
    (owner) =>
      (fn.cycleBlocks ?? fn.observerBlocks)?.some(([block]) => owner.blocks.includes(block)) ||
      // Unoptimized wrappers may omit the body annotation. Exact emitted
      // operation spans still identify their source; a name or label spelling
      // never supplies that relation, and multiple owners remain unknown.
      owner.blocks.some((block) =>
        block.operations.some((operation) => instructions.some((i) => i.source === operation.span)),
      ),
  );
  return owners?.length === 1 ? owners[0] : undefined;
}

/** A captured word is authentic only while every physical writer is its real vector copy. */
function capturedLinkBinding(
  program: MachineProgram,
  slot: number,
  writers: readonly StoredWriter[],
  footprints: ReadonlyMap<MachineInstruction, readonly LoopWriteRange[] | undefined>,
  charge: (n: number) => boolean,
): InterruptLinkBinding | undefined {
  const certificate = program.cycleStorage;
  const source = program.cycleSource;
  const proof = source?.interruptContextAnalysis;
  if (
    !certificate?.closed ||
    certificate.inventoryHash !== program.storageInventoryHash ||
    certificate.profileId !== program.storageProfileId ||
    !proof ||
    proof.diagnostics.length
  )
    return undefined;
  const homes = certificate.homes.filter(
    (h) => h.address === slot && h.bytes === 2 && proof.bindings.has(h.requestId),
  );
  if (homes.length !== 1) return undefined;
  const binding = proof.bindings.get(homes[0]!.requestId)!;
  if (
    binding.requestId !== homes[0]!.requestId ||
    !program.certifiedStorage?.some(
      (request) => request.id === binding.requestId && request.bytes === 2,
    )
  )
    return undefined;
  if (!binding.captures.length) return undefined;
  const copied = new Map<MachineInstruction["source"], Set<number>>();
  for (const writer of writers) {
    if (!charge(1)) return undefined;
    const ranges = footprints.get(writer.instruction);
    if (!ranges) return undefined;
    if (!ranges.some((r) => r.start < slot + 2 && slot < r.start + r.length)) continue;
    const i = writer.instruction;
    const address = storedDirectAddress(program, i);
    const copy = writer.block.instructions[writer.index - 1];
    if (
      (address !== slot && address !== slot + 1) ||
      i.opcode !== "sta" ||
      !["absolute", "zero-page"].includes(i.mode) ||
      copy?.opcode !== "lda" ||
      !["absolute", "zero-page"].includes(copy.mode) ||
      !binding.captures.some(
        (c) =>
          i.source === c.entry.route.installation.span &&
          copy.source === c.entry.route.installation.span &&
          storedDirectAddress(program, copy) === c.entry.route.sink.vector + address - slot,
      )
    )
      return undefined;
    const bytes = copied.get(i.source) ?? new Set<number>();
    bytes.add(address - slot);
    copied.set(i.source, bytes);
  }
  if (binding.captures.some((c) => copied.get(c.entry.route.installation.span)?.size !== 2))
    return undefined;
  return binding;
}

/** Match one actual handler's terminal to every authenticated predecessor of its physical word. */
function capturedLinkTargets(
  program: MachineProgram,
  fn: MachineFunction,
  instruction: MachineInstruction,
  writers: readonly StoredWriter[],
  footprints: ReadonlyMap<MachineInstruction, readonly LoopWriteRange[] | undefined>,
  charge: (n: number) => boolean,
): readonly number[] | undefined {
  const slot = storedDirectAddress(program, instruction);
  const owner = sourceOwner(program, fn, charge);
  if (slot === undefined || !owner || instruction.mode !== "indirect") return undefined;
  const binding = capturedLinkBinding(program, slot, writers, footprints, charge);
  const proof = program.cycleSource?.interruptContextAnalysis;
  if (!binding || !proof) return undefined;
  const captures = binding.captures.filter(
    (capture) =>
      capture.entry.route.handler === owner.id &&
      capture.entry.route.variant.terminal === "jump-saved-vector",
  );
  if (!captures.length) return undefined;
  const targets: number[] = [];
  const selected = selectTargetProfile(program.storageProfileId ?? "");
  if (selected.kind !== "complete") return undefined;
  for (const capture of captures) {
    if (capture.predecessor === `stock:${capture.entry.route.sink.domain}`) {
      const variant = selected.profile.interrupts.variants.find(
        (v) => v.id === capture.entry.route.variant.id,
      );
      if (variant?.stockServiceAddress === undefined) return undefined;
      targets.push(variant.stockServiceAddress);
    } else {
      const prior = [...proof.bindings.values()]
        .flatMap((b) => b.captures)
        .find((c) => c.entryIdentity === capture.predecessor);
      if (
        !prior ||
        !program.functions.some((body) => {
          const source = sourceOwner(program, body, charge);
          return source?.id === prior.entry.route.handler;
        })
      )
        return undefined;
      // Program predecessors are already covered by the complete body inventory.
    }
  }
  return targets;
}

/**
 * Typed vector updates do not make a stock route arbitrary. Authenticate both
 * bytes and their real load/store sequence before exempting one physical store
 * from the routing-state invalidation check. Raw or partial stores never qualify.
 */
function qualifiedVectorWrite(
  program: MachineProgram,
  writer: StoredWriter,
  writers: readonly StoredWriter[],
  footprints: ReadonlyMap<MachineInstruction, readonly LoopWriteRange[] | undefined>,
  charge: (amount: number) => boolean,
): boolean {
  const proof = program.cycleSource?.interruptContextAnalysis;
  const instruction = writer.instruction;
  const address = storedDirectAddress(program, instruction);
  if (
    !proof ||
    proof.diagnostics.length ||
    address === undefined ||
    instruction.opcode !== "sta" ||
    instruction.mode !== "absolute" ||
    ![0x0314, 0x0315, 0x0318, 0x0319].includes(address)
  )
    return false;
  const vector = address & ~1;
  const offset = address - vector;
  const start = writer.index - (offset === 0 ? 1 : 3);
  if (start < 0) return false;
  const sequence = writer.block.instructions.slice(start, start + 4);
  const [low, storeLow, high, storeHigh] = sequence;
  if (
    !low ||
    !high ||
    !storeLow ||
    !storeHigh ||
    low.opcode !== "lda" ||
    high.opcode !== "lda" ||
    storeLow.opcode !== "sta" ||
    storeHigh.opcode !== "sta" ||
    storeLow.mode !== "absolute" ||
    storeHigh.mode !== "absolute" ||
    storedDirectAddress(program, storeLow) !== vector ||
    storedDirectAddress(program, storeHigh) !== vector + 1 ||
    sequence.some((i) => i.source !== instruction.source)
  )
    return false;
  const prefix = writer.block.instructions.slice(0, start);
  const masked = prefix.findLastIndex((i) => i.opcode === "sei" && i.source === instruction.source);
  if (
    masked < 0 ||
    prefix
      .slice(masked + 1)
      .some((i) => ["cli", "plp", "jsr", "jmp", "brk", "rti"].includes(i.opcode))
  )
    return false;
  const captures = [...proof.bindings.values()].flatMap((binding) => binding.captures);
  if (!charge(captures.length + prefix.length + 4)) return false;
  if (
    low.mode === "immediate" &&
    high.mode === "immediate" &&
    low.operand?.kind === "label" &&
    high.operand?.kind === "label"
  ) {
    const first = low.operand;
    const second = high.operand;
    if (
      first.label !== second.label ||
      first.addressByte !== "low" ||
      second.addressByte !== "high" ||
      (first.offset ?? 0) !== 0 ||
      (second.offset ?? 0) !== 0 ||
      first.transform !== undefined ||
      second.transform !== undefined ||
      first.addressTransform !== undefined ||
      second.addressTransform !== undefined
    )
      return false;
    const target = program.functions.find((fn) => fn.id === first.label);
    const owner = target === undefined ? undefined : sourceOwner(program, target, charge);
    return (
      owner !== undefined &&
      captures.some(
        (capture) =>
          capture.entry.route.sink.vector === vector &&
          capture.entry.route.handler === owner.id &&
          capture.entry.route.installation.span === instruction.source,
      )
    );
  }
  if (low.mode !== "absolute" || high.mode !== "absolute") return false;
  const slot = storedDirectAddress(program, low);
  if (slot === undefined || storedDirectAddress(program, high) !== slot + 1) return false;
  const binding = capturedLinkBinding(program, slot, writers, footprints, charge);
  if (!binding || !binding.captures.every((capture) => capture.entry.route.sink.vector === vector))
    return false;
  const capability = vector === 0x0314 ? "c64.system.restoreIRQ" : "c64.system.restoreNMI";
  return program.cycleSource!.semantic.functions.some((fn) =>
    fn.blocks.some((block) =>
      block.operations.some(
        (operation) =>
          operation.kind === "platform" &&
          operation.capability === capability &&
          operation.span === instruction.source,
      ),
    ),
  );
}

/**
 * Loaded instructions can replace firmware state before any source store runs.
 * Include every emitted block, even an unreachable one, and its terminal bytes.
 * An absent final origin cannot prove that the loaded code avoids a premise.
 */
function loadedCodeRanges(
  program: MachineProgram,
  charge: (amount: number) => boolean,
): readonly LoopWriteRange[] | undefined {
  const ranges: LoopWriteRange[] = [];
  for (const fn of [program.startup, ...program.functions])
    for (const block of fn.blocks) {
      if (!charge(1 + block.instructions.length)) return undefined;
      const end = block.terminator;
      const terminal = end.kind === "return" ? 1 : "cost" in end ? end.cost.bytes : 0;
      const length = block.instructions.reduce((sum, i) => sum + i.cost.bytes, terminal);
      if (!Number.isSafeInteger(length) || length < 0) return undefined;
      if (length === 0) continue;
      const start = block.origin;
      if (
        start === undefined ||
        !Number.isSafeInteger(start) ||
        start < 0 ||
        start + length > 65536
      )
        return undefined;
      ranges.push({ start, length });
    }
  return ranges;
}

/**
 * Inventory firmware and unknown external transfers using exact published link
 * captures. An absent entry, changed link, routing-state writer or unknown
 * destination remains an unrestricted writer, never an omitted writer.
 */
export function externalStoredWrites(
  program: MachineProgram,
  writers: readonly StoredWriter[],
  footprints: ReadonlyMap<MachineInstruction, readonly LoopWriteRange[] | undefined>,
  charge: (n: number) => boolean,
): ExternalStoredWrites {
  const selected = selectTargetProfile(program.storageProfileId ?? "");
  const profile = selected.kind === "complete" ? selected.profile : undefined;
  const functions = storedFunctionEntries(program);
  const labels = new Set(
    [program.startup, ...program.functions].flatMap((fn) => [
      fn.id,
      ...fn.blocks.map((b) => b.label),
    ]),
  );
  const writes: (readonly LoopWriteRange[] | undefined)[] = [];
  let hasCalls = false;
  let mayTerminate = false;
  if (!charge((program.cycleData?.length ?? 0) + program.data.length))
    return { writes: [undefined], hasCalls: true, mayTerminate: true };
  const dataAddresses = new Map(program.cycleData);
  const code = loadedCodeRanges(program, charge);
  /** Unknown routes can both write arbitrary RAM and fail to return. */
  const unrestricted = (): undefined => {
    mayTerminate = true;
    return undefined;
  };
  const firmware = (address: number): readonly LoopWriteRange[] | undefined => {
    const effect = profile?.firmwareEffects.find((e) => e.address === address);
    if (!effect || effect.unrestricted) return unrestricted();
    if (effect.requiresBasicEntry && !profile?.firmwareEntryState) return unrestricted();
    // Code and data can create a cartridge signature before the first source
    // instruction, even when no emitted store ever writes the checked bytes.
    if (
      effect.routingState.length > 0 &&
      (code === undefined ||
        code.some((range) =>
          effect.routingState.some((state) =>
            c64MmioRangeOverlaps(range.start, range.length, state.start, state.end),
          ),
        ))
    )
      return unrestricted();
    for (const data of program.data) {
      if (!charge(1)) return unrestricted();
      const start = dataAddresses.get(data.id);
      if (
        data.kind !== "bss" &&
        start !== undefined &&
        effect.routingState.some((state) =>
          c64MmioRangeOverlaps(start, data.bytes.length, state.start, state.end),
        )
      )
        return unrestricted();
    }
    for (const writer of writers) {
      if (!charge(1)) return unrestricted();
      const ranges = footprints.get(writer.instruction);
      if (
        !ranges ||
        ranges.some(
          (r) =>
            (effect.routingState.some((s) =>
              c64MmioRangeOverlaps(r.start, r.length, s.start, s.end),
            ) &&
              !qualifiedVectorWrite(program, writer, writers, footprints, charge)) ||
            // Compiler startup establishes port pins; source or later physical
            // changes can instead expose RAM at the numeric ROM entry address.
            (r.start < 2 && writer.instruction.source !== null),
        )
      )
        return unrestricted();
    }
    if (effect.nonReturningPath !== undefined) mayTerminate = true;
    return effect.writes.map((r) => ({ start: r.start, length: r.end - r.start + 1 }));
  };
  if (profile === undefined) writes.push(unrestricted());
  else if (profile.machine.ownership === "cooperative") {
    const entry = profile.firmwareEntryState;
    const arrivals = program.cycleSource?.interruptContextAnalysis?.stockFirmware;
    if (!entry || !arrivals) writes.push(unrestricted());
    else {
      // These are possible asynchronous arrivals, not explicit ROM calls.
      // The producer's union includes every reached vector/mask state, and
      // NMI remains possible independently of SEI.
      if (arrivals.irq) writes.push(firmware(entry.irq.serviceAddress));
      if (arrivals.nmi) writes.push(firmware(entry.nmi.serviceAddress));
    }
  }
  const transfer = (fn: MachineFunction, block: MachineBlock, i: MachineInstruction): void => {
    const label = storedTransferLabel(i);
    if (
      label !== undefined &&
      (functions.has(label) || fn.blocks.some((block) => block.label === label))
    )
      return;
    if (
      i.opcode === "jmp" &&
      i.mode === "indirect" &&
      block.indirectTargets?.length &&
      block.indirectTargets.every((t) => functions.has(t))
    )
      return;
    if (i.opcode === "jsr" || sourceOwner(program, fn, charge)?.entryKind !== "interrupt")
      hasCalls = true;
    const address =
      i.mode === "absolute" && i.operand?.kind === "absolute" ? i.operand.value : undefined;
    if (address !== undefined) {
      writes.push(firmware(address));
      return;
    }
    const targets =
      i.opcode === "jmp"
        ? capturedLinkTargets(program, fn, i, writers, footprints, charge)
        : undefined;
    if (targets === undefined) writes.push(unrestricted());
    else for (const target of targets) writes.push(firmware(target));
  };
  for (const fn of [program.startup, ...program.functions])
    for (const block of fn.blocks) {
      if (!charge(1 + block.instructions.length))
        return { writes: [undefined], hasCalls: true, mayTerminate: true };
      for (const i of block.instructions)
        if (i.opcode === "jsr" || i.opcode === "jmp") transfer(fn, block, i);
      const end = block.terminator;
      const targets =
        end.kind === "branch"
          ? [end.target, end.fallthrough]
          : end.kind === "long-branch"
            ? [end.jump.target, end.fallthrough]
            : "target" in end
              ? [end.target]
              : [];
      if (targets.some((t) => !labels.has(t))) writes.push(unrestricted());
    }
  return { writes, hasCalls, mayTerminate };
}

/** Any unknown external write or overlapping finite footprint denies a byte fact. */
export function externalStoredByte(writes: ExternalStoredWrites, byte: number): boolean {
  // This consumer proves RAM readback only. A missing MMIO entry must never
  // become a proof that a firmware routine preserves a device or CPU port.
  if (byte < 2 || (byte >= 0xd000 && byte <= 0xdfff)) return true;
  return writes.writes.some(
    (ranges) =>
      ranges === undefined || ranges.some((r) => byte >= r.start && byte < r.start + r.length),
  );
}
