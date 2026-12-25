import { machineCost, machineInstruction } from "../machine/lower-control.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "../machine/machine-types.js";
import { selectTargetProfile } from "../target/profile.js";
import type { C64LayoutResult } from "./c64-layout.js";
import { functionBytes } from "./c64-layout-objects.js";

/** Successful layout used by the independent placement geometry cases. */
export type OrderLayout = Extract<C64LayoutResult, { kind: "complete" }>;

/** Select the real official-instruction C64 profile, not a synthetic CPU. */
export function orderProfile() {
  const found = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (found.kind !== "complete") throw new Error("Missing C64 profile");
  return found.profile;
}

/** Construct one real selected instruction and its real machine-state effects. */
export function orderInstruction(opcode: string, value?: number) {
  return machineInstruction(
    orderProfile().cpu,
    opcode,
    value === undefined ? "implied" : "immediate",
    value === undefined ? null : { kind: "immediate", value },
    [],
  );
}

/** Give a body exact physical block origins without changing its instructions. */
export function orderPlace(fn: MachineFunction, origin: number): MachineFunction {
  let at = origin;
  return {
    ...fn,
    origin,
    blocks: fn.blocks.map((block) => {
      const current = at;
      const end = block.terminator;
      at +=
        block.instructions.reduce((n, i) => n + i.cost.bytes, 0) +
        (end.kind === "fallthrough" || end.kind === "unreachable"
          ? 0
          : end.kind === "branch"
            ? 2
            : end.kind === "long-branch"
              ? 5
              : end.kind === "return"
                ? 1
                : 3);
      return { ...block, origin: current };
    }),
  };
}

/** A branch-free body with a precise width and ordinary binary instructions. */
export function orderQuiet(id: string, bytes: number): MachineFunction {
  const instructions = Array.from({ length: Math.floor((bytes - 1) / 2) }, () =>
    orderInstruction("lda", 0),
  );
  if (bytes % 2 === 0) instructions.push(orderInstruction("tax"));
  return {
    id,
    blocks: [
      {
        label: `${id}.entry`,
        instructions,
        terminator: {
          kind: "return",
          opcode: "rts",
          cost: machineCost(orderProfile().cpu, "rts", "implied"),
        },
      },
    ],
  };
}

/** A real backward branch whose page crossing depends only on the body's origin. */
export function orderHot(id = "hot", long = false): MachineFunction {
  const instructions = Array.from({ length: long ? 89 : 10 }, () => orderInstruction("lda", 0));
  instructions.push(orderInstruction("cmp", 1));
  const uses = { registers: [], flags: ["z"] as const };
  const terminator: MachineBlock["terminator"] = long
    ? {
        kind: "long-branch",
        opcode: "beq",
        uses,
        fallthrough: `${id}.exit`,
        jump: {
          opcode: "jmp",
          target: `${id}.body`,
          cost: machineCost(orderProfile().cpu, "jmp", "absolute"),
        },
        cost: { bytes: 5, minCycles: 3, maxCycles: 5 },
      }
    : {
        kind: "branch",
        opcode: "bne",
        uses,
        target: `${id}.body`,
        fallthrough: `${id}.exit`,
        cost: machineCost(orderProfile().cpu, "bne", "relative"),
      };
  return {
    id,
    blocks: [
      {
        label: `${id}.entry`,
        instructions: [orderInstruction("lda", 0)],
        terminator: { kind: "fallthrough", target: `${id}.body` },
      },
      { label: `${id}.body`, instructions, terminator },
      {
        label: `${id}.exit`,
        instructions: [],
        terminator: {
          kind: "return",
          opcode: "rts",
          cost: machineCost(orderProfile().cpu, "rts", "implied"),
        },
      },
    ],
  };
}

/** Build a contiguous movable run behind an independently fixed startup and main. */
export function orderFixture(
  change: (fn: MachineFunction) => MachineFunction = (fn) => fn,
  start = 0x20d0,
  long = false,
): OrderLayout {
  const startup = orderPlace(
    {
      id: "startup",
      blocks: [
        {
          label: "startup.entry",
          instructions: [orderInstruction("cld")],
          terminator: {
            kind: "jump",
            opcode: "jmp",
            target: "main",
            cost: machineCost(orderProfile().cpu, "jmp", "absolute"),
          },
        },
      ],
    },
    0x080d,
  );
  const main = orderPlace(orderQuiet("main", 3), 0x0811);
  let at = start;
  const functions = [
    main,
    ...[orderQuiet("front", 32), change(orderHot("hot", long)), orderQuiet("quiet", 7)].map(
      (fn) => {
        const placed = orderPlace(fn, at);
        at += functionBytes(placed)!;
        return placed;
      },
    ),
  ];
  const program: MachineProgram = {
    startup,
    functions,
    data: [],
    requiredStorage: [],
    c64Startup: { mainLabel: "main", initializerLabels: [] },
  };
  return {
    kind: "complete",
    program,
    spriteBlocks: [],
    loadRange: { start: 0x080d, end: at - 1 },
    placedLoadEnd: at - 1,
    intervals: [
      {
        id: "program.code",
        kind: "code",
        start: 0x080d,
        end: 0x0813,
        bytes: new Array<number>(7).fill(0),
      },
      {
        id: "program.code.1",
        kind: "code",
        start,
        end: at - 1,
        bytes: new Array<number>(at - start).fill(0),
      },
    ],
  };
}

/** Apply an explicit permutation while retaining the original code envelope. */
export function orderPermutation(layout: OrderLayout, ids: readonly string[]): OrderLayout {
  const wanted = new Map(layout.program.functions.map((fn) => [fn.id, fn]));
  let at = Math.min(...ids.map((id) => wanted.get(id)!.origin!));
  const placed = new Map(
    ids.map((id) => {
      const fn = orderPlace(wanted.get(id)!, at);
      at += functionBytes(fn)!;
      return [id, fn];
    }),
  );
  return {
    ...layout,
    program: {
      ...layout.program,
      functions: layout.program.functions.map((fn) => placed.get(fn.id) ?? fn),
    },
  };
}
