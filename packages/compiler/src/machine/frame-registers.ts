import { inputGuardShape } from "./input-guard-shape.js";
import {
  BYTE_WINDOW_CHANGED,
  machineCost,
  machineInstruction,
  machineState,
} from "./lower-control.js";
import { supportTrueLabel } from "./lower-input-guard-delivery.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
  MachineSourceFacts,
  MachineTerminator,
} from "./machine-types.js";
import { reachablePredecessors, registerObligationsClose } from "./register-carries.js";
import type { RegisterStart, YCarry } from "./register-carries.js";
import { plainImmediate, repeatedLoads, tightenReturns } from "./block-tightening.js";
import type { StorageInventory } from "../storage/storage-types.js";
import type { CpuFacts } from "../target/nmos6510.js";

/** Rewritten bodies plus the obligations that must hold again after placement. */
export interface FrameRegisterResult {
  /** Complete function list with every rewritten body in place. */
  readonly functions: readonly MachineFunction[];
  /** Points from which every remaining register or flag difference must die. */
  readonly starts: readonly RegisterStart[];
  /** Y lifetimes that replace private homes. */
  readonly carries: readonly YCarry[];
}

const Y = BYTE_WINDOW_CHANGED.y;

/** Return the private request of a direct symbolic one-byte home access. */
function storageHome(instruction: MachineInstruction | undefined, opcode: string) {
  const operand = instruction?.operand;
  return instruction?.opcode === opcode &&
    instruction.mode === "storage" &&
    operand?.kind === "storage" &&
    operand.addressByte === undefined &&
    (operand.offset ?? 0) === 0 &&
    instruction.memory.length === 0 &&
    instruction.observerOrigins === undefined
    ? operand.requestId
    : undefined;
}

/** Count every symbolic mention of a private request anywhere in the program. */
function storageReferences(bodies: readonly MachineFunction[], requestId: string) {
  return bodies.flatMap(({ blocks }) =>
    blocks.flatMap(({ instructions }) =>
      instructions.filter(
        ({ operand }) => operand?.kind === "storage" && operand.requestId === requestId,
      ),
    ),
  );
}

/** Whether the inventory row is a one-byte private local of this function. */
function privateByte(inventory: StorageInventory, requestId: string, owner: MachineFunction) {
  const request = inventory.requests.find(({ id }) => id === requestId);
  return (
    request !== undefined &&
    request.owner === owner.sourceFunction &&
    request.storageClass === "local" &&
    request.bytes === 1 &&
    request.persistent !== true
  );
}

const jump = (cpu: CpuFacts, target: string): MachineTerminator => ({
  kind: "jump",
  opcode: "jmp",
  target,
  cost: machineCost(cpu, "jmp", "absolute"),
});

const branch = (cpu: CpuFacts, opcode: "bne", target: string, fallthrough: string) =>
  Object.freeze({
    kind: "branch" as const,
    opcode,
    target,
    fallthrough,
    uses: machineState([], ["z"]),
    cost: machineCost(cpu, opcode, "relative"),
  });

/**
 * Keep a private count-down byte in Y. The source loop sets a positive
 * constant, tests `0 < n` before each iteration, and subtracts one at the end
 * of the body. Its first test is known to pass, so control enters the body
 * directly; `DEY; BNE` performs the decrement and the remaining tests.
 */
function countdownInY(
  fn: MachineFunction,
  bodies: readonly MachineFunction[],
  inventory: StorageInventory,
  cpu: CpuFacts,
) {
  const blocks = new Map(fn.blocks.map((block) => [block.label, block]));
  for (const init of fn.blocks) {
    const [start, save] = init.instructions.slice(-2);
    const counter = storageHome(save, "sta");
    const header = init.terminator.kind === "jump" ? blocks.get(init.terminator.target) : undefined;
    if (
      counter === undefined ||
      !plainImmediate(start, "lda") ||
      start?.operand?.kind !== "immediate" ||
      start.operand.value < 1 ||
      start.operand.value > 255 ||
      header === undefined ||
      header === fn.blocks[0] ||
      header.instructions.length !== 2 ||
      !plainImmediate(header.instructions[0], "lda", 0) ||
      storageHome(header.instructions[1], "cmp") !== counter ||
      header.terminator.kind !== "branch" ||
      header.terminator.opcode !== "bcc"
    )
      continue;
    const { target: body, fallthrough: exit } = header.terminator;
    const latch = fn.blocks.find(
      (block) =>
        block.terminator.kind === "jump" &&
        block.terminator.target === header.label &&
        block !== init,
    );
    const [load, set, subtract, store] = latch?.instructions ?? [];
    const parents = reachablePredecessors(fn).get(header.label) ?? [];
    if (
      latch === undefined ||
      latch.instructions.length !== 4 ||
      storageHome(load, "lda") !== counter ||
      set?.opcode !== "sec" ||
      !plainImmediate(subtract, "sbc", 1) ||
      storageHome(store, "sta") !== counter ||
      parents.length !== 2 ||
      !parents.includes(init.label) ||
      !parents.includes(latch.label) ||
      body === exit ||
      storageReferences(bodies, counter).length !== 4 ||
      !privateByte(inventory, counter, fn)
    )
      continue;
    const source = start.source;
    const replaced = new Map<string, MachineBlock>([
      [
        init.label,
        Object.freeze({
          ...init,
          instructions: Object.freeze([
            ...init.instructions.slice(0, -2),
            machineInstruction(cpu, "ldy", "immediate", start.operand, [], source),
          ]),
          terminator: jump(cpu, body),
        }),
      ],
      // The source test stays as an unreachable label for its observer mapping.
      [
        header.label,
        Object.freeze({
          ...header,
          instructions: Object.freeze([]),
          terminator: Object.freeze({ kind: "unreachable" as const }),
        }),
      ],
      [
        latch.label,
        Object.freeze({
          ...latch,
          instructions: Object.freeze([
            machineInstruction(cpu, "dey", "implied", null, [], subtract!.source),
          ]),
          terminator: branch(cpu, "bne", body, exit),
        }),
      ],
    ]);
    const { a, n, z, c, v } = BYTE_WINDOW_CHANGED;
    return {
      replaced,
      counter,
      carry: {
        from: { label: init.label, index: init.instructions.length - 1 },
        uses: [{ label: latch.label, index: 0 }],
        ends: [{ label: exit, index: 0 }],
        calls: [],
      } satisfies YCarry,
      starts: [
        { label: body, index: 0, changed: a | n | z | c | v },
        { label: exit, index: 0, changed: a | n | z | c | v | Y },
      ],
    };
  }
}

/**
 * Hold the saved support Boolean and the fire Boolean in Y. Support is
 * built as `LDY #0` ... `INY` across the call, whose body never touches Y,
 * and stored to its original home. Fire is built as `LDY #0; ...; BNE; INY`
 * and read by `TYA` for its test and `STY` for the source assignment.
 */
function guardsInY(
  fn: MachineFunction,
  facts: MachineSourceFacts,
  bodies: readonly MachineFunction[],
  inventory: StorageInventory,
  cpu: CpuFacts,
) {
  const source = facts.inputGuardFunctions?.find(({ id }) => id === fn.sourceFunction);
  const shape = source === undefined ? undefined : inputGuardShape(source);
  if (shape === undefined) return;
  const blocks = new Map(fn.blocks.map((block) => [block.label, block]));
  const entry = blocks.get(shape.entry.id);
  const captured = blocks.get(shape.captureBlock.id);
  const yes = blocks.get(supportTrueLabel(shape));
  const bypass = blocks.get(shape.bypass.id);
  const join = blocks.get(shape.leftGuard.test.id);
  if (
    entry === undefined ||
    entry !== fn.blocks[0] ||
    captured === undefined ||
    yes === undefined ||
    bypass === undefined ||
    join === undefined ||
    entry.instructions.length !== 1 ||
    entry.terminator.kind !== "branch" ||
    entry.terminator.opcode !== "bne" ||
    entry.terminator.target !== bypass.label ||
    entry.terminator.fallthrough !== captured.label ||
    captured.instructions.length !== 8 ||
    captured.instructions[6]?.opcode !== "jsr" ||
    captured.terminator.kind !== "branch" ||
    captured.terminator.opcode !== "bne" ||
    captured.terminator.target !== bypass.label ||
    captured.terminator.fallthrough !== yes.label ||
    yes.instructions.length !== 1 ||
    !plainImmediate(yes.instructions[0], "lda", 1) ||
    yes.terminator.kind !== "branch" ||
    yes.terminator.opcode !== "bne" ||
    yes.terminator.target !== join.label ||
    bypass.instructions.length !== 1 ||
    !plainImmediate(bypass.instructions[0], "lda", 0) ||
    bypass.terminator.kind !== "jump" ||
    bypass.terminator.target !== join.label
  )
    return;
  const [support, sample, fireMask, fireCompare, zero, carry, invert, fireStore, ...rest] =
    join.instructions;
  const fire = storageHome(fireStore, "sta");
  const supportHome = storageHome(support, "sta");
  if (
    supportHome === undefined ||
    fire === undefined ||
    rest.length !== 3 ||
    sample?.opcode !== "lda" ||
    sample.observerOrigins === undefined ||
    fireMask?.opcode !== "and" ||
    fireMask.operand?.kind !== "immediate" ||
    fireMask.operand.value !== 16 ||
    !plainImmediate(fireCompare, "cmp", 1) ||
    !plainImmediate(zero, "lda", 0) ||
    !plainImmediate(carry, "adc", 0) ||
    !plainImmediate(invert, "eor", 1) ||
    join.terminator.kind !== "branch" ||
    !privateByte(inventory, fire, fn)
  )
    return;
  const references = storageReferences(bodies, fire);
  const loads = fn.blocks.flatMap((block) =>
    block.instructions[0] !== undefined && storageHome(block.instructions[0], "lda") === fire
      ? [block]
      : [],
  );
  const test = loads.find(
    (block) =>
      block.instructions.length === 1 &&
      block.terminator.kind === "branch" &&
      (block.terminator.opcode === "bne" || block.terminator.opcode === "beq"),
  );
  const assign = loads.find(
    (block) =>
      block !== test &&
      block.instructions[1]?.opcode === "sta" &&
      block.instructions[1].observerOrigins === undefined &&
      block.instructions[1].mode === "absolute" &&
      block.instructions[1].operand?.kind === "label" &&
      block.instructions[1].operand.label.startsWith("global."),
  );
  if (references.length !== 3 || loads.length !== 2 || test === undefined || assign === undefined)
    return;

  const fireTrue = `${join.label}.boolean.fire.true`;
  const fireNext = `${join.label}.boolean.fire.next`;
  if (blocks.has(fireTrue) || blocks.has(fireNext)) return;
  const ldy0 = (span: MachineInstruction["source"]) =>
    machineInstruction(cpu, "ldy", "immediate", { kind: "immediate", value: 0 }, [], span);
  const replaced = new Map<string, MachineBlock>([
    [
      entry.label,
      Object.freeze({
        ...entry,
        instructions: Object.freeze([ldy0(support!.source), ...entry.instructions]),
        terminator: branch(cpu, "bne", join.label, captured.label),
      }),
    ],
    [
      captured.label,
      Object.freeze({
        ...captured,
        terminator: branch(cpu, "bne", join.label, yes.label),
      }),
    ],
    [
      yes.label,
      Object.freeze({
        ...yes,
        instructions: Object.freeze([
          machineInstruction(cpu, "iny", "implied", null, [], yes.instructions[0]!.source),
        ]),
        terminator: jump(cpu, join.label),
      }),
    ],
    [
      bypass.label,
      Object.freeze({
        ...bypass,
        instructions: Object.freeze([]),
        terminator: Object.freeze({ kind: "unreachable" as const }),
      }),
    ],
    [
      join.label,
      Object.freeze({
        ...join,
        instructions: Object.freeze([
          machineInstruction(
            cpu,
            "sty",
            support!.mode,
            support!.operand,
            support!.memory,
            support!.source,
          ),
          ldy0(fireStore!.source),
          sample,
          fireMask,
        ]),
        terminator: branch(cpu, "bne", fireNext, fireTrue),
      }),
    ],
    [
      test.label,
      Object.freeze({
        ...test,
        instructions: Object.freeze([
          machineInstruction(cpu, "tya", "implied", null, [], test.instructions[0]!.source),
        ]),
      }),
    ],
    [
      assign.label,
      Object.freeze({
        ...assign,
        instructions: Object.freeze([
          machineInstruction(
            cpu,
            "sty",
            assign.instructions[1]!.mode,
            assign.instructions[1]!.operand,
            assign.instructions[1]!.memory,
            assign.instructions[1]!.source,
          ),
          ...assign.instructions.slice(2),
        ]),
      }),
    ],
  ]);
  const added = [
    Object.freeze({
      label: fireTrue,
      instructions: Object.freeze([
        machineInstruction(cpu, "iny", "implied", null, [], fireStore!.source),
      ]),
      terminator: jump(cpu, fireNext),
    }),
    Object.freeze({
      label: fireNext,
      instructions: Object.freeze(rest),
      terminator: join.terminator,
    }),
  ];
  const { a, n, z, c, v } = BYTE_WINDOW_CHANGED;
  return {
    replaced,
    added,
    after: join.label,
    fire,
    carries: [
      {
        from: { label: entry.label, index: 1 },
        uses: [
          { label: yes.label, index: 0 },
          { label: join.label, index: 0 },
        ],
        ends: [{ label: join.label, index: 1 }],
        calls: [{ label: captured.label, index: 6 }],
      },
      {
        from: { label: join.label, index: 2 },
        uses: [
          { label: fireTrue, index: 0 },
          { label: test.label, index: 0 },
          { label: assign.label, index: 0 },
        ],
        ends: [{ label: assign.label, index: 1 }],
        calls: [],
      },
    ] satisfies YCarry[],
    starts: [
      { label: join.label, index: 1, changed: a | n | z | Y },
      { label: fireNext, index: 0, changed: a | n | z | c | v },
      { label: assign.label, index: 1, changed: a | n | z | Y },
    ],
  };
}

/**
 * Keep frame state that never needs memory in Y and drop bytes that cannot
 * affect execution. Every rewrite keeps all source memory and device accesses,
 * their order and their count. The caller must still prove the returned
 * continuations and carries on the final placed program.
 * @param program Symbolic bodies after the compact frame prefix.
 * @param facts Selected source facts, including the saved-input guards.
 * @param inventory Closed private storage requests.
 * @param cpu Selected CPU grid.
 * @returns The rewritten bodies and their proof obligations, or nothing.
 */
export function holdFrameRegisters(
  program: Pick<MachineProgram, "functions" | "startup">,
  facts: MachineSourceFacts,
  inventory: StorageInventory,
  cpu: CpuFacts,
): FrameRegisterResult | undefined {
  const bodies = [...program.functions, program.startup];
  const carries: YCarry[] = [];
  const starts: RegisterStart[] = [];
  const unmaterialized = new Map<string, string[]>();
  let loops = 0;
  let guards = 0;
  const functions = program.functions.map((fn) => {
    const replaced = new Map<string, MachineBlock>();
    let added: readonly MachineBlock[] = [];
    let after: string | undefined;
    if (
      fn.executionContext?.domain === "main" &&
      fn.executionContext.activationRoot === undefined
    ) {
      const loop = countdownInY(fn, bodies, inventory, cpu);
      if (loop !== undefined) {
        loops += 1;
        for (const [label, block] of loop.replaced) replaced.set(label, block);
        carries.push(loop.carry);
        starts.push(...loop.starts);
        unmaterialized.set(fn.id, [...(unmaterialized.get(fn.id) ?? []), loop.counter]);
      }
      const held = guardsInY(fn, facts, bodies, inventory, cpu);
      if (held !== undefined) {
        guards += 1;
        for (const [label, block] of held.replaced) replaced.set(label, block);
        added = held.added;
        after = held.after;
        carries.push(...held.carries);
        starts.push(...held.starts);
        unmaterialized.set(fn.id, [...(unmaterialized.get(fn.id) ?? []), held.fire]);
      }
    }
    const staged = Object.freeze({
      ...fn,
      blocks: Object.freeze(
        fn.blocks.flatMap((block) => {
          const next = replaced.get(block.label) ?? block;
          return block.label === after ? [next, ...added] : [next];
        }),
      ),
    });
    const loads = repeatedLoads(staged);
    for (const label of loads.keys())
      starts.push({ label, index: 0, changed: BYTE_WINDOW_CHANGED.n | BYTE_WINDOW_CHANGED.z });
    const withLoads = Object.freeze({
      ...staged,
      blocks: Object.freeze(staged.blocks.map((block) => loads.get(block.label) ?? block)),
    });
    const withReturns = tightenReturns(withLoads);
    const result = Object.freeze({
      ...withReturns,
      ...(after === undefined
        ? {}
        : {
            observerBlocks: Object.freeze(
              (fn.observerBlocks ?? []).map(([semantic, labels]) =>
                labels.includes(after!)
                  ? ([
                      semantic,
                      Object.freeze(
                        labels.flatMap((label) =>
                          label === after ? [label, ...added.map(({ label }) => label)] : [label],
                        ),
                      ),
                    ] as const)
                  : ([semantic, labels] as const),
              ),
            ),
          }),
    });
    return replaced.size === 0 && loads.size === 0 && withReturns === withLoads ? fn : result;
  });
  if (loops !== 1 || guards !== 1) return;
  const final = Object.freeze(
    functions.map((fn) => {
      const ids = unmaterialized.get(fn.id);
      return ids === undefined
        ? fn
        : Object.freeze({
            ...fn,
            unmaterializedHomes: Object.freeze([...(fn.unmaterializedHomes ?? []), ...ids]),
          });
    }),
  );
  const result = { functions: final, starts, carries };
  return registerObligationsClose({ functions: final, startup: program.startup }, result)
    ? result
    : undefined;
}
