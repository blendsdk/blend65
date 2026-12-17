import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SemanticBlock } from "../semantic/operations.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import { directCallSites } from "./call-site-facts.js";
import { bindingLabel, machineSuccessors } from "./lower-control.js";
import type {
  BranchRepairResult,
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
  MachineTerminator,
} from "./machine-types.js";

const INVERSE_BRANCH: Readonly<Record<string, string>> = Object.freeze({
  bcc: "bcs",
  bcs: "bcc",
  beq: "bne",
  bmi: "bpl",
  bne: "beq",
  bpl: "bmi",
  bvc: "bvs",
  bvs: "bvc",
});

/** Return the encoded size of one structured terminator. */
function terminatorBytes(terminator: MachineTerminator): number {
  if (terminator.kind === "fallthrough" || terminator.kind === "unreachable") return 0;
  if (terminator.kind === "long-branch") return 5;
  return terminator.cost?.bytes ?? (terminator.kind === "return" ? 1 : 0);
}

/** Return one block's encoded byte length. */
function blockBytes(block: MachineBlock): number | null {
  const instructionBytes = block.instructions.reduce(
    (sum, instruction) => sum + instruction.cost.bytes,
    0,
  );
  const total = instructionBytes + terminatorBytes(block.terminator);
  return Number.isSafeInteger(total) && total >= 0 ? total : null;
}

/** Identify a direct successor, without inferring reachability through other blocks. */
function directlyReaches(terminator: MachineTerminator, label: string): boolean {
  if (terminator.kind === "jump" || terminator.kind === "fallthrough")
    return terminator.target === label;
  if (terminator.kind === "branch")
    return terminator.target === label || terminator.fallthrough === label;
  if (terminator.kind === "long-branch")
    return terminator.jump.target === label || terminator.fallthrough === label;
  return false;
}

/** Calculate block origins and complete function length. */
function positions(fn: MachineFunction, origin: number) {
  const byLabel = new Map<string, number>();
  let address = origin;
  for (const block of fn.blocks) {
    const bytes = blockBytes(block);
    if (bytes === null || byLabel.has(block.label)) return null;
    byLabel.set(block.label, address);
    address += bytes;
  }
  return Object.freeze({ byLabel, byteLength: address - origin });
}

/** Attach exact origins to an already ordered body without changing any transfer. */
function withBlockOrigins(
  fn: MachineFunction,
  origin: number,
  placed: NonNullable<ReturnType<typeof positions>>,
): BranchRepairResult {
  return Object.freeze({
    kind: "complete",
    function: Object.freeze({
      ...fn,
      origin,
      blocks: Object.freeze(
        fn.blocks.map((block) =>
          Object.freeze({ ...block, origin: placed.byLabel.get(block.label)! }),
        ),
      ),
    }),
    byteLength: placed.byteLength,
  });
}

/**
 * Reassign origins after a local move without scheduling or repairing the blocks again.
 * The caller still needs to check the reach and physical continuation of every transfer.
 * @param fn Body with its final proposed block order and existing function origin.
 * @returns The placed body, or an error for invalid sizes or duplicate labels.
 */
export function placeMachineBlockOrder(fn: MachineFunction): BranchRepairResult {
  const { origin } = fn;
  if (origin === undefined || !Number.isSafeInteger(origin) || origin < 0 || origin > 0xffff)
    return Object.freeze({ kind: "error", reason: "invalid-size" });
  const placed = positions(fn, origin);
  return placed === null
    ? Object.freeze({ kind: "error", reason: "invalid-size" })
    : withBlockOrigins(fn, origin, placed);
}

/** Match one bus-free immediate opcode with no additional observer association. */
function immediateByte(instruction: MachineInstruction | undefined, opcode: string, value: number) {
  return (
    instruction?.opcode === opcode &&
    instruction.mode === "immediate" &&
    instruction.operand?.kind === "immediate" &&
    instruction.operand.value === value &&
    instruction.cost.bytes === 2 &&
    instruction.memory.length === 0 &&
    instruction.observerOrigins === undefined
  );
}

/** Bind one checked byte predicate to its exact placed load and optional compare. */
function placedBytePredicate(
  source: SemanticBlock | undefined,
  block: MachineBlock,
  plainBytes: ReadonlySet<string>,
) {
  if (source?.terminator.kind !== "branch" || source.operations.length !== 3) return;
  const [load, literal, comparison] = source.operations;
  if (
    load?.kind !== "load" ||
    load.place.path.length !== 0 ||
    !plainBytes.has(bindingIdentityKey(load.place.root)) ||
    literal?.kind !== "constant" ||
    typeof literal.value !== "bigint" ||
    literal.value < 0n ||
    literal.value > 255n ||
    comparison?.kind !== "binary" ||
    comparison.left !== load.result ||
    comparison.right !== literal.result ||
    comparison.result !== source.terminator.condition
  )
    return;
  const [read, compare] = block.instructions;
  const label = bindingLabel("global", load.place.root);
  if (
    read?.opcode !== "lda" ||
    read.mode !== "absolute" ||
    read.operand?.kind !== "label" ||
    read.operand.label !== label ||
    (read.operand.offset ?? 0) !== 0 ||
    read.operand.addressByte !== undefined ||
    read.operand.transform !== undefined ||
    read.operand.addressTransform !== undefined ||
    read.observerOrigins !== undefined ||
    read.memory.some(
      ({ kind, volatile, address, width }) =>
        kind !== "read" ||
        volatile ||
        width !== 1 ||
        address.kind !== "symbolic" ||
        address.label !== label ||
        (address.offset ?? 0) !== 0,
    )
  )
    return;
  const value = Number(literal.value);
  if (comparison.operator === "==" && value === 0 && block.instructions.length === 1)
    return { kind: "zero" as const, label, edge: source.terminator };
  if (
    comparison.operator === ">=" &&
    value > 0 &&
    block.instructions.length === 2 &&
    immediateByte(compare, "cmp", value)
  )
    return { kind: "threshold" as const, label, edge: source.terminator };
}

/** Follow only empty source jumps, stopping on effects, values or a repeated label. */
function sourceDestination(blocks: ReadonlyMap<string, SemanticBlock>, label: string) {
  const seen = new Set<string>();
  while (!seen.has(label)) {
    seen.add(label);
    const block = blocks.get(label);
    if (block === undefined || block.operations.length !== 0 || block.terminator.kind !== "jump")
      return block;
    label = block.terminator.target;
  }
}

/**
 * Replace one real three-byte comparison bridge by an ordinary byte return.
 *
 * A sole zero-test edge proves the same private byte is below the positive
 * threshold at the shared tail. The second test's false edge also leaves C
 * clear, so the omitted compare cannot change any state at the caller.
 *
 * @param checked Checked source and closed execution roots.
 * @param placed Independently placed incumbent with intact source-block associations.
 * @param plainBytes Private byte bindings whose access has no asynchronous or raw observer.
 * @returns One equal-width alternate, or the incumbent when any premise is missing.
 */
export function tryPlacedPredicateReturn(
  checked: WholeProgram,
  placed: MachineProgram,
  plainBytes: ReadonlySet<string>,
): MachineProgram {
  const bodies = [...placed.functions, placed.startup];
  const entries = new Map<number, number>();
  for (const body of bodies)
    for (const { origin } of body.blocks)
      if (origin !== undefined) entries.set(origin, (entries.get(origin) ?? 0) + 1);
  for (const fn of placed.functions) {
    if (
      fn.sourceFunction === undefined ||
      fn.executionContext?.domain !== "main" ||
      fn.executionContext.activationRoot !== undefined ||
      fn.observerBodies !== undefined ||
      fn.observerBlocks === undefined ||
      !fn.blocks.some(({ label }) => label.includes(".fallthrough.")) ||
      directCallSites(bodies, fn) === null
    )
      continue;
    const source = checked.semantic.functions.find(({ id }) => id === fn.sourceFunction);
    if (source?.result.kind !== "scalar" || source.result.name !== "byte") continue;
    const sources = new Map(source.blocks.map((block) => [block.id, block]));
    const blocks = new Map(fn.blocks.map((block) => [block.label, block]));
    const sourceOf = (block: MachineBlock) =>
      sources.get(fn.observerBlocks?.find(([, [label]]) => label === block.label)?.[0].id ?? "");
    const soleIncoming = (target: MachineBlock) => {
      const predecessors = fn.blocks.filter((block) =>
        machineSuccessors(block).includes(target.label),
      );
      if (predecessors.length === 1) return predecessors[0];
    };
    for (const bridge of fn.blocks) {
      const jump = bridge.terminator;
      if (
        bridge.origin === undefined ||
        bridge.instructions.length !== 0 ||
        jump.kind !== "jump" ||
        jump.cost.bytes !== 3 ||
        jump.continuation ||
        entries.get(bridge.origin) !== 1 ||
        entries.has(bridge.origin + 1) ||
        entries.has(bridge.origin + 2)
      )
        continue;
      const middle = soleIncoming(bridge);
      if (
        middle?.terminator.kind !== "branch" ||
        middle.terminator.opcode !== "bcs" ||
        middle.terminator.fallthrough !== bridge.label ||
        middle.terminator.target === bridge.label ||
        middle.origin === undefined ||
        entries.get(middle.origin) !== 1 ||
        middle.origin + (blockBytes(middle) ?? 0) !== bridge.origin ||
        !fn.observerBlocks.some(
          ([, labels]) => labels[0] === middle.label && labels[1] === bridge.label,
        )
      )
        continue;
      const guard = soleIncoming(middle);
      const tail = blocks.get(jump.target);
      if (
        guard?.terminator.kind !== "branch" ||
        guard.terminator.opcode !== "beq" ||
        guard.terminator.target !== middle.label ||
        guard.terminator.fallthrough === middle.label ||
        tail?.terminator.kind !== "branch" ||
        tail.terminator.opcode !== "bcs" ||
        fn.blocks[0] === middle
      )
        continue;
      const first = placedBytePredicate(sourceOf(guard), guard, plainBytes);
      const second = placedBytePredicate(sourceOf(middle), middle, plainBytes);
      const last = placedBytePredicate(sourceOf(tail), tail, plainBytes);
      if (
        first?.kind !== "zero" ||
        second?.kind !== "threshold" ||
        last?.kind !== "threshold" ||
        first.label !== last.label ||
        first.edge.whenTrue !== sourceOf(middle)?.id ||
        sourceDestination(sources, second.edge.whenFalse) !== sourceOf(tail)
      )
        continue;
      const returned = sourceDestination(sources, last.edge.whenFalse);
      const result = returned?.operations[0];
      const terminal = blocks.get(tail.terminator.fallthrough);
      if (
        returned?.terminator.kind !== "return" ||
        returned.operations.length !== 1 ||
        result?.kind !== "constant" ||
        result.result !== returned.terminator.value ||
        typeof result.value !== "bigint" ||
        result.value < 0n ||
        result.value > 255n ||
        terminal?.terminator.kind !== "return" ||
        terminal.terminator.opcode !== "rts" ||
        terminal.instructions.length !== 1 ||
        !immediateByte(terminal.instructions[0], "lda", Number(result.value)) ||
        blockBytes(terminal) !== 3
      )
        continue;
      const replacement: MachineBlock = Object.freeze({
        ...bridge,
        instructions: Object.freeze([
          Object.freeze({ ...terminal.instructions[0]!, source: result.span }),
        ]),
        terminator: terminal.terminator,
      });
      const candidate = Object.freeze({
        ...fn,
        blocks: Object.freeze(fn.blocks.map((block) => (block === bridge ? replacement : block))),
      });
      return Object.freeze({
        ...placed,
        functions: Object.freeze(placed.functions.map((body) => (body === fn ? candidate : body))),
      });
    }
  }
  return placed;
}

/**
 * Preserve the explicit false-arm fallthrough of the one-slot NMI join. Both
 * arms have already consumed the slot; keeping the true jump instead of
 * stealing the join preserves the budget of the taken false branch.
 */
function nmiJoinFollowsQueuedArm(
  fn: MachineFunction,
  before: MachineBlock,
  target: string,
  pending: readonly string[],
  byLabel: ReadonlyMap<string, MachineBlock>,
): boolean {
  const entry = fn.blocks[0]?.terminator;
  if (
    fn.nmiPublicationEntry !== true ||
    fn.nmiEntryStackBytes !== 4 ||
    fn.blocks.length !== 4 ||
    entry?.kind !== "branch" ||
    entry.opcode !== "beq" ||
    entry.fallthrough !== before.label ||
    pending.length !== 1 ||
    pending[0] !== entry.target
  )
    return false;
  const arm = byLabel.get(entry.target);
  return (
    before.instructions.length === 2 &&
    before.instructions[0]?.opcode === "pla" &&
    before.instructions[1]?.opcode === "sta" &&
    arm?.instructions.length === 2 &&
    arm.instructions[0]?.opcode === "sta" &&
    arm.instructions[1]?.opcode === "pla" &&
    arm.terminator.kind === "fallthrough" &&
    arm.terminator.target === target
  );
}

/** Put every declared fallthrough immediately after its source block. */
function orderBlocks(fn: MachineFunction, order: "oldest" | "newest"): MachineFunction | null {
  if (fn.blocks.length === 0) return fn;
  const declared = new Map(fn.blocks.map((block) => [block.label, block] as const));
  if (declared.size !== fn.blocks.length) return null;
  // Equal pure constant returns need one load/RTS, not one copy per source arm.
  // Keep each old label as an empty alias so existing edge and label ownership
  // stays intact. No other state-producing instruction or memory access may be shared.
  const constantReturns = new Map<number, string>();
  for (const block of fn.blocks) {
    const instruction = block.instructions[0];
    if (
      block.terminator.kind !== "return" ||
      block.instructions.length !== 1 ||
      instruction?.opcode !== "lda" ||
      instruction.mode !== "immediate" ||
      instruction.operand?.kind !== "immediate" ||
      !Number.isInteger(instruction.operand.value) ||
      instruction.operand.value < 0 ||
      instruction.operand.value > 0xff ||
      instruction.memory.length !== 0
    )
      continue;
    const target = constantReturns.get(instruction.operand.value);
    if (target === undefined) {
      constantReturns.set(instruction.operand.value, block.label);
    } else {
      declared.set(
        block.label,
        Object.freeze({
          ...block,
          instructions: Object.freeze([]),
          terminator: Object.freeze({ kind: "fallthrough" as const, target }),
        }),
      );
    }
  }
  /** Resolve only instruction-empty internal aliases; cyclic chains stay unchanged. */
  const resolve = (label: string): string => {
    const seen = new Set<string>();
    let current = label;
    while (!seen.has(current)) {
      seen.add(current);
      const block = declared.get(current);
      if (
        block === undefined ||
        block.instructions.length !== 0 ||
        (block.terminator.kind !== "jump" && block.terminator.kind !== "fallthrough") ||
        !declared.has(block.terminator.target)
      )
        return current;
      current = block.terminator.target;
    }
    return label;
  };
  const resolved = new Map(fn.blocks.map(({ label }) => [label, resolve(label)]));
  const targetOf = (label: string): string => resolved.get(label) ?? label;
  // Source ownership is input evidence, not something layout may guess from a label.
  // Validate before filtering so duplicate owners cannot disappear with old aliases.
  const sourceOwners = new Map<string, number>();
  if (fn.observerBlocks !== undefined) {
    if (new Set(fn.observerBlocks.map(([source]) => source)).size !== fn.observerBlocks.length)
      return null;
    for (const [index, [, labels]] of fn.observerBlocks.entries()) {
      if (labels.length === 0) return null;
      for (const label of labels) {
        if (!declared.has(label) || sourceOwners.has(label)) return null;
        sourceOwners.set(label, index);
      }
    }
  }
  // Re-layout can turn an old bridge into a free alias at its destination. Keep
  // that actual label, but retire its interior source association. A source entry
  // and any block which originally carried instructions must remain associated.
  const retired =
    fn.observerBlocks === undefined
      ? undefined
      : new Set(
          fn.blocks
            .filter(
              (block) =>
                block.instructions.length === 0 &&
                block.terminator.kind === "jump" &&
                targetOf(block.label) !== block.label,
            )
            .map((block) => block.label),
        );
  const sourceGroups = fn.observerBlocks?.map(
    ([source, labels]) =>
      [source, labels.filter((label, index) => index === 0 || !retired!.has(label))] as const,
  );
  // Costing keeps even zero-byte aliases: they can still be incoming control
  // edges whose source ownership is needed to authenticate a loop boundary.
  const cycleGroups = fn.cycleBlocks?.map(
    ([source, labels]): readonly [SemanticBlock, string[]] => [source, [...labels]],
  );
  const cycleOwners = new Map(
    cycleGroups?.flatMap(([, labels], index) => labels.map((label) => [label, index] as const)),
  );
  const aliases = new Map<string, MachineBlock[]>();
  const byLabel = new Map<string, MachineBlock>();
  for (const block of declared.values()) {
    const target = targetOf(block.label);
    if (target !== block.label) {
      const group = aliases.get(target) ?? [];
      group.push(block);
      aliases.set(target, group);
      continue;
    }
    const terminator = block.terminator;
    byLabel.set(
      block.label,
      Object.freeze({
        ...block,
        terminator: Object.freeze(
          terminator.kind === "branch"
            ? {
                ...terminator,
                target: targetOf(terminator.target),
                fallthrough: targetOf(terminator.fallthrough),
              }
            : terminator.kind === "jump" || terminator.kind === "fallthrough"
              ? { ...terminator, target: targetOf(terminator.target) }
              : terminator.kind === "long-branch"
                ? {
                    ...terminator,
                    jump: Object.freeze({
                      ...terminator.jump,
                      target: targetOf(terminator.jump.target),
                    }),
                    fallthrough: targetOf(terminator.fallthrough),
                  }
                : terminator,
        ),
      }),
    );
  }
  const remaining = new Set(byLabel.keys());
  const pending: string[] = [];
  const nextPending = () => (order === "newest" ? pending.pop() : pending.shift());
  const ordered: MachineBlock[] = [];
  let next: string | undefined = targetOf(fn.blocks[0]!.label);
  let bridge = 0;
  const occupiedLabels = new Set(declared.keys());

  const enqueue = (label: string): boolean => {
    if (!byLabel.has(label)) return false;
    if (remaining.has(label) && !pending.includes(label)) pending.push(label);
    return true;
  };
  /** A still-unplaced conditional predecessor should precede its shared return tail. */
  const sharedReturn = (label: string): boolean =>
    byLabel.get(label)?.terminator.kind === "return" &&
    [...remaining].some((pendingLabel) => {
      const terminator = byLabel.get(pendingLabel)!.terminator;
      return (
        (terminator.kind === "branch" || terminator.kind === "long-branch") &&
        directlyReaches(terminator, label)
      );
    });
  /** Preserve every original alias at its target's address, without orphan jump bytes. */
  const appendBlock = (block: MachineBlock): void => {
    const group = aliases.get(block.label) ?? [];
    group.forEach((alias, index) =>
      ordered.push(
        Object.freeze({
          ...alias,
          terminator: Object.freeze({
            kind: "fallthrough" as const,
            target: group[index + 1]?.label ?? block.label,
          }),
        }),
      ),
    );
    ordered.push(block);
  };

  while (remaining.size > 0) {
    while (next !== undefined && !remaining.has(next)) next = nextPending();
    if (next === undefined) next = [...byLabel.keys()].find((label) => remaining.has(label));
    if (next === undefined) return null;
    const original = byLabel.get(next);
    if (original === undefined) return null;
    remaining.delete(next);
    let block = original;
    let follow: string | undefined;

    if (original.terminator.kind === "branch") {
      const { target, fallthrough } = original.terminator;
      if (!byLabel.has(target) || !byLabel.has(fallthrough)) return null;
      // A successor which also reaches the other arm must precede that shared
      // continuation. Otherwise nested conditions need a bridge back to a label
      // already placed. Inversion keeps exactly the same condition and effects.
      const bothReturn =
        byLabel.get(target)!.terminator.kind === "return" &&
        byLabel.get(fallthrough)!.terminator.kind === "return";
      const targetShared = bothReturn && sharedReturn(target);
      const fallthroughShared = bothReturn && sharedReturn(fallthrough);
      const targetFirst =
        remaining.has(target) &&
        (directlyReaches(byLabel.get(target)!.terminator, fallthrough) ||
          (bothReturn &&
            ((!targetShared && fallthroughShared) ||
              // Two shared tails cannot both follow the remaining predecessor.
              // Place the smaller terminal first, keeping the larger tail last.
              (targetShared &&
                fallthroughShared &&
                blockBytes(byLabel.get(target)!)! < blockBytes(byLabel.get(fallthrough)!)!) ||
              (!targetShared &&
                !fallthroughShared &&
                blockBytes(byLabel.get(target)!)! > blockBytes(byLabel.get(fallthrough)!)!))));
      if (remaining.has(fallthrough) && !targetFirst) {
        follow = fallthrough;
        enqueue(target);
      } else if (remaining.has(target)) {
        const inverse = INVERSE_BRANCH[original.terminator.opcode];
        if (inverse === undefined) return null;
        block = Object.freeze({
          ...original,
          terminator: Object.freeze({
            ...original.terminator,
            opcode: inverse,
            target: fallthrough,
            fallthrough: target,
          }),
        });
        follow = target;
        enqueue(fallthrough);
      } else {
        let bridgeLabel: string;
        do {
          bridgeLabel = `${original.label}.fallthrough.${bridge}`;
          bridge += 1;
        } while (occupiedLabels.has(bridgeLabel));
        occupiedLabels.add(bridgeLabel);
        if (sourceGroups !== undefined) {
          const owner = sourceOwners.get(original.label);
          // The fresh continuation has only its parent's fallthrough as an entry;
          // an unresolved transfer or address reference must not acquire this label.
          if (
            owner === undefined ||
            fn.blocks.some(
              (entry) =>
                directlyReaches(entry.terminator, bridgeLabel) ||
                entry.instructions.some(
                  ({ operand }) => operand?.kind === "label" && operand.label === bridgeLabel,
                ),
            )
          )
            return null;
          const labels = sourceGroups[owner]![1];
          const rank = labels.indexOf(original.label);
          if (rank < 0) return null;
          labels.splice(rank + 1, 0, bridgeLabel);
        }
        const cycleOwner = cycleOwners.get(original.label);
        if (cycleGroups !== undefined && cycleOwner !== undefined) {
          const labels = cycleGroups[cycleOwner]![1];
          labels.splice(labels.indexOf(original.label) + 1, 0, bridgeLabel);
          cycleOwners.set(bridgeLabel, cycleOwner);
        }
        block = Object.freeze({
          ...original,
          terminator: Object.freeze({ ...original.terminator, fallthrough: bridgeLabel }),
        });
        appendBlock(block);
        ordered.push(
          Object.freeze({
            label: bridgeLabel,
            instructions: Object.freeze([]),
            terminator: Object.freeze({
              kind: "jump" as const,
              opcode: "jmp" as const,
              target: fallthrough,
              cost: Object.freeze({ bytes: 3, minCycles: 3, maxCycles: 3 }),
            }),
          }),
        );
        next = nextPending();
        continue;
      }
    } else if (original.terminator.kind === "fallthrough") {
      const target = original.terminator.target;
      if (!byLabel.has(target)) return null;
      if (remaining.has(target)) follow = target;
      else {
        block = Object.freeze({
          ...original,
          terminator: Object.freeze({
            kind: "jump" as const,
            opcode: "jmp" as const,
            target,
            cost: Object.freeze({ bytes: 3, minCycles: 3, maxCycles: 3 }),
          }),
        });
      }
    } else if (original.terminator.kind === "long-branch") {
      if (
        !enqueue(original.terminator.jump.target) ||
        !byLabel.has(original.terminator.fallthrough)
      ) {
        return null;
      }
      if (remaining.has(original.terminator.fallthrough)) follow = original.terminator.fallthrough;
    } else if (original.terminator.kind === "jump" && byLabel.has(original.terminator.target)) {
      const target = original.terminator.target;
      if (
        remaining.has(target) &&
        !nmiJoinFollowsQueuedArm(fn, original, target, pending, byLabel)
      ) {
        // This unconditional edge has no alternative successor. Place its target
        // next and keep the same label/effects without paying for a redundant JMP.
        // Back edges and targets already placed still need their original jump.
        follow = target;
        block = Object.freeze({
          ...original,
          terminator: Object.freeze({ kind: "fallthrough" as const, target }),
        });
      }
    }

    appendBlock(block);
    next = follow ?? nextPending();
  }

  return Object.freeze({
    ...fn,
    blocks: Object.freeze(ordered),
    ...(cycleGroups === undefined
      ? {}
      : {
          cycleBlocks: Object.freeze(
            cycleGroups.map(([source, labels]) =>
              Object.freeze([source, Object.freeze(labels)] as const),
            ),
          ),
        }),
    ...(sourceGroups === undefined
      ? {}
      : {
          observerBlocks: Object.freeze(
            sourceGroups.map(([source, labels]) =>
              Object.freeze([source, Object.freeze(labels)] as const),
            ),
          ),
        }),
  });
}

/**
 * Keep in-range branches and monotonically replace only out-of-range forms.
 * @param fn Structured function in selected block order.
 * @param origin Final function origin.
 * @param order Which deferred branch target to place first when no fallthrough constrains it.
 * @returns Repaired function and exact byte length.
 */
export function repairMachineBranches(
  fn: MachineFunction,
  origin: number,
  order: "oldest" | "newest" = "oldest",
): BranchRepairResult {
  if (!Number.isSafeInteger(origin) || origin < 0 || origin > 0xffff) {
    return Object.freeze({ kind: "error", reason: "invalid-size" });
  }
  const ordered = orderBlocks(fn, order);
  if (ordered === null) return Object.freeze({ kind: "error", reason: "missing-label" });
  let current = ordered;
  for (let round = 0; round <= fn.blocks.length; round += 1) {
    const placed = positions(current, origin);
    if (placed === null) return Object.freeze({ kind: "error", reason: "invalid-size" });
    let changed = false;
    const blocks = current.blocks.map((block) => {
      if (block.terminator.kind !== "branch") return block;
      const blockOrigin = placed.byLabel.get(block.label)!;
      const instructionBytes = block.instructions.reduce(
        (sum, instruction) => sum + instruction.cost.bytes,
        0,
      );
      const target = placed.byLabel.get(block.terminator.target);
      if (target === undefined) return null;
      const displacement = target - (blockOrigin + instructionBytes + 2);
      if (displacement >= -128 && displacement <= 127) return block;
      const inverse = INVERSE_BRANCH[block.terminator.opcode];
      if (inverse === undefined) return null;
      changed = true;
      return Object.freeze({
        ...block,
        terminator: Object.freeze({
          kind: "long-branch" as const,
          opcode: inverse,
          fallthrough: block.terminator.fallthrough,
          jump: Object.freeze({
            opcode: "jmp" as const,
            target: block.terminator.target,
            cost: Object.freeze({ bytes: 3, minCycles: 3, maxCycles: 3 }),
          }),
          uses: block.terminator.uses,
          cost: Object.freeze({ bytes: 5, minCycles: 3, maxCycles: 5 }),
        }),
      });
    });
    if (blocks.some((block) => block === null)) {
      return Object.freeze({ kind: "error", reason: "missing-label" });
    }
    current = Object.freeze({
      ...current,
      blocks: Object.freeze(blocks.filter((block) => block !== null)),
    });
    if (!changed) return withBlockOrigins(current, origin, placed);
  }
  return Object.freeze({ kind: "error", reason: "invalid-size" });
}
