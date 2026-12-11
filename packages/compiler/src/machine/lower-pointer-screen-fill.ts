import type { CpuFacts } from "../target/nmos6510.js";
import type { SemanticBlock } from "../semantic/operations.js";
import type { OrderedScreenFill } from "../semantic/ordered-raw-writes.js";
import { plainImmediate } from "./block-tightening.js";
import { machineCost, machineInstruction, machineState } from "./lower-control.js";
import { requestStorage } from "./lower-state.js";
import type { FunctionLoweringState } from "./lower-state.js";
import type { MachineBlock, MachineFunction, MachineTerminator } from "./machine-types.js";

/** Storage identities of the two simultaneously live aligned streams. */
export const SCREEN_FILL_POINTERS = Object.freeze({
  color: "dynamic-memory-pointer:color",
  screen: "dynamic-memory-pointer:screen",
});

/**
 * Emit the full screen clear with two private aligned pointers. X counts the
 * current screen page and Y counts its cells. On wrap, both page bytes advance
 * together before the next pair of volatile stores. The final page stops at
 * Y=232, without advancing either pointer past the last visible page.
 */
export function lowerPointerScreenFillBlock(
  fill: OrderedScreenFill,
  block: SemanticBlock,
  state: FunctionLoweringState,
): readonly MachineBlock[] {
  const { loop } = fill;
  const { cpu } = state.input.profile;
  const source = loop.comparison.span;
  const pointer = (kind: keyof typeof SCREEN_FILL_POINTERS) =>
    requestStorage(
      state,
      SCREEN_FILL_POINTERS[kind],
      "pointer",
      2,
      "zero-page-required",
      fill.writes[0].operation.span,
      `Aligned ${kind} fill pointer`,
    ).id;
  const screen = pointer("screen");
  const color = pointer("color");
  const immediate = (opcode: string, value: number) =>
    machineInstruction(cpu, opcode, "immediate", { kind: "immediate", value }, [], source);
  const implied = (opcode: string) => machineInstruction(cpu, opcode, "implied", null, [], source);
  const use = (opcode: string, requestId: string, offset: number) =>
    machineInstruction(cpu, opcode, "storage", { kind: "storage", requestId, offset }, [], source);
  const store = (requestId: string, write: OrderedScreenFill["writes"][number]) => {
    const address = { kind: "indirect-y" as const, requestId };
    return machineInstruction(
      cpu,
      "sta",
      "indirect-indexed-y",
      address,
      [{ kind: "write", address, width: 1, volatile: true, order: 0 }],
      write.operation.span,
    );
  };
  const jump = (target: string): MachineTerminator => ({
    kind: "jump",
    opcode: "jmp",
    target,
    cost: machineCost(cpu, "jmp", "absolute"),
  });
  const branch = (opcode: string, target: string, fallthrough: string): MachineTerminator => ({
    kind: "branch",
    opcode,
    target,
    fallthrough,
    uses: machineState([], ["z"]),
    cost: machineCost(cpu, opcode, "relative"),
  });
  const body = loop.body.id;
  if (block === loop.header)
    return [
      {
        label: block.id,
        instructions: [
          immediate("ldy", 0),
          use("sty", screen, 0),
          use("sty", color, 0),
          immediate("ldx", fill.writes[0].base >> 8),
          use("stx", screen, 1),
          immediate("lda", fill.writes[1].base >> 8),
          use("sta", color, 1),
        ],
        terminator: jump(body),
      },
    ];
  const low = `${body}.fill.low`;
  const high = `${body}.fill.high`;
  const advance = `${body}.fill.advance`;
  return [
    {
      label: body,
      instructions: [
        immediate("lda", fill.writes[0].value),
        store(screen, fill.writes[0]),
        immediate("lda", fill.writes[1].value),
        store(color, fill.writes[1]),
        implied("iny"),
      ],
      terminator: branch("beq", advance, low),
    },
    {
      label: low,
      instructions: [immediate("cpy", fill.cells & 0xff)],
      terminator: branch("bne", body, high),
    },
    {
      label: high,
      instructions: [immediate("cpx", (fill.writes[0].base + fill.cells) >> 8)],
      terminator: branch("bne", body, loop.exit.id),
    },
    {
      label: advance,
      instructions: [implied("inx"), use("stx", screen, 1), use("inc", color, 1)],
      terminator: jump(body),
    },
  ];
}

/**
 * Enter the existing page advance with both high bytes seeded one page early.
 * The first transfer and later Y wraps then reach the same increment, without
 * allocating another pointer or duplicating the step.
 */
export function shareScreenFillAdvance(
  functions: readonly MachineFunction[],
  fills: readonly OrderedScreenFill[],
  cpu: CpuFacts,
): readonly MachineFunction[] | undefined {
  const [fill] = fills;
  if (fills.length !== 1 || fill?.cells !== 1000) return undefined;
  const {
    loop,
    writes: [screen, color],
  } = fill;
  const [owner, ...other] = functions.filter(
    ({ sourceFunction }) => sourceFunction === loop.function.id,
  );
  const setup = owner?.blocks.find(({ label }) => label === loop.header.id);
  const body = owner?.blocks.find(({ label }) => label === loop.body.id);
  const wrap = body?.terminator;
  if (
    owner === undefined ||
    other.length !== 0 ||
    setup?.instructions.length !== 7 ||
    setup.terminator.kind !== "jump" ||
    setup.terminator.target !== body?.label ||
    wrap?.kind !== "branch" ||
    wrap.opcode !== "beq" ||
    !plainImmediate(setup.instructions[3], "ldx", screen.base >> 8) ||
    !plainImmediate(setup.instructions[5], "lda", color.base >> 8)
  )
    return undefined;
  const advance = owner.blocks.find(({ label }) => label === wrap.target);
  if (advance?.terminator.kind !== "jump" || advance.terminator.target !== body.label)
    return undefined;

  const earlierPage = (opcode: string, base: number) =>
    machineInstruction(
      cpu,
      opcode,
      "immediate",
      { kind: "immediate", value: (base >> 8) - 1 },
      [],
      loop.comparison.span,
    );
  const bootstrap = Object.freeze({
    ...setup,
    instructions: Object.freeze([
      ...setup.instructions.slice(0, 3),
      earlierPage("ldx", screen.base),
      earlierPage("lda", color.base),
      setup.instructions[6]!,
    ]),
    terminator: Object.freeze({ ...setup.terminator, target: advance.label }),
  });
  const drawing = Object.freeze({
    ...owner,
    blocks: Object.freeze(
      owner.blocks.flatMap((block) =>
        block === setup ? [bootstrap, advance] : block === advance ? [] : [block],
      ),
    ),
  });
  return Object.freeze(functions.map((fn) => (fn === owner ? drawing : fn)));
}
