import { isDeepStrictEqual } from "node:util";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { bindingLabel, machineCost, machineInstruction, machineState } from "./lower-control.js";
import { actorEnemyCapture, actorPublicationShape } from "./actor-publication-shape.js";
import type { ActorPublicationShape } from "./actor-publication-shape.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineMemoryEffect,
  MachineObserverOrigin,
} from "./machine-types.js";
import type { SourceSpan } from "../project/types.js";
import type { LoadOperation, PlatformOperation, SemanticFunction } from "../semantic/operations.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import type { StorageInventory } from "../storage/storage-types.js";
import type { TargetProfile } from "../target/profile.js";

/**
 * How the publication body obtains its plain inputs.
 *
 * `source-order` reads every input where the source evaluates it: the enemy
 * coordinate is copied to its private home before the first VIC store, and
 * the animation frame is read again for the second pointer. `direct-reads`
 * reads each input where it is used and forms the second pointer from the
 * first. Both write the same device registers in the same order; they differ
 * only in when ordinary RAM is read, which no other code can observe in a
 * closed mainline program.
 */
export type ActorPublicationForm =
  | { readonly kind: "source-order"; readonly capture: string }
  | { readonly kind: "direct-reads" };

/** Lower the complete proved fixed-slot body, preserving the original source-block owner. */
export function lowerActorPublication(
  shape: ActorPublicationShape,
  fn: MachineFunction,
  profile: TargetProfile,
  capture: string,
): MachineFunction | undefined {
  const [entry] = fn.blocks;
  if (
    fn.blocks.length !== 1 ||
    entry?.label !== shape.block.id ||
    entry.terminator.kind !== "return" ||
    fn.executionContext?.domain !== "main" ||
    fn.executionContext.activationRoot !== undefined ||
    fn.observerBlocks === undefined ||
    (fn.stackBytes ?? 0) !== 0
  )
    return;

  const blocks = actorPublicationBlocks(shape, profile, { kind: "source-order", capture });
  return Object.freeze({
    ...fn,
    blocks,
    observerBlocks: Object.freeze([
      [shape.block, Object.freeze(blocks.map(({ label }) => label))] as const,
    ]),
  });
}

/**
 * Replace the source-order publication body with its direct-read form.
 *
 * Only a body that still has exactly the source-order instructions is
 * replaced, so a body that an earlier rewrite changed is never reinterpreted.
 * The block labels stay the same, which keeps the observer mapping valid.
 * Returns `undefined` when the program has no such body.
 *
 * @example
 * const functions = publishWithDirectReads(lowered, program, publication, inventory, profile);
 * if (functions !== undefined) offerCandidate(functions);
 */
export function publishWithDirectReads(
  functions: readonly MachineFunction[],
  program: WholeProgram,
  publication: SemanticFunction | undefined,
  inventory: StorageInventory,
  profile: TargetProfile,
): readonly MachineFunction[] | undefined {
  if (publication === undefined) return;
  const shape = actorPublicationShape(program, publication);
  const capture = shape === undefined ? undefined : actorEnemyCapture(shape, inventory);
  if (shape === undefined || capture === undefined) return;
  const sourceOrder = actorPublicationBlocks(shape, profile, {
    kind: "source-order",
    capture: capture.id,
  });
  const matches = functions.flatMap((fn, index) =>
    fn.sourceFunction === publication.id && isDeepStrictEqual(fn.blocks, sourceOrder)
      ? [index]
      : [],
  );
  if (matches.length !== 1) return;
  const [index] = matches;
  const replaced = [...functions];
  replaced[index!] = Object.freeze({
    ...functions[index!]!,
    blocks: actorPublicationBlocks(shape, profile, { kind: "direct-reads" }),
  });
  return Object.freeze(replaced);
}

/** Rebuild the small symbolic body from checked facts for lowering and placed verification. */
export function actorPublicationBlocks(
  shape: ActorPublicationShape,
  profile: TargetProfile,
  form: ActorPublicationForm,
): readonly [MachineBlock, MachineBlock, MachineBlock] {
  const { machine, cpu } = profile;
  const [player, feet, enemy, phase] = shape.inputs;
  const [playerPosition, enemyPosition, firstPointer, nextPointer] = shape.outputs;
  const plain = (opcode: string, source: SourceSpan) =>
    machineInstruction(cpu, opcode, opcode === "asl" ? "accumulator" : "implied", null, [], source);
  const imm = (opcode: string, value: number, source: SourceSpan) =>
    machineInstruction(cpu, opcode, "immediate", { kind: "immediate", value }, [], source);
  const observe = (
    instruction: MachineInstruction,
    origin: MachineObserverOrigin,
  ): MachineInstruction =>
    Object.freeze({ ...instruction, observerOrigins: Object.freeze([Object.freeze(origin)]) });
  const read = (opcode: "lda" | "ldx" | "adc", operation: LoadOperation) => {
    const label = bindingLabel("global", operation.place.root);
    const zeroPage = shape.zeroPageInputs.has(bindingIdentityKey(operation.place.root));
    return observe(
      machineInstruction(
        cpu,
        opcode,
        zeroPage ? "zero-page" : "absolute",
        { kind: "label", label },
        [
          {
            kind: "read",
            address: { kind: "symbolic", label },
            width: 1,
            volatile: false,
            order: 0,
          },
        ],
        operation.span,
      ),
      {
        kind: "typed",
        operation,
        recipe: "typed-fixed",
        byte: 0,
        position: 0,
        length: 1,
        place: operation.place,
      },
    );
  };
  /** One absolute device access; no NMOS indexing or read-modify-write bus cycles. */
  const device = (
    operation: PlatformOperation,
    opcode: "lda" | "sta" | "sty",
    port: number,
    position: number,
    length = 4,
  ) => {
    const address = { kind: "absolute", value: port } as const;
    const effect: MachineMemoryEffect = {
      kind: opcode === "lda" ? "read" : "write",
      address,
      width: 1,
      volatile: true,
      order: position,
    };
    return observe(machineInstruction(cpu, opcode, "absolute", address, [effect], operation.span), {
      kind: "platform",
      operation,
      recipe: "platform",
      variant: null,
      byte: null,
      position,
      length,
    });
  };
  const shifts = (span: SourceSpan) => [plain("asl", span), plain("asl", span), plain("asl", span)];
  const x = machine.spritePositionBase;
  const high = machine.spriteXHigh;
  const pointer = machine.spritePointerBase;
  const entry = shape.block.id;
  const set = `${entry}.boolean.actor-high-set`;
  const commit = `${entry}.boolean.actor-high-commit`;
  const ySpan = feet.span;
  const xSpan = player.span;
  const enemySpan = enemy.span;
  const useCapture = (opcode: "sta" | "lda", capture: string) => {
    const capturedEnemy = { kind: "storage", requestId: capture } as const;
    return machineInstruction(
      cpu,
      opcode,
      "storage",
      capturedEnemy,
      [
        {
          kind: opcode === "sta" ? "write" : "read",
          address: capturedEnemy,
          width: 1,
          volatile: false,
          order: 0,
        },
      ],
      enemySpan,
    );
  };
  const height = [
    ...shifts(ySpan),
    plain("clc", ySpan),
    imm("adc", 29, ySpan),
    plain("tay", ySpan),
  ];
  const playerTail = [plain("clc", xSpan), imm("adc", 3, xSpan), ...shifts(xSpan)];
  // The source-order form holds the player column in X while it computes the
  // height, and parks the enemy column before the first VIC store.
  const coordinates =
    form.kind === "source-order"
      ? [
          read("ldx", player),
          read("lda", feet),
          ...height,
          read("lda", enemy),
          useCapture("sta", form.capture),
          plain("txa", xSpan),
          ...playerTail,
        ]
      : [read("lda", feet), ...height, read("lda", player), ...playerTail];
  const enemyColumn =
    form.kind === "source-order" ? useCapture("lda", form.capture) : read("lda", enemy);
  const blockOperand = machineInstruction(
    cpu,
    form.kind === "source-order" ? "ldx" : "lda",
    "immediate",
    {
      kind: "label",
      label: bindingLabel("global", shape.address.place.root),
      transform: "vic-sprite-block",
    },
    [],
    shape.selector.span,
  );
  // On entry to the commit block carry is clear on both paths.
  const pointers =
    form.kind === "source-order"
      ? [
          blockOperand,
          plain("txa", phase.span),
          read("adc", phase),
          device(firstPointer, "sta", pointer, 0, 1),
          // Compute the second base without inheriting the first sum's carry.
          // All four art blocks must fit in the VIC bank, so base+2 cannot wrap.
          plain("txa", nextPointer.span),
          plain("clc", nextPointer.span),
          imm("adc", 2, nextPointer.span),
          read("adc", shape.nextPhase),
          device(nextPointer, "sta", pointer + 1, 0, 1),
        ]
      : [
          blockOperand,
          read("adc", phase),
          device(firstPointer, "sta", pointer, 0, 1),
          // Byte addition wraps, so (block + frame) + 2 equals block + 2 + frame
          // for every frame. The first sum can carry out, hence the CLC.
          plain("clc", nextPointer.span),
          imm("adc", 2, nextPointer.span),
          device(nextPointer, "sta", pointer + 1, 0, 1),
        ];

  // The byte addition before the shifts may wrap at 256, which cannot change
  // bit 8 of the result. The third ASL delivers precisely that bit in carry.
  const blocks: [MachineBlock, MachineBlock, MachineBlock] = [
    {
      label: entry,
      instructions: [
        ...coordinates,
        device(playerPosition, "sta", x, 0),
        device(playerPosition, "sty", x + 1, 1),
        device(playerPosition, "lda", high, 2),
        imm("and", 0xfe, playerPosition.span),
        imm("adc", 0, playerPosition.span),
        device(playerPosition, "sta", high, 3),
        // After masking bit zero, adding at most one cannot carry out.
        enemyColumn,
        imm("adc", 3, enemySpan),
        ...shifts(enemySpan),
        device(enemyPosition, "sta", x + 2, 0),
        imm("lda", shape.enemyY, enemyPosition.span),
        device(enemyPosition, "sta", x + 3, 1),
        device(enemyPosition, "lda", high, 2),
        imm("and", 0xfd, enemyPosition.span),
      ],
      terminator: {
        kind: "branch",
        opcode: "bcc",
        target: commit,
        fallthrough: set,
        uses: machineState([], ["c"]),
        cost: machineCost(cpu, "bcc", "relative"),
      },
    },
    {
      label: set,
      // Here C=1 and bit one is clear. ADC adds two without carrying out.
      instructions: [imm("adc", 1, enemyPosition.span)],
      terminator: { kind: "fallthrough", target: commit },
    },
    {
      label: commit,
      instructions: [device(enemyPosition, "sta", high, 3), ...pointers],
      terminator: { kind: "return", opcode: "rts", cost: machineCost(cpu, "rts", "implied") },
    },
  ];
  for (const block of blocks) {
    Object.freeze(block.instructions);
    Object.freeze(block.terminator);
    Object.freeze(block);
  }
  return Object.freeze(blocks);
}
