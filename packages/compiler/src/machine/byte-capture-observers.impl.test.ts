import { describe, expect, it } from "vitest";
import { projectDiagnostic } from "../project/diagnostics.js";
import type { MemoryReadOperation, SemanticOperation } from "../semantic/operations.js";
import type { MachineInstruction } from "./machine-types.js";
import { analyzeInterruptContexts } from "../semantic/interrupt-contexts.js";
import { analyzeInterruptDomains } from "../semantic/interrupt-domains.js";
import { valueLifetimes } from "../semantic/value-lifetimes.js";
import { allocateStorage } from "../storage/allocate.js";
import { buildInterference } from "../storage/interference.js";
import { inventoryStorage } from "../storage/inventory.js";
import {
  canOmitComparisonCaptureReload,
  canOmitRepeatedSourceLoad,
  hasNoAsynchronousInterleaving,
  hasUnobservedByteCapture,
} from "./byte-capture-observers.js";
import {
  BYTE,
  VOID,
  WORD,
  semanticBlock,
  semanticFunction,
  selectedProfile,
  sourceBinding,
  nop,
  sourceSpan,
  wholeProgramFor,
} from "./lowering-test-support.js";

/** Real domain/context producers distinguish an ordinary observer from an IRQ observer. */
function fixture(
  operations: readonly SemanticOperation[] = [],
  asynchronous = false,
  initializer = false,
) {
  const profile = selectedProfile();
  const capture: MemoryReadOperation = {
    kind: "memory-read",
    result: "sample",
    address: "input",
    width: 1,
    byteOrder: "low-first",
    volatile: true,
    type: BYTE,
    integer: null,
    span: sourceSpan(10001),
  };
  const source = semanticFunction(10000, "choose", [], BYTE, [
    semanticBlock(
      "choose",
      [
        {
          kind: "constant",
          result: "input",
          value: 0x3300n,
          type: WORD,
          integer: null,
          span: sourceSpan(10002),
        },
        capture,
      ],
      { kind: "return", value: "sample" },
    ),
  ]);
  const observer = {
    ...semanticFunction(10003, "observer", [], VOID, [
      semanticBlock("observer", initializer ? [] : operations, { kind: "return", value: null }),
    ]),
    ...(asynchronous ? { entryKind: "interrupt" as const } : {}),
  };
  const main = semanticFunction(10004, "main", [], VOID, [
    semanticBlock(
      "main",
      [
        {
          kind: "call",
          result: null,
          callee: source.id,
          arguments: [],
          type: BYTE,
          span: sourceSpan(10005),
        },
        ...(!asynchronous
          ? [
              {
                kind: "call" as const,
                result: null,
                callee: observer.id,
                arguments: [],
                type: VOID,
                span: sourceSpan(10006),
              },
            ]
          : []),
      ],
      { kind: "return", value: null },
    ),
  ]);
  const functions = [main, source, observer];
  const base = wholeProgramFor(
    functions,
    functions.flatMap((fn) => valueLifetimes(fn, new Set())),
  );
  const globals = initializer
    ? [
        {
          id: sourceBinding(10007),
          storage: "module" as const,
          type: BYTE,
          initialBytes: null,
          runtimeInitialBytes: null,
          entry: "initializer",
          blocks: [semanticBlock("initializer", operations, { kind: "return", value: null })],
          source: sourceSpan(10007),
        },
      ]
    : [];
  const root = {
    ...base,
    semantic: { ...base.semantic, globals },
    roots: [
      ...base.roots,
      ...(asynchronous
        ? [
            {
              kind: "interrupt" as const,
              function: observer.id,
              domain: "irq" as const,
              variant: "c64_kernal_cinv_chain",
            },
          ]
        : []),
    ],
  };
  const program = {
    ...root,
    executionDomains: analyzeInterruptDomains(root.semantic, root.roots, root.callGraph).functions,
    interruptContextAnalysis: analyzeInterruptContexts(root, profile.storage),
  };
  const inventory = inventoryStorage(program);
  const allocation = allocateStorage(inventory, buildInterference(inventory), profile.storage);
  if (allocation.kind !== "complete") throw new Error("Expected real test allocation");
  return {
    input: { profile, program, placement: allocation.placement },
    source,
    capture,
    observer,
  };
}

/** A known literal address or an intentionally unresolved runtime address exercises existing queries. */
function raw(
  address: number | undefined,
  write = false,
  width: 1 | 2 = 1,
): readonly SemanticOperation[] {
  return [
    ...(address === undefined
      ? []
      : [
          {
            kind: "constant" as const,
            result: "address",
            value: BigInt(address),
            type: WORD,
            integer: null,
            span: sourceSpan(10010),
          },
        ]),
    ...(write
      ? [
          {
            kind: "constant" as const,
            result: "value",
            value: 0x55n,
            type: BYTE,
            integer: null,
            span: sourceSpan(10011),
          },
        ]
      : []),
    write
      ? {
          kind: "memory-write",
          address: "address",
          value: "value",
          width,
          byteOrder: "low-first",
          volatile: true,
          span: sourceSpan(10012),
        }
      : {
          kind: "memory-read",
          result: "observed",
          address: "address",
          width,
          byteOrder: "low-first",
          volatile: true,
          type: width === 1 ? BYTE : WORD,
          integer: null,
          span: sourceSpan(10012),
        },
  ];
}

describe("captured private byte observer eligibility", () => {
  it("admits only the exact initial fixed read with complete main-domain facts", () => {
    const { input, source, capture } = fixture();
    expect(hasUnobservedByteCapture(input, source, capture)).toBe(true);
    expect(hasUnobservedByteCapture(input, { ...source }, capture)).toBe(false);
    expect(hasUnobservedByteCapture(input, source, { ...capture })).toBe(false);
    expect(hasUnobservedByteCapture(input, source, { ...capture, width: 2 })).toBe(false);
  });

  it("retains fallback for missing domains, context proof, coverage and proof diagnostics", () => {
    const { input, source, capture } = fixture();
    const program = input.program;
    for (const changed of [
      { ...program, executionDomains: undefined },
      { ...program, interruptContextAnalysis: undefined },
      { ...program, executionDomains: program.executionDomains.slice(0, -1) },
      {
        ...program,
        executionDomains: program.executionDomains.map((entry) =>
          entry.function === source.id ? { ...entry, domains: ["main", "irq"] as const } : entry,
        ),
      },
      {
        ...program,
        interruptContextAnalysis: {
          ...program.interruptContextAnalysis,
          diagnostics: [projectDiagnostic("TEST", "Unproved route", null)],
        },
      },
    ])
      expect(hasUnobservedByteCapture({ ...input, program: changed }, source, capture)).toBe(false);
  });

  it.each([undefined, 0xc000])("retains other ordinary raw reads at %s", (address) => {
    const { input, source, capture } = fixture(raw(address));
    expect(hasUnobservedByteCapture(input, source, capture)).toBe(false);
  });

  it("retains a second same-address read instead of exempting matching addresses or spans", () => {
    const { input, source, capture } = fixture(raw(0x3300));
    expect(hasUnobservedByteCapture(input, source, capture)).toBe(false);
  });

  it.each([undefined, 0xc000])(
    "retains asynchronous raw writes at %s across all SFA windows",
    (address) => {
      const { input, source, capture } = fixture(raw(address, true), true);
      expect(hasUnobservedByteCapture(input, source, capture)).toBe(false);
    },
  );

  it("allows known non-publishing ordinary writes and disjoint device operations", () => {
    for (const [address, write, asynchronous] of [
      [0xc000, true, false],
      [0xd021, true, true],
      [0xdc00, false, true],
    ] as const) {
      const { input, source, capture } = fixture(raw(address, write), asynchronous);
      expect(hasUnobservedByteCapture(input, source, capture)).toBe(true);
    }
  });

  it.each([0xd018, 0xd058, 0xdd00, 0xdd10, 0, 1])(
    "retains RAM publication or banking write $%s",
    (address) => {
      const { input, source, capture } = fixture(raw(address, true));
      expect(hasUnobservedByteCapture(input, source, capture)).toBe(false);
    },
  );

  it("checks every byte of a wrapping word write", () => {
    const { input, source, capture } = fixture(raw(0xffff, true, 2));
    expect(hasUnobservedByteCapture(input, source, capture)).toBe(false);
  });

  it("retains persistent publication from an executable global initializer", () => {
    const { input, source, capture } = fixture(raw(0xd018, true), false, true);
    expect(hasUnobservedByteCapture(input, source, capture)).toBe(false);
  });

  it("checks unchecked indexed reads in main and writes in IRQ without assuming bounds", () => {
    const rootType = { kind: "array" as const, element: BYTE, length: 4, size: 4 };
    const place = {
      root: sourceBinding(10020),
      rootType,
      path: [{ kind: "index" as const, value: "index" }],
    };
    for (const [write, asynchronous] of [
      [false, false],
      [true, true],
    ] as const) {
      const operation: SemanticOperation = write
        ? { kind: "store", place, value: "value", type: BYTE, span: sourceSpan(10021) }
        : {
            kind: "load",
            result: "observed",
            place,
            type: BYTE,
            integer: null,
            span: sourceSpan(10021),
          };
      const { input, source, capture } = fixture([operation], asynchronous);
      expect(hasUnobservedByteCapture(input, source, capture)).toBe(false);
      const bounded = fixture(
        [
          {
            kind: "constant",
            result: "index",
            value: 3n,
            type: WORD,
            integer: null,
            span: sourceSpan(10022),
          },
          operation,
        ],
        asynchronous,
      );
      expect(hasUnobservedByteCapture(bounded.input, bounded.source, bounded.capture)).toBe(true);
    }
  });
});

/** One already-selected prefix: the producer that fills A, then the private save. */
function prefix(producer: Partial<MachineInstruction> = {}): readonly MachineInstruction[] {
  return Object.freeze([
    Object.freeze({
      ...nop(),
      opcode: "lda" as const,
      mode: "absolute" as const,
      operand: Object.freeze({ kind: "label" as const, label: "global.seed", offset: 0 }),
      ...producer,
    }),
    Object.freeze({
      ...nop(),
      opcode: "sta" as const,
      mode: "storage" as const,
      operand: Object.freeze({ kind: "storage" as const, requestId: "ordinal", offset: 0 }),
    }),
  ]);
}

describe("adjacent private store interleaving", () => {
  // Nothing generated runs between the store and the next instruction, so with
  // every body in the main domain there is no interleaving to exclude.
  it("admits a program whose every reachable body is main-domain only", () => {
    const { input, source } = fixture();
    expect(hasNoAsynchronousInterleaving(input, source)).toBe(true);
  });

  // An initializer runs once from startup, so it carries no domain entry of its
  // own unless something else also reaches it. That absence is not a refusal.
  it("admits an executable initializer with no domain entry of its own", () => {
    const { input, source } = fixture([], false, true);
    expect(hasNoAsynchronousInterleaving(input, source)).toBe(true);
  });

  // An installed handler can run between the two instructions and write the home.
  it("refuses a program that installs an interrupt handler", () => {
    const { input, source } = fixture([], true);
    expect(hasNoAsynchronousInterleaving(input, source)).toBe(false);
  });

  // An equal-looking replacement is not the closed program's own function, so no
  // domain or reachability fact describes it.
  it("refuses a source the closed program does not contain", () => {
    const { input, source } = fixture();
    expect(hasNoAsynchronousInterleaving(input, { ...source })).toBe(false);
  });

  // A handler body may be re-entered, so its own stores prove nothing about what
  // runs between them.
  it("refuses an interrupt entry as the owner", () => {
    const { input, source } = fixture();
    // The replacement must be the program's own function, or the refusal would
    // only prove that an unknown source is rejected, which is tested above.
    const owner = { ...source, entryKind: "interrupt" as const };
    const replaced = {
      ...input,
      program: {
        ...input.program,
        semantic: {
          ...input.program.semantic,
          functions: input.program.semantic.functions.map((fn) => (fn === source ? owner : fn)),
        },
      },
    };
    expect(replaced.program.semantic.functions).toContain(owner);
    expect(hasNoAsynchronousInterleaving(replaced, owner)).toBe(false);
  });

  // Missing domain or context analysis is not evidence of a main-only program.
  it("refuses incomplete domain and interrupt-context facts", () => {
    const { input, source } = fixture();
    for (const program of [
      { ...input.program, executionDomains: undefined },
      { ...input.program, interruptContextAnalysis: undefined },
      {
        ...input.program,
        interruptContextAnalysis: {
          ...input.program.interruptContextAnalysis,
          diagnostics: [projectDiagnostic("E10239", "synthetic", sourceSpan(10030), null, [])],
        },
      },
      { ...input.program, executionDomains: [] },
    ]) {
      expect(hasNoAsynchronousInterleaving({ ...input, program }, source)).toBe(false);
    }
  });
});

describe("ordinary typed comparison producer eligibility", () => {
  // Canonical direct lowering is the reference a build is measured against, so the
  // omission is offered only to the optimized candidate.
  it("refuses the canonical construction, which carries no optimization facts", () => {
    const { input, source } = fixture();
    expect(canOmitComparisonCaptureReload(input, source, prefix())).toBe(false);
  });

  // Shapes that are not one whole named byte load feeding the adjacent save keep
  // their reload, whatever else is true.
  it("refuses a producer that is not a bare whole-byte named load", () => {
    const { input, source } = fixture();
    for (const producer of [
      { operand: Object.freeze({ kind: "immediate" as const, value: 7 }) },
      { mode: "implied" as const, operand: null },
      { opcode: "ldx" as const },
      {
        memory: Object.freeze([
          Object.freeze({
            kind: "read" as const,
            address: 0x3300,
            width: 2 as const,
            volatile: false,
          }),
        ]),
      },
    ]) {
      expect(canOmitComparisonCaptureReload(input, source, prefix(producer))).toBe(false);
    }
    expect(canOmitComparisonCaptureReload(input, source, [])).toBe(false);
    expect(canOmitComparisonCaptureReload(input, undefined, prefix())).toBe(false);
  });
});

/** One plainly addressed named data byte. */
function named(label: string, offset = 0) {
  return Object.freeze({ kind: "label" as const, label, offset });
}

/**
 * The window the omission is offered: a source load, a store elsewhere, then the
 * repeat at the head of the next operation's own instructions.
 */
function repeatWindow(
  overrides: {
    readonly producer?: Partial<MachineInstruction>;
    readonly store?: Partial<MachineInstruction>;
    readonly repeated?: Partial<MachineInstruction>;
    readonly consumer?: readonly MachineInstruction[];
  } = {},
) {
  const producer = Object.freeze({
    ...nop(),
    opcode: "lda" as const,
    mode: "absolute" as const,
    operand: named("global.seed"),
    ...overrides.producer,
  });
  const store = Object.freeze({
    ...nop(),
    opcode: "sta" as const,
    mode: "storage" as const,
    operand: Object.freeze({ kind: "storage" as const, requestId: "value", offset: 0 }),
    ...overrides.store,
  });
  const repeated = Object.freeze({
    ...nop(),
    opcode: "lda" as const,
    mode: "absolute" as const,
    operand: named("global.seed"),
    ...overrides.repeated,
  });
  const consumer = Object.freeze({
    ...nop(),
    opcode: "and" as const,
    mode: "immediate" as const,
    operand: Object.freeze({ kind: "immediate" as const, value: 7 }),
  });
  return Object.freeze({
    instructions: Object.freeze([producer, store]),
    selected: Object.freeze(
      overrides.consumer ? [repeated, ...overrides.consumer] : [repeated, consumer],
    ),
  });
}

/** One raw byte access, which is what distinguishes a volatile read from a typed one. */
const RAW_READ = Object.freeze([
  Object.freeze({ kind: "read" as const, address: 0xd012, width: 1 as const, volatile: true }),
]);

describe("repeated named source load eligibility", () => {
  /**
   * The bundle's presence is the whole question the gate asks of it: the omission
   * belongs to the optimized candidate and never to the canonical reference. Its
   * per-function facts are not consulted, and the end-to-end admission is proved
   * against real builds on every profile by the specification oracle.
   */
  function candidate(input: ReturnType<typeof fixture>["input"]) {
    return {
      ...input,
      optimizationFacts: {
        program: input.program,
        profile: input.profile,
        functions: new Map(),
        mode: "size" as const,
        hasSourceStatusSave: false,
      },
    };
  }

  it("admits one repeat of a named byte across a store to a private home", () => {
    const { input, source } = fixture();
    const { instructions, selected } = repeatWindow();
    expect(canOmitRepeatedSourceLoad(candidate(input), source, instructions, selected)).toBe(true);
  });

  // Canonical direct lowering is the reference a build is measured against, so
  // improving it would move the baseline rather than meet it.
  it("refuses the canonical construction, which carries no optimization facts", () => {
    const { input, source } = fixture();
    const { instructions, selected } = repeatWindow();
    expect(canOmitRepeatedSourceLoad(input, source, instructions, selected)).toBe(false);
  });

  // A generated initializer body has no source function to prove anything about.
  it("refuses an absent source owner", () => {
    const { input } = fixture();
    const { instructions, selected } = repeatWindow();
    expect(canOmitRepeatedSourceLoad(candidate(input), undefined, instructions, selected)).toBe(
      false,
    );
  });

  // Dropping the head of a lone instruction would leave the operation with no
  // generated code at all, which is a different claim from this one.
  it("refuses a lone instruction whose head is the repeat", () => {
    const { input, source } = fixture();
    const { instructions, selected } = repeatWindow();
    expect(canOmitRepeatedSourceLoad(candidate(input), source, instructions, [selected[0]!])).toBe(
      false,
    );
    expect(canOmitRepeatedSourceLoad(candidate(input), source, instructions, [])).toBe(false);
  });

  // An installed handler can run between the two instructions and write the source.
  it("refuses a program that installs an interrupt handler", () => {
    const { input, source } = fixture([], true);
    const { instructions, selected } = repeatWindow();
    expect(canOmitRepeatedSourceLoad(candidate(input), source, instructions, selected)).toBe(false);
  });

  // Each of these is the admitted window with exactly one fact changed, so the
  // refusal names that fact rather than some other barrier reached first.
  it.each([
    ["the earlier instruction is not a load", { producer: { opcode: "ldx" as const } }],
    ["the intervening instruction is not a store", { store: { opcode: "and" as const } }],
    ["the repeat is not a load", { repeated: { opcode: "ldx" as const } }],
    ["the repeat names a different byte", { repeated: { operand: named("global.other") } }],
    [
      "the repeat names another byte of the same object",
      { repeated: { operand: named("global.seed", 1) } },
    ],
    [
      "the store writes the source itself",
      { store: { mode: "absolute" as const, operand: named("global.seed") } },
    ],
    ["the earlier read is a raw access", { producer: { memory: RAW_READ } }],
    ["the repeat is a raw access", { repeated: { memory: RAW_READ } }],
    ["the store is a raw access", { store: { memory: RAW_READ } }],
    [
      "the repeat is reached through an index register",
      { repeated: { mode: "absolute-x" as const } },
    ],
    ["the two reads use different addressing", { producer: { mode: "zero-page" as const } }],
    [
      "the store is reached through an index register",
      { store: { mode: "absolute-x" as const, operand: named("global.other") } },
    ],
    [
      "the source names one byte of an address",
      { producer: { operand: { ...named("global.seed"), addressByte: "low" as const } } },
    ],
    [
      "the source address is resolved by layout",
      {
        producer: {
          operand: { ...named("global.seed"), addressTransform: "block-index" as const },
        },
      },
    ],
    [
      "two private homes carry no stated conflict between them",
      {
        producer: {
          mode: "storage" as const,
          operand: Object.freeze({ kind: "storage" as const, requestId: "base", offset: 0 }),
        },
        repeated: {
          mode: "storage" as const,
          operand: Object.freeze({ kind: "storage" as const, requestId: "base", offset: 0 }),
        },
      },
    ],
  ])("refuses a window where %s", (_reason, overrides) => {
    const { input, source } = fixture();
    const { instructions, selected } = repeatWindow(overrides);
    expect(canOmitRepeatedSourceLoad(candidate(input), source, instructions, selected)).toBe(false);
  });
});

/** One private home operand addressed plainly. */
function home(requestId: string, offset = 0) {
  return Object.freeze({ kind: "storage" as const, requestId, offset });
}

/** The repeat window with a compiler-chosen home as its source. */
function homeWindow(overrides: Parameters<typeof repeatWindow>[0] = {}, source = home("base")) {
  return repeatWindow({
    producer: { mode: "storage", operand: source, ...overrides.producer },
    repeated: { mode: "storage", operand: source, ...overrides.repeated },
    ...(overrides.store === undefined ? {} : { store: overrides.store }),
    ...(overrides.consumer === undefined ? {} : { consumer: overrides.consumer }),
  });
}

describe("repeated private home load eligibility", () => {
  /**
   * The same optimized-candidate gate as above, plus the conflicts allocation was
   * given. Two homes are kept apart by allocation rather than by their operands,
   * so this is the one window whose admission depends on a fact from outside the
   * instructions themselves.
   */
  function candidate(
    input: ReturnType<typeof fixture>["input"],
    interference: readonly { readonly left: string; readonly right: string }[] = [],
  ) {
    return {
      ...input,
      optimizationFacts: {
        program: input.program,
        profile: input.profile,
        functions: new Map(),
        mode: "size" as const,
        hasSourceStatusSave: false,
      },
      storageInterference: interference.map(({ left, right }) =>
        Object.freeze({ left, right, reason: "lifetime" as const }),
      ),
    };
  }

  it("admits one repeat of a home byte across a store to a conflicting home", () => {
    const { input, source } = fixture();
    const { instructions, selected } = homeWindow();
    expect(
      canOmitRepeatedSourceLoad(
        candidate(input, [{ left: "base", right: "value" }]),
        source,
        instructions,
        selected,
      ),
    ).toBe(true);
  });

  // The edge list orders its two ends lexically, which is not the order a caller
  // happens to ask in; the answer must not depend on which end is named first.
  it("admits the same window with the conflict stated the other way round", () => {
    const { input, source } = fixture();
    const { instructions, selected } = homeWindow();
    expect(
      canOmitRepeatedSourceLoad(
        candidate(input, [{ left: "value", right: "base" }]),
        source,
        instructions,
        selected,
      ),
    ).toBe(true);
  });

  // A home read twice while the store writes declared data needs no conflict at
  // all: allocation places a compiler-chosen home away from declared objects.
  it("admits a home read twice across a store to declared data", () => {
    const { input, source } = fixture();
    const { instructions, selected } = homeWindow({
      store: { mode: "absolute", operand: named("global.other") },
    });
    expect(canOmitRepeatedSourceLoad(candidate(input), source, instructions, selected)).toBe(true);
  });

  // Each of these is the admitted window with exactly one fact changed.
  it.each([
    ["no conflict is stated between the two homes", {}, []],
    ["the conflict names an unrelated pair", {}, [{ left: "base", right: "elsewhere" }]],
    [
      "the store writes the source home itself",
      { store: { operand: home("base") } },
      [{ left: "base", right: "value" }],
    ],
    // No conflict graph names a home against itself, so this one is built rather
    // than taken from a real allocation. The barrier is kept for whatever a later
    // pass might hand in: a store to the very home being read ends the window,
    // and that must not become admissible through a conflict list.
    [
      "the stated conflict is the source home against itself",
      { store: { operand: home("base") } },
      [{ left: "base", right: "base" }],
    ],
    [
      "the repeat reads another byte of the same home",
      { repeated: { operand: home("base", 1) } },
      [{ left: "base", right: "value" }],
    ],
    [
      "the repeat reads a different home",
      { repeated: { operand: home("other") } },
      [{ left: "base", right: "value" }],
    ],
    [
      "the repeat reads declared data instead",
      { repeated: { mode: "absolute" as const, operand: named("global.seed") } },
      [{ left: "base", right: "value" }],
    ],
    [
      "the source names one byte of a home address",
      { producer: { operand: { ...home("base"), addressByte: "low" as const } } },
      [{ left: "base", right: "value" }],
    ],
    [
      "the store names one byte of a home address",
      { store: { operand: { ...home("value"), addressByte: "low" as const } } },
      [{ left: "base", right: "value" }],
    ],
    [
      "the store reaches its home through an index register",
      { store: { mode: "absolute-x" as const } },
      [{ left: "base", right: "value" }],
    ],
  ])("refuses a home window where %s", (_reason, overrides, interference) => {
    const { input, source } = fixture();
    const { instructions, selected } = homeWindow(overrides);
    expect(
      canOmitRepeatedSourceLoad(candidate(input, interference), source, instructions, selected),
    ).toBe(false);
  });

  // An installed handler can run between the two instructions and write the home.
  it("refuses a home window in a program that installs an interrupt handler", () => {
    const { input, source } = fixture([], true);
    const { instructions, selected } = homeWindow();
    expect(
      canOmitRepeatedSourceLoad(
        candidate(input, [{ left: "base", right: "value" }]),
        source,
        instructions,
        selected,
      ),
    ).toBe(false);
  });

  // Canonical direct lowering is the reference a build is measured against.
  it("refuses a home window carrying no optimization facts", () => {
    const { input, source } = fixture();
    const { instructions, selected } = homeWindow();
    expect(
      canOmitRepeatedSourceLoad(
        {
          ...input,
          storageInterference: [
            Object.freeze({ left: "base", right: "value", reason: "lifetime" as const }),
          ],
        },
        source,
        instructions,
        selected,
      ),
    ).toBe(false);
  });
});
