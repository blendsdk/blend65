import { describe, expect, it } from "vitest";
import { protectedWriteFailure } from "../../test-support/observer-fill-proofs.js";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { C64_STARTUP_STATE_ID, startupStateInstruction } from "../layout/startup-status.js";
import { machineInstruction, machineSuccessors } from "../machine/lower-control.js";
import type { MachineBlock, MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { isRestoration, neverRestores } from "./size-observer-dead-restoration.js";
import { PROTECTED_ORDER_REFUSAL } from "./size-observer-protected-writes.js";
import type { FinalObserverInput } from "./size-observers.js";

/** One read of an address known only at run time, which makes the final check compare order. */
const READ = "data[0]=peek(peekw($C110));";
const program = (main: string, rest = "") =>
  `module Game;let data:byte[8];${rest}function main():void{${main}}`;
const ENDLESS = program(`while(true){${READ}}`);
const RETURNING = program(READ);
const STOPS = program(`${READ}stop();`, "function stop():void{while(true){}}");

type Edit = (items: readonly MachineInstruction[]) => readonly MachineInstruction[];

/** The full entry without any save, written out so that no compiler code decides what stays. */
const KEPT: readonly (readonly [opcode: string, value?: number])[] = [
  ["cld"],
  ["ldx", 0x00],
  ["ldy", 0x01],
  ["tya"],
  ["and", 0xf8],
  ["ora", 0x06],
  ["sta", 0x01],
  ["txa"],
  ["ora", 0x07],
  ["sta", 0x00],
  ["lda", 0xdd02],
  ["and", 0xfc],
  ["sta", 0xdd02],
  ["lda", 0x14],
  ["sta", 0xd018],
  ["lda", 0x00],
  ["sta", 0xd015],
  ["sta", 0xd017],
  ["sta", 0xd01b],
  ["sta", 0xd01c],
  ["sta", 0xd01d],
  ["sta", 0xd020],
  ["sta", 0xd021],
];

/** Take exactly those instructions out of an original entry, in that order. */
const withoutSaves: Edit = (items) => {
  const kept: MachineInstruction[] = [];
  for (const item of items) {
    const [opcode, value] = KEPT[kept.length] ?? [];
    const own = item.operand === null || item.operand.kind === "label" ? undefined : item.operand;
    if (
      item.opcode === opcode &&
      (own !== undefined && "value" in own ? own.value : undefined) === value
    )
      kept.push(item);
  }
  expect(kept).toHaveLength(KEPT.length);
  return kept;
};
const without =
  (...opcodes: readonly string[]): Edit =>
  (items) =>
    items.filter(({ opcode }) => !opcodes.includes(opcode));

/** Both builds of a program that still leads into the restoration, as the original always does. */
const withRestoration = (source: string) =>
  effectFixture(source, "size", false, "original", undefined, false, { keepUnreachable: true });

/** The reason the final comparison refuses a candidate, or null when it accepts it. */
function refusal(input: FinalObserverInput): string | null {
  const reads = input.checked.program.semantic.functions.flatMap((fn) =>
    fn.blocks.flatMap(({ operations }) =>
      operations.filter((item) => item.kind === "memory-read" && item.width === 1),
    ),
  );
  expect(reads).toHaveLength(1);
  return protectedWriteFailure(input, new Set(reads))?.reason ?? null;
}

/** Replace the final program of one of the two builds. */
function withProgram(
  input: FinalObserverInput,
  side: "candidate" | "reference",
  change: (program: MachineProgram) => MachineProgram,
): FinalObserverInput {
  const build = input[side];
  if (!("shared" in build)) throw new Error("Expected a complete build");
  const { layout } = build.shared;
  const shared = { ...build.shared, layout: { ...layout, program: change(layout.program) } };
  return { ...input, [side]: { ...build, shared } };
}

/** Edit the straight-line entry of the startup code. */
const editEntry =
  (edit: Edit) =>
  (old: MachineProgram): MachineProgram => {
    const [entry, ...rest] = old.startup.blocks;
    const blocks = [{ ...entry!, instructions: edit(entry!.instructions) }, ...rest];
    return { ...old, startup: { ...old.startup, blocks } };
  };

/** Edit every block of the program's own code. */
const editCode =
  (edit: (block: MachineBlock) => MachineBlock) =>
  (old: MachineProgram): MachineProgram => ({
    ...old,
    functions: old.functions.map((fn) => ({ ...fn, blocks: fn.blocks.map(edit) })),
  });

/** Leave out the restoration, the saves and their memory, as startup does in a real build. */
function shortened(source: string, entry: Edit = withoutSaves): FinalObserverInput {
  const input: FinalObserverInput = withRestoration(source);
  return withProgram(input, "candidate", (old) => {
    // Lowering ends a block that led into the removed restoration like this.
    const cut = editCode((block) =>
      machineSuccessors(block).includes("startup.restore")
        ? { ...block, terminator: { kind: "unreachable" } }
        : block,
    )(old);
    expect(cut.functions).not.toEqual(old.functions);
    const changed = editEntry(entry)(cut);
    const blocks = changed.startup.blocks.filter((block) => !isRestoration(block));
    expect(blocks.length).toBeLessThan(changed.startup.blocks.length);
    if (old.c64Startup === undefined) throw new Error("Expected cooperative startup");
    return {
      ...changed,
      startup: { ...changed.startup, blocks },
      data: old.data.filter(({ id }) => id !== C64_STARTUP_STATE_ID),
      c64Startup: { ...old.c64Startup, restoreRequired: false, omitUnreadSaves: true },
    };
  });
}

const cpuOf = (input: FinalObserverInput) => input.checked.profile.cpu;

/** Insert instructions into the original entry, right after it saved the status. */
const inOriginal = (input: FinalObserverInput, added: readonly MachineInstruction[]) =>
  withProgram(
    input,
    "reference",
    editEntry((items) =>
      items.toSpliced(items.findIndex(({ opcode }) => opcode === "pla") + 2, 0, ...added),
    ),
  );

/** Insert the same instructions into both entries; the selected one has no status copy. */
const inBothEntries = (input: FinalObserverInput, added: readonly MachineInstruction[]) =>
  withProgram(
    inOriginal(input, added),
    "candidate",
    editEntry((items) => [...added, ...items]),
  );

describe("status saved for a restoration that never runs", () => {
  it.each([
    ["loops for ever", ENDLESS],
    ["calls a function that never returns", STOPS],
  ])("should allow the missing copy when main %s", (_reason, source) => {
    const input = shortened(source);
    const [entry] = input.candidate.shared.layout.program.startup.blocks;
    expect(entry!.instructions.map(({ opcode }) => opcode)).not.toContain("php");
    expect(neverRestores(input)).toBe(true);
    expect(refusal(input)).toBeNull();
  });

  it("should allow a missing restoration while the copy itself stays", () => {
    const input = shortened(ENDLESS, (items) => items);
    const kept = withRestoration(ENDLESS).candidate.shared.layout.program;
    expect(
      refusal(withProgram(input, "candidate", (old) => ({ ...old, data: kept.data }))),
    ).toBeNull();
  });

  it("should refuse the missing copy while main can return, whatever the candidate claims", () => {
    const input = shortened(RETURNING);
    expect(input.candidate.shared.layout.program.c64Startup?.restoreRequired).toBe(false);
    expect(refusal(input)).toBe(PROTECTED_ORDER_REFUSAL);
  });

  it("should refuse the missing copy when only the final code never returns", () => {
    const endless = withProgram(
      shortened(RETURNING),
      "candidate",
      editCode((block) => ({
        ...block,
        terminator: { kind: "fallthrough", target: block.label },
      })),
    );
    expect(neverRestores(endless)).toBe(false);
    expect(refusal(endless)).toBe(PROTECTED_ORDER_REFUSAL);
  });

  it.each([
    ["main", ENDLESS],
    ["the function that main calls last", STOPS],
  ])("should refuse the missing copy when the final code of %s can return", (_place, source) => {
    const input = shortened(source);
    expect(neverRestores(input)).toBe(true);
    const returning = withProgram(
      input,
      "candidate",
      editCode((block) => ({ ...block, terminator: { kind: "return" } })),
    );
    expect(neverRestores(returning)).toBe(false);
    expect(refusal(returning)).toBe(PROTECTED_ORDER_REFUSAL);
  });

  it.each(["jump", "fallthrough"] as const)(
    "should refuse the missing copy when main ends with a %s into the restoration",
    (kind) => {
      const target = "startup.restore";
      const cost = { bytes: 3, minCycles: 3, maxCycles: 3 };
      const entering = withProgram(
        shortened(ENDLESS),
        "candidate",
        editCode((block) => ({
          ...block,
          terminator: kind === "jump" ? { kind, opcode: "jmp", target, cost } : { kind, target },
        })),
      );
      expect(neverRestores(entering)).toBe(false);
      expect(refusal(entering)).toBe(PROTECTED_ORDER_REFUSAL);
    },
  );

  it.each(["rts", "brk", "jmp", "bne"])(
    "should refuse the missing copy when main leaves in the middle of a block with %s",
    (opcode) => {
      const input = shortened(ENDLESS);
      const elsewhere = { kind: "absolute", value: 0xc000 } as const;
      const mode = { rts: "implied", brk: "implied", jmp: "absolute", bne: "relative" }[opcode]!;
      const operand = mode === "implied" ? null : elsewhere;
      const leave = machineInstruction(cpuOf(input), opcode, mode, operand);
      const leaving = withProgram(
        input,
        "candidate",
        editCode((block) => ({ ...block, instructions: [leave, ...block.instructions] })),
      );
      expect(neverRestores(leaving)).toBe(false);
      expect(refusal(leaving)).toBe(PROTECTED_ORDER_REFUSAL);
    },
  );

  it.each([
    ["leads into the restoration", { kind: "fallthrough", target: "startup.restore" }, []],
    [
      "holds the address of the restoration",
      { kind: "return", opcode: "rts", cost: { bytes: 1, minCycles: 6, maxCycles: 6 } },
      [{ kind: "label", label: "startup.restore.tail", addressByte: "low" }],
    ],
  ] as const)(
    "should refuse the missing copy when code that main never calls %s",
    (_reason, terminator, operands) => {
      const input = shortened(ENDLESS);
      expect(neverRestores(input)).toBe(true);
      const { cpu } = input.checked.profile;
      const handler = {
        ...input.candidate.shared.layout.program.functions[0]!,
        id: "handler",
        blocks: [
          {
            label: "handler",
            origin: 0x3000,
            instructions: operands.map((operand) =>
              machineInstruction(cpu, "lda", "immediate", operand),
            ),
            terminator,
          },
        ],
      };
      const handled = withProgram(input, "candidate", (old) => ({
        ...old,
        functions: [...old.functions, handler],
      }));
      expect(neverRestores(handled)).toBe(false);
    },
  );

  it("should refuse the missing copy while the program still reads the status byte", () => {
    const input = shortened(ENDLESS);
    const load = startupStateInstruction(cpuOf(input), "lda", 3);
    const reading = withProgram(
      input,
      "candidate",
      editCode((block) => ({ ...block, instructions: [load, ...block.instructions] })),
    );
    expect(neverRestores(reading)).toBe(true);
    expect(refusal(reading)).toBe(PROTECTED_ORDER_REFUSAL);
  });

  it("should refuse the missing copy while the save area is still there", () => {
    const input = shortened(ENDLESS);
    const kept = withRestoration(ENDLESS).candidate.shared.layout.program;
    const holding = withProgram(input, "candidate", (old) => ({ ...old, data: kept.data }));
    expect(refusal(holding)).toBe(PROTECTED_ORDER_REFUSAL);
  });

  it("should refuse a second missing pair", () => {
    const twice = withProgram(
      shortened(ENDLESS),
      "reference",
      editEntry((items) => {
        const at = items.findIndex(({ opcode }) => opcode === "php");
        return items.toSpliced(at, 0, ...items.slice(at, at + 3).map((item) => ({ ...item })));
      }),
    );
    expect(refusal(twice)).toBe(PROTECTED_ORDER_REFUSAL);
  });

  it.each(["php", "pla"])("should refuse an entry in which only the %s is missing", (opcode) => {
    // Every save is gone, so that the lone half is the only possible reason.
    const other = opcode === "php" ? "pla" : "php";
    const input = shortened(ENDLESS, (items) => {
      const half = items.find((item) => item.opcode === other)!;
      return [half, ...withoutSaves(items)];
    });
    expect(refusal(input)).toBe(PROTECTED_ORDER_REFUSAL);
  });

  it.each(["asm_php();asm_plp();", "asm_sei();asm_cli();"])(
    "should refuse a missing status change of the source at the start of main: %s",
    (own) => {
      const input = shortened(program(`${own}while(true){${READ}}`));
      const opcode = own.slice(4, 7);
      expect(refusal(input)).toBeNull();
      const changed = withProgram(
        input,
        "candidate",
        editCode((block) => ({ ...block, instructions: without(opcode)(block.instructions) })),
      );
      expect(refusal(changed)).toBe(PROTECTED_ORDER_REFUSAL);
    },
  );

  it.each(["php", "pla"])("should refuse a copy whose %s the source asked for", (opcode) => {
    const input = shortened(ENDLESS);
    const source = input.checked.program.semantic.main.span;
    const owned = withProgram(
      input,
      "reference",
      editEntry((items) =>
        items.map((item) => (item.opcode === opcode ? { ...item, source } : item)),
      ),
    );
    expect(refusal(owned)).toBe(PROTECTED_ORDER_REFUSAL);
  });

  it("should refuse a missing status change of the source inside the dead restoration", () => {
    const input = shortened(ENDLESS);
    const source = input.checked.program.semantic.main.span;
    let marked = 0;
    const owned = withProgram(input, "reference", (old) => ({
      ...old,
      startup: {
        ...old.startup,
        blocks: old.startup.blocks.map((block) => ({
          ...block,
          instructions: block.instructions.map((item) => {
            if (!isRestoration(block) || item.opcode !== "plp") return item;
            marked += 1;
            return { ...item, source };
          }),
        })),
      },
    }));
    expect(marked).toBe(1);
    expect(refusal(owned)).toBe(PROTECTED_ORDER_REFUSAL);
  });

  it("should refuse a generated copy that is missing from a function", () => {
    const input = shortened(ENDLESS);
    const copy = ["php", "pla"].map((opcode) =>
      machineInstruction(cpuOf(input), opcode, "implied", null),
    );
    const inside = withProgram(
      input,
      "reference",
      editCode((block) => ({ ...block, instructions: [...copy, ...block.instructions] })),
    );
    expect(refusal(inside)).toBe(PROTECTED_ORDER_REFUSAL);
  });

  it("should compare the status changes of a function one by one, as before", () => {
    const input = shortened(ENDLESS);
    const [php, pla, nop] = ["php", "pla", "nop"].map((opcode) =>
      machineInstruction(cpuOf(input), opcode, "implied", null),
    );
    const inMain = (added: readonly MachineInstruction[]) =>
      editCode((block) => ({ ...block, instructions: [...added, ...block.instructions] }));
    const together = withProgram(input, "reference", inMain([php!, pla!]));
    const apart = withProgram(together, "candidate", inMain([php!, nop!, pla!]));
    expect(refusal(apart)).toBeNull();
  });

  it("should refuse a copy with a label between its halves", () => {
    const parted = withProgram(shortened(ENDLESS), "reference", (old) => {
      const [entry, ...rest] = old.startup.blocks;
      const at = entry!.instructions.findIndex(({ opcode }) => opcode === "php") + 1;
      const tail = { ...entry!, label: "startup.entry.tail" };
      const blocks: readonly MachineBlock[] = [
        {
          ...entry!,
          instructions: entry!.instructions.slice(0, at),
          terminator: { kind: "fallthrough", target: tail.label },
        },
        { ...tail, instructions: entry!.instructions.slice(at) },
        ...rest,
      ];
      return { ...old, startup: { ...old.startup, blocks } };
    });
    expect(refusal(parted)).toBe(PROTECTED_ORDER_REFUSAL);
  });

  it("should refuse a copy that is stored anywhere else than for the restoration", () => {
    const input = shortened(ENDLESS);
    const elsewhere = machineInstruction(cpuOf(input), "sta", "zero-page", {
      kind: "absolute",
      value: 0x02,
    });
    const moved = withProgram(
      input,
      "reference",
      editEntry((items) =>
        items.with(items.findIndex(({ opcode }) => opcode === "pla") + 1, elsewhere),
      ),
    );
    expect(refusal(moved)).toBe(PROTECTED_ORDER_REFUSAL);
  });

  it("should refuse a pair with an instruction between its halves", () => {
    const input = shortened(ENDLESS);
    const nop = machineInstruction(cpuOf(input), "nop", "implied", null);
    const split = withProgram(
      input,
      "reference",
      editEntry((items) =>
        items.toSpliced(
          items.findIndex(({ opcode }) => opcode === "pla"),
          0,
          nop,
        ),
      ),
    );
    expect(refusal(split)).toBe(PROTECTED_ORDER_REFUSAL);
  });

  it.each(["a", "n", "z"])("should refuse the missing copy when %s is used after it", (name) => {
    const input = shortened(ENDLESS);
    const nop = machineInstruction(cpuOf(input), "nop", "implied", null);
    const uses = name === "a" ? { registers: ["a"], flags: [] } : { registers: [], flags: [name] };
    const user = { ...nop, uses } as MachineInstruction;
    expect(refusal(inBothEntries(input, [nop]))).toBeNull();
    expect(refusal(inBothEntries(input, [user]))).toBe(PROTECTED_ORDER_REFUSAL);
    expect(refusal(inOriginal(input, [user]))).toBe(PROTECTED_ORDER_REFUSAL);
    const inSelected = (added: MachineInstruction) =>
      withProgram(
        input,
        "candidate",
        editEntry((items) => [added, ...items]),
      );
    expect(refusal(inSelected(nop))).toBeNull();
    expect(refusal(inSelected(user))).toBe(PROTECTED_ORDER_REFUSAL);
  });
});
