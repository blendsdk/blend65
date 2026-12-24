import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SemanticFunction } from "../semantic/operations.js";
import type { ValueLifetime } from "../semantic/whole-program.js";
import { sourceAccessPositions } from "../storage/interference.js";
import { destinationWrites, type ComparedOrder } from "./copy-forward-destinations.js";
import { referenceIndex } from "./copy-forward-source-reads.js";
import type { SourceReadContext } from "./copy-forward-source-reads.js";
import type { MachineFunction, MachineInstruction } from "./machine-types.js";

/**
 * A word call result arrives in A and X. Lowering parks the high byte while it
 * stores the low byte: `JSR next; STX t; STA v; LDA t; STA v+1`. The expert
 * stores X straight into `v+1`. Each case starts from that parked shape, taken
 * from the real lowering of `early`, and changes one fact the rewrite depends
 * on, so every refusal below is the refusal of exactly one check.
 */
const SOURCE = `module Game;
let result: word;
let counter: word = 0;
function touch(): void { poke($C1F0, peek($C1F0) + 1); }
function next(): word { counter += 3; return counter; }
function early(): void {
  let v: word = next();
  touch();
  result = v;
}
function main(): void { early(); }`;

const input = effectFixture(SOURCE, "size", false, "original");
const program = input.candidate.lowered.program;
const facts = program.storageSelection!.sourceFacts;
const original = program.functions.find((fn) => fn.sourceName?.endsWith(".early"))!;
const touchBody = program.functions.find((fn) => fn.sourceName?.endsWith(".touch"))!;
const lowered = original.blocks[0]!.instructions;
// `JSR next; STA t0; STX t1; LDA t0; STA v; LDA t1; STA v+1; JSR touch; ...`
const [call, , parkHigh, , storeLow, reload, storeHigh, ...rest] = lowered;
const touchCall = rest[0]!;
const readLow = rest[1]!;
const writeResultLow = rest[2]!;
const readHigh = rest[3]!;
const writeResultHigh = rest[4]!;

/** The parked shape the held-reload rule leaves: the low byte is no longer parked. */
const PARKED = [call!, parkHigh!, storeLow!, reload!, storeHigh!, ...rest];

/** Identity of the variable `v` and of the temporary holding the high byte. */
const home = storeHigh!.operand?.kind === "storage" ? storeHigh!.operand.requestId : "";
const temporary = parkHigh!.operand?.kind === "storage" ? parkHigh!.operand.requestId : "";

const sourceFunction = (fn: MachineFunction): SemanticFunction | undefined =>
  facts.program.semantic.functions.find((entry) => entry.id === fn.sourceFunction);

/** Every position of `early`, which covers any window there. */
function wholeFunction(lifetime: ValueLifetime): ValueLifetime {
  const fn = sourceFunction(original)!;
  return {
    ...lifetime,
    liveAt: fn.blocks.flatMap((block) =>
      Array.from({ length: block.operations.length + 1 }, (_, operation) => ({
        block: block.id,
        operation,
      })),
    ),
  };
}

/** The sealed occupancy without the position of the store the rewrite replaces. */
function withoutReplacedStore(lifetime: ValueLifetime): ValueLifetime {
  const fn = sourceFunction(original)!;
  const source = storeHigh!.source!;
  const position = sourceAccessPositions(fn).get(
    JSON.stringify([source.sourceId, source.start, source.end]),
  )![0]!.position;
  return {
    ...lifetime,
    liveAt: lifetime.liveAt.filter(
      (at) => at.block !== position.block || at.operation !== position.operation,
    ),
  };
}

interface Options {
  readonly asynchronous?: boolean;
  readonly flagsDead?: boolean;
  /** Extra bodies the reference scan sees, such as one forming `v`'s address. */
  readonly others?: readonly MachineFunction[];
  /** A replacement for the called body behind `JSR touch`. */
  readonly touch?: MachineFunction;
  /** A replacement for the sealed occupancy of `v`. */
  readonly lifetime?: (sealed: ValueLifetime) => ValueLifetime;
  /** Split the block before this instruction, as a second block it falls into. */
  readonly split?: number;
  /** Binding identities of the counters recognized counted loops own. */
  readonly loopCounters?: ReadonlySet<string>;
  /** What a read of a run-time address compares; nothing is formed and nothing kept by default. */
  readonly order?: Partial<ComparedOrder>;
}

/** Run the rewrite on one edited copy of `early`. */
function rewrite(instructions: readonly MachineInstruction[], options: Options = {}) {
  const head = original.blocks[0]!;
  const tail = `${head.label}.split`;
  const fn: MachineFunction = {
    ...original,
    blocks: [
      ...(options.split === undefined
        ? [{ ...head, instructions }]
        : [
            {
              ...head,
              instructions: instructions.slice(0, options.split),
              terminator: { kind: "fallthrough", target: tail } as const,
            },
            { ...head, label: tail, instructions: instructions.slice(options.split) },
          ]),
      ...original.blocks.slice(1),
    ],
  };
  const bodies = [
    program.startup,
    ...program.functions.map((entry) =>
      entry === original ? fn : entry === touchBody ? (options.touch ?? entry) : entry,
    ),
    ...(options.others ?? []),
  ];
  const context: SourceReadContext = {
    cpu: input.checked.profile.cpu,
    program,
    source: facts.program,
    requests: [...input.candidate.lowered.inventory.requests, ...program.requiredStorage],
    lifetimes: (semantic) => {
      const lifetimes = facts.functions.get(semantic)?.lifetimes;
      if (lifetimes === undefined || options.lifetime === undefined) return lifetimes;
      const key = [...lifetimes.keys()].find((entry) =>
        input.candidate.lowered.inventory.requests.some(
          (request) =>
            request.id === home &&
            request.binding !== null &&
            bindingIdentityKey(request.binding) === entry,
        ),
      )!;
      return new Map([...lifetimes, [key, options.lifetime(lifetimes.get(key)!)]]);
    },
    semanticFor: sourceFunction,
  };
  return destinationWrites(
    {
      context,
      index: referenceIndex(bodies),
      asynchronous: options.asynchronous ?? false,
      bodies: new Map(bodies.map((body) => [body.id, body])),
      flagsDeadAt: () => options.flagsDead ?? true,
      loopCounters: options.loopCounters ?? new Set(),
      order: {
        formed: options.order?.formed ?? new Set(),
        globals:
          options.order?.globals ??
          new Set(facts.program.semantic.globals.map(({ id }) => bindingIdentityKey(id))),
        keep: options.order?.keep ?? false,
      },
    },
    fn,
  );
}

/** The rewritten instructions, or null when the body was left alone. */
function taken(instructions: readonly MachineInstruction[], options?: Options) {
  const result = rewrite(instructions, options);
  return result.sites.length === 0 ? null : result.fn.blocks[0]!.instructions;
}

/** Insert one instruction into the window, right after the low byte's store. */
const inWindow = (instruction: MachineInstruction) => [
  call!,
  parkHigh!,
  storeLow!,
  instruction,
  reload!,
  storeHigh!,
  ...rest,
];

/** An instruction forming `v`'s address in a body of its own. */
const addressing: MachineFunction = {
  ...touchBody,
  id: "fn.addressing",
  blocks: [
    {
      ...touchBody.blocks[0]!,
      label: "fn.addressing",
      instructions: [
        {
          ...readLow,
          mode: "immediate",
          operand: { kind: "storage", requestId: home, offset: 0, addressByte: "low" },
        } as MachineInstruction,
      ],
    },
  ],
};

/** A read of a raw hardware address. */
const rawRead: MachineInstruction = {
  ...readLow,
  mode: "absolute",
  operand: { kind: "absolute", value: 0xc1f0 },
};

describe("a value parked before the variable that receives it", () => {
  it("should start from the parked shape lowering produces", () => {
    expect(lowered.map((instruction) => instruction.opcode).slice(0, 8)).toEqual([
      "jsr",
      "sta",
      "stx",
      "lda",
      "sta",
      "lda",
      "sta",
      "jsr",
    ]);
  });

  it("should store the register straight into the variable and drop the temporary", () => {
    const result = rewrite(PARKED);
    const code = result.fn.blocks[0]!.instructions;
    expect(code.slice(0, 3).map((instruction) => instruction.opcode)).toEqual([
      "jsr",
      "stx",
      "sta",
    ]);
    expect(code[1]!.operand).toEqual(storeHigh!.operand);
    expect(code[1]!.source).toEqual(parkHigh!.source);
    expect(code.slice(3)).toEqual(rest);
    expect([...result.emptied.keys()]).toEqual([temporary]);
    expect(result.saved).toBe(
      parkHigh!.cost.bytes + reload!.cost.bytes + storeHigh!.cost.bytes - code[1]!.cost.bytes,
    );
  });

  it("should mark the moved store with the replaced store's span when occupancy must grow", () => {
    expect(taken(PARKED)![1]!.earlyWrite).toEqual({ through: storeHigh!.source });
  });

  it("should leave the moved store unmarked when the sealed occupancy already covers it", () => {
    expect(taken(PARKED, { lifetime: wholeFunction })![1]!.earlyWrite).toBeUndefined();
  });

  it("should keep a record of the marked store apart from the instruction", () => {
    expect(rewrite(PARKED).obligations).toEqual([
      {
        body: original.id,
        requestId: home,
        offset: 1,
        store: parkHigh!.source,
        through: storeHigh!.source,
      },
    ]);
  });

  it("should keep no record when the sealed occupancy already covers the move", () => {
    const result = rewrite(PARKED, { lifetime: wholeFunction });
    expect(result.sites).toHaveLength(1);
    expect(result.obligations).toEqual([]);
  });

  it("should never compute a value straight into a loop counter", () => {
    const binding = input.candidate.lowered.inventory.requests.find(
      ({ id }) => id === home,
    )!.binding!;
    expect(taken(PARKED)).not.toBeNull();
    expect(rewrite(PARKED, { loopCounters: new Set([bindingIdentityKey(binding)]) })).toMatchObject(
      {
        sites: [],
        obligations: [],
      },
    );
    expect(taken(PARKED, { loopCounters: new Set(["another binding"]) })).not.toBeNull();
  });

  it("should never pair a parked store with a reload in another machine block", () => {
    // The same code, with the reload and the variable's store in the block
    // the first one falls into: the store would have to move across blocks.
    const result = rewrite(PARKED, { split: 3 });
    expect(result.sites).toEqual([]);
    expect(result.obligations).toEqual([]);
    expect(result.fn.blocks[0]!.instructions[1]).toBe(parkHigh);
  });

  it("should refuse when the replaced store's position is not occupied either", () => {
    expect(taken(PARKED, { lifetime: withoutReplacedStore })).toBeNull();
  });
});

describe("the window between the parked store and its reload", () => {
  it("should refuse a read of the destination byte", () => {
    expect(taken(inWindow(readHigh))).toBeNull();
  });

  it("should refuse a destination that a memory effect names", () => {
    expect(
      taken(
        inWindow({
          ...rawRead,
          memory: [
            {
              kind: "read",
              address: { kind: "storage", requestId: home, offset: 1 },
              width: 1,
              volatile: false,
              order: 0,
            },
          ],
        }),
      ),
    ).toBeNull();
  });

  it("should admit a call when no other body can reach the destination", () => {
    expect(taken(inWindow(touchCall))).not.toBeNull();
  });

  it("should refuse a call once the destination's address is formed", () => {
    expect(taken(inWindow(touchCall), { others: [addressing] })).toBeNull();
  });

  it("should admit a raw address access only while the destination's address is never formed", () => {
    expect(taken(inWindow(rawRead))).not.toBeNull();
    expect(taken(inWindow(rawRead), { others: [addressing] })).toBeNull();
  });
});

describe("interrupt code that may run during the window", () => {
  it("should still take a frame home no other body touches", () => {
    expect(taken(PARKED, { asynchronous: true })).not.toBeNull();
  });

  it("should refuse a destination a pointer may reach", () => {
    expect(taken(PARKED, { others: [addressing] })).not.toBeNull();
    expect(taken(PARKED, { others: [addressing], asynchronous: true })).toBeNull();
  });
});

describe("the reload's register and flags", () => {
  it("should refuse when a later instruction still reads the reloaded register", () => {
    const code = [call!, parkHigh!, storeLow!, reload!, storeHigh!, writeResultLow, ...rest];
    expect(taken(code)).toBeNull();
  });

  it("should step over a call whose body opens by overwriting the register", () => {
    expect(touchBody.blocks[0]!.instructions[0]!.defines.registers).toContain("a");
    expect(taken(PARKED)).not.toBeNull();
  });

  it("should refuse a call whose body opens without overwriting the register", () => {
    const opening = { ...parkHigh!, operand: { kind: "absolute", value: 0xc1f1 } } as const;
    const quiet: MachineFunction = {
      ...touchBody,
      blocks: [
        {
          ...touchBody.blocks[0]!,
          instructions: [opening as MachineInstruction, ...touchBody.blocks[0]!.instructions],
        },
        ...touchBody.blocks.slice(1),
      ],
    };
    expect(taken(PARKED, { touch: quiet })).toBeNull();
  });

  it("should refuse when the reload's flags are still read", () => {
    expect(taken(PARKED, { flagsDead: false })).toBeNull();
  });
});

describe("a module variable as the destination", () => {
  /** The same shape, delivering into `result` instead of `v`. */
  const MODULE = [call!, parkHigh!, writeResultLow, reload!, writeResultHigh, touchCall];

  it("should store straight into the variable, with no occupancy to extend", () => {
    const code = taken(MODULE);
    expect(code?.[1]!.operand).toEqual(writeResultHigh.operand);
    expect(code?.[1]!.earlyWrite).toBeUndefined();
  });

  it("should refuse once interrupt code may observe the variable", () => {
    expect(taken(MODULE, { asynchronous: true })).toBeNull();
  });

  it("should refuse a raw address access in the window", () => {
    const code = [call!, parkHigh!, writeResultLow, rawRead, reload!, writeResultHigh, touchCall];
    expect(taken(code)).toBeNull();
  });

  it("should never move a volatile store", () => {
    const label = writeResultHigh.operand?.kind === "label" ? writeResultHigh.operand.label : "";
    const volatile: MachineInstruction = {
      ...writeResultHigh,
      memory: [
        {
          kind: "write",
          address: { kind: "symbolic", label, offset: 1 },
          width: 1,
          volatile: true,
          order: 0,
        },
      ],
    };
    expect(taken([...MODULE.slice(0, 4), volatile, touchCall])).toBeNull();
  });
});

describe("the order a read of a run-time address compares", () => {
  const formed = new Set([
    bindingIdentityKey(
      input.candidate.lowered.inventory.requests.find(({ id }) => id === home)!.binding!,
    ),
  ]);

  it("should move past the store of the variable's other byte while its address is never formed", () => {
    expect(taken(PARKED, { order: { keep: true } })).not.toBeNull();
    expect(rewrite(PARKED).crossings).toBe(0);
  });

  it("should count the move once the address is formed, and refuse it when the order is kept", () => {
    expect(rewrite(PARKED, { order: { formed } })).toMatchObject({ crossings: 1 });
    expect(taken(PARKED, { order: { formed, keep: true } })).toBeNull();
  });

  it("should keep the order behind a call once the address is formed", () => {
    // The low byte is stored before the park here, so only the call is in the window.
    const code = [call!, storeLow!, parkHigh!, touchCall, reload!, storeHigh!, ...rest];
    expect(taken(code, { order: { keep: true } })).not.toBeNull();
    expect(taken(code, { order: { formed, keep: true } })).toBeNull();
  });
});
