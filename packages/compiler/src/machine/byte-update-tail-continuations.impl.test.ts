import { describe, expect, it } from "vitest";
import { NMOS_6510 } from "../target/nmos6510.js";
import { continuationsIgnoreState } from "./byte-update-continuations.js";
import { BYTE_WINDOW_CHANGED, machineCost, machineInstruction } from "./lower-control.js";
import type { MachineFunction, MachineInstruction, MachineTerminator } from "./machine-types.js";

/** Give each fixture an actual entry and a return, without mocking the state walk. */
function body(id: string, ...instructions: readonly MachineInstruction[]): MachineFunction {
  return { id, blocks: [{ label: `${id}.entry`, instructions, terminator: { kind: "return" } }] };
}

const killsX = machineInstruction(NMOS_6510, "ldx", "immediate", {
  kind: "immediate",
  value: 0,
});
const readsX = machineInstruction(NMOS_6510, "txa", "implied", null);
const call = (label: string) =>
  machineInstruction(NMOS_6510, "jsr", "absolute", { kind: "label", label });

/** Replace only the structured transfer of a fixture body. */
function tail(id: string, target: string, fallthrough = false): MachineFunction {
  const terminator: MachineTerminator = fallthrough
    ? { kind: "fallthrough", target }
    : { kind: "jump", opcode: "jmp", target, cost: machineCost(NMOS_6510, "jmp", "absolute") };
  return { id, blocks: [{ label: `${id}.entry`, instructions: [], terminator }] };
}

/** Start just before the tail; the ordinary caller is where its callee must return. */
function check(first: MachineFunction, others: readonly MachineFunction[]) {
  return continuationsIgnoreState(
    { startup: body("startup", call(first.id), killsX), functions: [first, ...others] },
    [{ block: first.blocks[0]!, index: 0, changed: BYTE_WINDOW_CHANGED.x }],
  );
}

describe("state continuations through whole-entry tails", () => {
  it.each([false, true])(
    "should follow a tail and return to its caller, fallthrough=%s",
    (fall) => {
      expect(check(tail("first", "last.entry", fall), [body("last")])).toBe(true);
    },
  );

  it("should inherit the original return position through two tails", () => {
    expect(check(tail("first", "middle"), [tail("middle", "last.entry", true), body("last")])).toBe(
      true,
    );
  });

  it.each([false, true])("should admit an ordinary entry back edge, fallthrough=%s", (fall) => {
    const first = tail("first", "first.entry", fall);
    const loop = {
      ...first,
      blocks: [{ ...first.blocks[0]!, instructions: [killsX] }],
    };
    const startup = body("startup", call("first"), killsX);
    expect(
      continuationsIgnoreState({ startup, functions: [loop] }, [
        { block: startup.blocks[0]!, index: 0, changed: BYTE_WINDOW_CHANGED.x },
      ]),
    ).toBe(true);
  });

  it("should refuse when the original caller reads X after the tail callee returns", () => {
    const first = tail("first", "last");
    const startup = body("startup", call("first"), readsX);
    expect(
      continuationsIgnoreState({ startup, functions: [first, body("last")] }, [
        { block: startup.blocks[0]!, index: 0, changed: BYTE_WINDOW_CHANGED.x },
      ]),
    ).toBe(false);
  });

  it("should refuse when the tail callee reads X before replacing it", () => {
    expect(check(tail("first", "last"), [body("last", readsX)])).toBe(false);
  });

  it("should reuse entry proofs through 24 shared levels with two incoming tails each", () => {
    let scans = 0;
    const last = body("last", killsX);
    const leaf: MachineFunction = {
      ...last,
      blocks: [
        {
          ...last.blocks[0]!,
          // Count whole-program caller scans without depending on wall-clock timing.
          get terminator(): MachineTerminator {
            if (++scans >= 128) throw new Error("Shared tail callers were rescanned");
            return last.blocks[0]!.terminator;
          },
        },
      ],
    };
    const functions: MachineFunction[] = [leaf];
    let target = "last";
    for (let depth = 0; depth < 24; depth += 1) {
      const id = `shared-${depth}`;
      functions.push({
        id,
        blocks: [
          {
            label: `${id}.entry`,
            instructions: [],
            terminator: {
              kind: "branch",
              opcode: "bne",
              target: `${id}.left.entry`,
              fallthrough: `${id}.right.entry`,
              uses: { registers: [], flags: ["z"] },
              cost: machineCost(NMOS_6510, "bne", "relative"),
            },
          },
          tail(`${id}.left`, target).blocks[0]!,
          tail(`${id}.right`, target).blocks[0]!,
        ],
      });
      target = id;
    }
    const root = tail("startup", target, true);
    const startup = {
      ...root,
      blocks: [{ ...root.blocks[0]!, instructions: [call("last")] }],
    };
    expect(
      continuationsIgnoreState(
        { startup, functions },
        [{ block: startup.blocks[0]!, index: 0, changed: BYTE_WINDOW_CHANGED.x }],
        { programExit: true },
      ),
    ).toBe(true);
    expect(scans).toBeLessThan(128);
  });

  it("should still inspect a second ordinary caller after a tail callee returns", () => {
    expect(check(tail("first", "last"), [body("last"), body("second", call("last"), readsX)])).toBe(
      false,
    );
  });

  it("should refuse a transfer into the interior of a body", () => {
    const last = body("last");
    const interior: MachineFunction = {
      ...last,
      blocks: [
        ...last.blocks,
        { label: "inside", instructions: [killsX], terminator: { kind: "return" } },
      ],
    };
    expect(check(tail("first", "inside"), [interior])).toBe(false);
  });

  it("should terminate and refuse a cycle of tail callers", () => {
    expect(check(tail("first", "last"), [tail("last", "first")])).toBe(false);
  });

  it("should refuse a tail callee whose address is taken", () => {
    const address = machineInstruction(NMOS_6510, "lda", "immediate", {
      kind: "label",
      label: "last",
      addressByte: "low",
    });
    expect(check(tail("first", "last"), [body("last"), body("address", address)])).toBe(false);
  });

  it("should refuse a tail callee with an indirect caller", () => {
    const indirect: MachineFunction = {
      id: "indirect",
      blocks: [
        {
          label: "indirect.entry",
          instructions: [],
          indirectTargets: ["last"],
          terminator: { kind: "unreachable" },
        },
      ],
    };
    expect(check(tail("first", "last"), [body("last"), indirect])).toBe(false);
  });

  it("should retain the program-exit flag rule through a tail", () => {
    const first = tail("main", "last");
    const last = body("last");
    const startup: MachineFunction = {
      id: "startup",
      blocks: [
        {
          label: "startup.entry",
          instructions: [call("main")],
          terminator: { kind: "fallthrough", target: "startup.restore" },
        },
        {
          label: "startup.restore",
          instructions: [machineInstruction(NMOS_6510, "plp", "implied", null)],
          terminator: { kind: "return" },
        },
      ],
    };
    const program = { startup, functions: [first, last] };
    const starts = [
      { block: first.blocks[0]!, index: 0, changed: BYTE_WINDOW_CHANGED.x | BYTE_WINDOW_CHANGED.c },
    ];
    expect(continuationsIgnoreState(program, starts, { programExit: true })).toBe(true);
    expect(continuationsIgnoreState(program, starts)).toBe(false);
  });

  it("should follow startup's tail through main only to the actual restoration", () => {
    const main = tail("main", "last", true);
    const last = tail("last", "startup.restore");
    const startup: MachineFunction = {
      id: "startup",
      blocks: [
        {
          label: "startup.entry",
          instructions: [],
          terminator: { kind: "fallthrough", target: "main.entry" },
        },
        {
          label: "startup.restore",
          instructions: [machineInstruction(NMOS_6510, "plp", "implied", null)],
          terminator: { kind: "return" },
        },
      ],
    };
    const starts = [
      { block: main.blocks[0]!, index: 0, changed: BYTE_WINDOW_CHANGED.x | BYTE_WINDOW_CHANGED.c },
    ];
    expect(
      continuationsIgnoreState({ startup, functions: [main, last] }, starts, { programExit: true }),
    ).toBe(true);
    expect(
      continuationsIgnoreState({ startup, functions: [main, body("last")] }, starts, {
        programExit: true,
      }),
    ).toBe(false);
    expect(
      continuationsIgnoreState(
        { startup, functions: [main, tail("last", "startup.entry")] },
        starts,
        { programExit: true },
      ),
    ).toBe(false);
  });
});
