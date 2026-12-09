import { bindingLabel, machineCost, machineInstruction, machineState } from "./lower-control.js";
import type { ActorPublicationShape } from "./actor-publication-shape.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineMemoryEffect,
  MachineObserverOrigin,
} from "./machine-types.js";
import type { SourceSpan } from "../project/types.js";
import type { LoadOperation, PlatformOperation } from "../semantic/operations.js";
import type { TargetProfile } from "../target/profile.js";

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

  const blocks = actorPublicationBlocks(shape, profile, capture);
  return Object.freeze({
    ...fn,
    blocks,
    observerBlocks: Object.freeze([
      [shape.block, Object.freeze(blocks.map(({ label }) => label))] as const,
    ]),
  });
}

/** Rebuild the small symbolic body from checked facts for lowering and placed verification. */
export function actorPublicationBlocks(
  shape: ActorPublicationShape,
  profile: TargetProfile,
  capture: string,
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
    return observe(
      machineInstruction(
        cpu,
        opcode,
        "absolute",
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
  const capturedEnemy = { kind: "storage", requestId: capture } as const;
  const useCapture = (opcode: "sta" | "lda") =>
    machineInstruction(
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

  // The byte addition before the shifts may wrap at 256, which cannot change
  // bit 8 of the result. The third ASL delivers precisely that bit in carry.
  const blocks: [MachineBlock, MachineBlock, MachineBlock] = [
    {
      label: entry,
      instructions: [
        read("ldx", player),
        read("lda", feet),
        ...shifts(ySpan),
        plain("clc", ySpan),
        imm("adc", 29, ySpan),
        plain("tay", ySpan),
        read("lda", enemy),
        useCapture("sta"),
        plain("txa", xSpan),
        plain("clc", xSpan),
        imm("adc", 3, xSpan),
        ...shifts(xSpan),
        device(playerPosition, "sta", x, 0),
        device(playerPosition, "sty", x + 1, 1),
        device(playerPosition, "lda", high, 2),
        imm("and", 0xfe, playerPosition.span),
        imm("adc", 0, playerPosition.span),
        device(playerPosition, "sta", high, 3),
        // After masking bit zero, adding at most one cannot carry out.
        useCapture("lda"),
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
      instructions: [
        device(enemyPosition, "sta", high, 3),
        machineInstruction(
          cpu,
          "ldx",
          "immediate",
          {
            kind: "label",
            label: bindingLabel("global", shape.address.place.root),
            transform: "vic-sprite-block",
          },
          [],
          shape.selector.span,
        ),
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
      ],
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
