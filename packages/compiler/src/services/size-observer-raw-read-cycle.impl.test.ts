import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
} from "../machine/machine-types.js";
import { validateNamedBorrows } from "./size-observer-borrows.js";
import { rawReadCycle, validateRawReadCycleLayout } from "./size-observer-raw-read-cycle.js";
import { closeSizeCandidate, sizeSelectionPlans } from "./size-selection.js";

const source = `module Game;
place(at: $30FC) let rows: byte[8];
place(at: $3202) let result: byte;
export function row(data: const byte[8], column: word): byte {
  return data[column & 7];
}
export function observed(): void {}
export function main(): void {
  while (true) {
    let column: word = peekw($3200);
    result = row(rows, column);
    observed();
  }
}
`;

const faults = ["duplicate the low read", "move the row call", "redirect the back edge"] as const;
type Fault = (typeof faults)[number];

/** Change one occurrence in the final representation while keeping the symbolic input exact. */
function damageBlock(block: MachineBlock, other: string, fault: Fault): MachineBlock {
  const [low] = block.instructions;
  if (low === undefined || block.terminator.kind !== "jump") {
    throw new Error("Expected a physical low read and back edge");
  }
  if (fault === "duplicate the low read") {
    return { ...block, instructions: [low, ...block.instructions] };
  }
  if (fault === "redirect the back edge") {
    return { ...block, terminator: { ...block.terminator, target: other } };
  }
  const firstCall = block.instructions.findIndex(({ opcode }) => opcode === "jsr");
  if (firstCall <= 2) throw new Error("Expected staging before the row call");
  const instructions = [...block.instructions];
  const call = instructions.splice(firstCall, 1)[0]!;
  instructions.splice(1, 0, call);
  return { ...block, instructions };
}

/** Resolve the actual source identity before constructing a fault in either independent layout. */
function context(program = source, keepUnreachable = false) {
  const fixture = effectFixture(program, "size", false, undefined, undefined, false, {
    keepUnreachable,
  });
  const plan = [...sizeSelectionPlans(fixture)].find(({ id }) =>
    id.endsWith(":closed:original:full"),
  );
  if (plan === undefined) throw new Error("Expected the production closed recipe");
  const selected = closeSizeCandidate({ ...fixture, plan });
  if (selected.kind !== "complete")
    throw new Error(`Expected the selected recipe to close: ${selected.kind}`);
  const input = {
    ...fixture,
    candidate: { lowered: selected.value.pipeline.lowered, shared: selected.value.shared },
  };
  const borrows = validateNamedBorrows(input);
  if (borrows.kind !== "complete") throw new Error(borrows.reason);
  const sites = input.checked.program.semantic.functions.flatMap((fn) =>
    fn.blocks.flatMap((block) =>
      block.operations.flatMap((operation) =>
        operation.kind === "memory-read" ? [{ operation, block }] : [],
      ),
    ),
  );
  const cycle = rawReadCycle(input, borrows, sites);
  if (cycle === null) throw new Error("Expected a recognized source cycle");
  return { input, cycle };
}

describe.each(["reference", "candidate"] as const)("fixed raw-read %s layout", (side) => {
  it.each(faults)("should reject a layout that would %s", (fault) => {
    const { input, cycle } = context();
    const { shared } = input[side];
    const symbolic =
      side === "reference"
        ? input.reference.checked.lowered.program
        : input.candidate.lowered.program;
    expect(validateRawReadCycleLayout(input, cycle, shared, symbolic)).toBeNull();

    const { program } = shared.layout;
    const main = program.functions.find(({ sourceFunction }) => sourceFunction === cycle.main.id);
    const loopLabel = main?.observerBlocks?.find(([block]) => block === cycle.loop)?.[1][0];
    const loop = main?.blocks.find(({ label }) => label === loopLabel);
    const other = main?.blocks.find((block) => block !== loop)?.label;
    if (main === undefined || loop === undefined || other === undefined)
      throw new Error("Expected exact final loop positions");
    const changedLoop = damageBlock(loop, other, fault);
    const changedMain = {
      ...main,
      blocks: main.blocks.map((block) => (block === loop ? changedLoop : block)),
    };
    const changed = {
      ...shared,
      layout: {
        ...shared.layout,
        program: {
          ...program,
          functions: program.functions.map((fn) => (fn === main ? changedMain : fn)),
        },
      },
    };
    const rejection = validateRawReadCycleLayout(input, cycle, changed, symbolic);
    expect(rejection?.kind).toBe("rejected");
  });

  it("rejects a same-width indirect jump in the executing startup block", () => {
    const { input, cycle } = context();
    const { shared } = input[side];
    const symbolic =
      side === "reference"
        ? input.reference.checked.lowered.program
        : input.candidate.lowered.program;
    const { program } = shared.layout;
    const [entry, ...cold] = program.startup.blocks;
    const slot = entry?.instructions.findIndex(({ cost }) => cost.bytes === 3);
    if (entry === undefined || slot === undefined || slot < 0) {
      throw new Error("Expected a three-byte startup instruction");
    }
    const jump = machineInstruction(input.checked.profile.cpu, "jmp", "indirect", {
      kind: "absolute",
      value: 0xfb,
    });
    const startup = {
      ...program.startup,
      blocks: [
        {
          ...entry,
          instructions: entry.instructions.map((item, index) => (index === slot ? jump : item)),
        },
        ...cold,
      ],
    };
    const changed = { ...shared, layout: { ...shared.layout, program: { ...program, startup } } };
    expect(validateRawReadCycleLayout(input, cycle, changed, symbolic)?.reason).toBe(
      "Fixed raw read has no exact returning machine cycle",
    );
  });

  it.each([
    ["a jump into the restoration", "jump", "startup.restore", true],
    ["a fall-through into the restoration", "fallthrough", "startup.restore", true],
    ["a fall-through anywhere else", "fallthrough", "startup.elsewhere", false],
  ] as const)("accepts an exit that ends main with %s: %s", (_name, kind, target, accepted) => {
    // Layout replaces main's closing jump into the restoration with a
    // fall-through when the restoration is placed right after main.
    const { input, cycle } = context(source, true);
    const { shared } = input[side];
    const symbolic =
      side === "reference"
        ? input.reference.checked.lowered.program
        : input.candidate.lowered.program;
    const { program } = shared.layout;
    const main = program.functions.find(({ sourceFunction }) => sourceFunction === cycle.main.id);
    const exitLabel = main?.observerBlocks?.find(([block]) => block === cycle.exit)?.[1][0];
    if (main === undefined || exitLabel === undefined) throw new Error("Expected the exit");
    const terminator: MachineBlock["terminator"] =
      kind === "jump"
        ? {
            kind,
            opcode: "jmp",
            target,
            cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
          }
        : { kind, target };
    const changedMain = {
      ...main,
      blocks: main.blocks.map((block) =>
        block.label === exitLabel ? { ...block, terminator } : block,
      ),
    };
    const changed = {
      ...shared,
      layout: {
        ...shared.layout,
        program: {
          ...program,
          functions: program.functions.map((fn) => (fn === main ? changedMain : fn)),
        },
      },
    };
    const rejection = validateRawReadCycleLayout(input, cycle, changed, symbolic);
    expect(rejection === null).toBe(accepted);
  });
});

/** Inject the same producer fault on both sides of the symbolic-to-final correspondence. */
function beforeRow(
  fn: MachineFunction,
  id: MachineFunction["sourceFunction"],
  inserted: readonly MachineInstruction[],
): MachineFunction {
  if (fn.sourceFunction !== id) return fn;
  return {
    ...fn,
    blocks: fn.blocks.map((block) => {
      const call = block.instructions.findIndex(({ opcode }) => opcode === "jsr");
      if (call < 0) return block;
      return {
        ...block,
        instructions: [
          ...block.instructions.slice(0, call),
          ...inserted,
          ...block.instructions.slice(call),
        ],
      };
    }),
  };
}

describe("physical read domains", () => {
  it("does not apply the lookup bound to a caller occurrence of the same instruction", () => {
    const { input, cycle } = context(source.replace("$3200", "$3104"));
    const { shared, lowered } = input.candidate;
    const symbolic = lowered.program;
    const { program } = shared.layout;
    const lookup = symbolic.functions.find(({ sourceFunction }) => sourceFunction === cycle.row.id);
    const finalLookup = program.functions.find(
      ({ sourceFunction }) => sourceFunction === cycle.row.id,
    );
    const read = lookup?.blocks[0]?.instructions.find(({ mode }) => mode === "absolute-y");
    const finalRead = finalLookup?.blocks[0]?.instructions.find(
      ({ mode }) => mode === "absolute-y",
    );
    if (read === undefined || finalRead === undefined) throw new Error("Expected the indexed leaf");
    const loadY = machineInstruction(input.checked.profile.cpu, "ldy", "immediate", {
      kind: "immediate",
      value: 8,
    });
    expect(validateRawReadCycleLayout(input, cycle, shared, symbolic)).toBeNull();
    const changed = {
      ...shared,
      layout: {
        ...shared.layout,
        program: {
          ...program,
          functions: program.functions.map((fn) =>
            beforeRow(fn, cycle.main.id, [loadY, finalRead]),
          ),
        },
      },
    };
    const changedSymbolic = {
      ...symbolic,
      functions: symbolic.functions.map((fn) => beforeRow(fn, cycle.main.id, [loadY, read])),
    };
    expect(validateRawReadCycleLayout(input, cycle, changed, changedSymbolic)?.reason).toBe(
      "A competing machine access overlaps the fixed raw read",
    );
  });

  it("rejects a physical write to the reference pointer argument after delivery", () => {
    const { input, cycle } = context();
    const { shared, checked } = input.reference;
    const symbolic = checked.lowered.program;
    const { program } = shared.layout;
    const binding = cycle.row.parameters[0]?.id;
    const formal = shared.certificate.inventory.requests.find(
      (request) => request.binding === binding,
    );
    const home = shared.certificate.certificate.homes.find(
      ({ requestId }) => requestId === formal?.id,
    );
    if (home === undefined) throw new Error("Expected an allocated borrowed formal");
    const clobber = machineInstruction(input.checked.profile.cpu, "inc", "absolute", {
      kind: "absolute",
      value: home.address + 1,
    });
    expect(validateRawReadCycleLayout(input, cycle, shared, symbolic)).toBeNull();
    const changed = {
      ...shared,
      layout: {
        ...shared.layout,
        program: {
          ...program,
          functions: program.functions.map((fn) => beforeRow(fn, cycle.main.id, [clobber])),
        },
      },
    };
    const changedSymbolic = {
      ...symbolic,
      functions: symbolic.functions.map((fn) => beforeRow(fn, cycle.main.id, [clobber])),
    };
    expect(validateRawReadCycleLayout(input, cycle, changed, changedSymbolic)?.reason).toBe(
      "The delivered borrowed address can be overwritten before its call",
    );
  });
});
