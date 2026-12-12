import { describe, expect, it } from "vitest";
import { lowerSource } from "../semantic/block-index-test-support.js";
import { analyzeInterruptContexts } from "../semantic/interrupt-contexts.js";
import { analyzeInterruptDomains } from "../semantic/interrupt-domains.js";
import type { MemoryReadOperation } from "../semantic/operations.js";
import { closeWholeProgram } from "../semantic/whole-program.js";
import { inventoryStorage } from "../storage/inventory.js";
import type { StorageInventory, StorageRequest } from "../storage/storage-types.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { lowerMachineProgram } from "./lower.js";
import { machineCost, machineInstruction } from "./lower-control.js";
import {
  BYTE,
  selectedProfile,
  semanticBlock,
  semanticFunction,
  sourceParameter,
  sourceSpan,
  VOID,
  wholeProgramFor,
  WORD,
} from "./lowering-test-support.js";
import type { MachineFunction, MachineInstruction, MachineProgram } from "./machine-types.js";
import { argumentDelivery, pendingArgumentReads } from "./optimization-argument-delivery.js";

const span = sourceSpan(2);
const first = "caller:retained-value:first";
const second = "caller:argument-stage:second";
const last = "caller:argument-stage:last";
const parameter = "receiver:parameter:";

function access(opcode: string, requestId: string): MachineInstruction {
  return machineInstruction(NMOS_6510, opcode, "storage", { kind: "storage", requestId }, [], span);
}

function literal(opcode: string, value: number): MachineInstruction {
  return machineInstruction(NMOS_6510, opcode, "immediate", { kind: "immediate", value }, [], span);
}

function call(label: string): MachineInstruction {
  return machineInstruction(NMOS_6510, "jsr", "absolute", { kind: "label", label }, [], span);
}

const php = machineInstruction(NMOS_6510, "php", "implied", null, [], span);
const load = access("lda", parameter + "first");
const output = machineInstruction(
  NMOS_6510,
  "sta",
  "absolute",
  { kind: "absolute", value: 0xc120 },
  [
    {
      kind: "write",
      address: { kind: "absolute", value: 0xc120 },
      width: 1,
      volatile: true,
      order: 0,
    },
  ],
  span,
);

/** The internal branch supplies the same byte, but an external call need not. */
function retry(target: string): MachineFunction["blocks"] {
  return [
    {
      label: "retry",
      instructions: [load],
      terminator: {
        kind: "branch",
        opcode: "bne",
        target,
        fallthrough: "exit",
        uses: { registers: [], flags: ["z"] },
        cost: machineCost(NMOS_6510, "bne", "relative"),
      },
    },
    { label: "exit", instructions: [], terminator: { kind: "return" } },
  ];
}

/** Call the cleanup directly so another recipe rejecting the program cannot pass a refusal. */
function deliver(
  producers: readonly MachineInstruction[],
  stages: readonly string[],
  entry: readonly MachineInstruction[],
  target = "receiver",
  retryEntry?: "entry" | "receive",
  raw?: { read: MemoryReadOperation; address: number; write?: number },
) {
  const parameters = stages.map((_, i) => sourceParameter(30 + i, BYTE));
  const destination = semanticFunction(20, "receiver", parameters, VOID, [
    semanticBlock(
      "receive",
      raw?.write === undefined
        ? []
        : [
            {
              kind: "constant",
              result: "out",
              value: BigInt(raw.write),
              type: WORD,
              integer: null,
              span,
            },
            { kind: "constant", result: "ten", value: 10n, type: BYTE, integer: null, span },
            {
              kind: "memory-write",
              address: "out",
              value: "ten",
              width: 1,
              volatile: true,
              byteOrder: "low-first",
              span,
            },
          ],
      { kind: "return", value: null },
    ),
  ]);
  const source = semanticFunction(1, "caller", [], VOID, [
    semanticBlock(
      "entry",
      [
        ...stages
          .filter((result) => result !== raw?.read.result)
          .map((result) => ({
            kind: "constant" as const,
            type: BYTE,
            integer: null,
            value: 0n,
            span,
            result,
          })),
        ...(raw
          ? [
              {
                kind: "constant" as const,
                result: raw.read.address,
                value: BigInt(raw.address),
                type: WORD,
                integer: null,
                span,
              },
              raw.read,
            ]
          : []),
        {
          kind: "call",
          result: null,
          callee: destination.id,
          arguments: stages,
          type: VOID,
          span,
        },
      ],
      { kind: "return", value: null },
    ),
  ]);
  const profile = selectedProfile();
  const root = wholeProgramFor([source, destination]);
  const program = {
    ...root,
    executionDomains: analyzeInterruptDomains(root.semantic, root.roots, root.callGraph).functions,
    interruptContextAnalysis: analyzeInterruptContexts(root, profile.storage),
  };
  const inventory = inventoryStorage(program, { preferZeroPage: true });
  const requests = inventory.requests.map((request) => ({
    ...request,
    id: parameter + parameters.findIndex((p) => p.id === request.binding),
  }));
  const requiredStorage = stages.map(
    (id, i): StorageRequest => ({
      id,
      owner: source.id,
      bytes: 1,
      alignment: 1,
      binding: null,
      type: BYTE,
      region: "ram",
      storageClass: "temporary",
      domain: "main",
      value: `retained-value:${id}`,
      source: span,
      reason: "Saved argument",
      lifetime: {
        function: source.id,
        value: id,
        definition: { block: "entry", operation: i },
        liveAt: [{ block: "entry", operation: stages.length }],
        callsCrossed: [span],
      },
    }),
  );
  const instructions = [
    ...producers,
    ...stages.flatMap((id, index) => [access("lda", id), access("sta", parameter + index)]),
    call(target),
  ];
  const caller: MachineFunction = {
    id: "caller",
    sourceFunction: source.id,
    blocks: [
      { label: "entry", instructions, terminator: { kind: "return" } },
      ...(retryEntry === "entry" ? retry(retryEntry) : []),
    ],
  };
  const receiver: MachineFunction = {
    id: "receiver",
    sourceFunction: destination.id,
    blocks: [
      { label: "receive", instructions: entry, terminator: { kind: "return" } },
      ...(retryEntry === "receive" ? retry(retryEntry) : []),
    ],
  };
  const functions = [caller, receiver];
  const draft: MachineProgram = {
    functions,
    startup: { id: "startup", blocks: [] },
    data: [],
    storageProfile: profile.storage,
    requiredStorage,
  };
  const initial: StorageInventory = { ...inventory, requests };
  const run = (machine = draft, declarations = initial) =>
    argumentDelivery(
      functions,
      (fn) => (fn === caller ? source : destination),
      machine,
      declarations,
    );
  const result = run();
  const actual = result.functions[0]!.blocks[0]!.instructions;
  return { caller, actual, applied: result.applied, run, draft, initial };
}

describe("argument delivery and live entry state", () => {
  const adjusted = [
    call("adjust"),
    access("sta", first),
    literal("lda", 0x80),
    access("sta", second),
  ];

  it.each([
    ["saved status", [php]],
    ["accumulator comparison", [literal("cmp", 0)]],
    ["index load only", [literal("ldx", 0), output]],
    ["removable parameter copy", [load, access("sta", "receiver:local:copy"), php]],
  ] as const)("retains the last pair on %s and claims no savings", (_name, entry) => {
    const result = deliver(adjusted, [first, second], entry);
    expect(result.actual).toBe(result.caller.blocks[0]!.instructions);
    expect(result.applied).toEqual([]);
  });

  it("uses the ordered output's accumulator load only at its actual entry", () => {
    const result = deliver(adjusted, [first, second], [load, output]);
    expect(result.actual.map((item) => item.opcode)).toEqual([
      "jsr",
      "sta",
      "lda",
      "sta",
      "lda",
      "sta",
      "jsr",
    ]);
    expect(result.actual[3]?.operand).toMatchObject({
      requestId: parameter + 1,
    });
    expect(result.applied[0]?.changed.map((site) => site.index)).toEqual([6, 7]);
    expect(deliver(adjusted, [first, second], [load, output], "unknown").applied).toEqual([]);
  });

  it("does not rely on an entry reload that a returning branch can forward", () => {
    const result = deliver(adjusted, [first, second], [load, output], "receiver", "receive");
    expect(result.applied).toEqual([]);
  });

  it("keeps the reload when the caller's entry producer can disappear", () => {
    const producers = [load, access("sta", first)];
    expect(deliver(producers, [first], [php]).applied).toHaveLength(1);
    const result = deliver(producers, [first], [php], "receiver", "entry");
    expect(result.actual).toBe(result.caller.blocks[0]!.instructions);
    expect(result.applied).toEqual([]);
  });

  it("requires the add's own accumulator load after a removable copy and index setup", () => {
    const prefix = [load, access("sta", "receiver:local:copy"), literal("ldy", 2)];
    const add = [machineInstruction(NMOS_6510, "clc", "implied", null), literal("adc", 1)];
    const result = deliver(adjusted, [first, second], [...prefix, load, ...add]);
    expect(result.actual[3]?.operand).toMatchObject({
      requestId: parameter + 1,
    });
    expect(deliver(adjusted, [first, second], [...prefix, ...add]).applied).toEqual([]);
  });

  it("keeps the original first stage across a nested call even if entry kills A/N/Z", () => {
    const result = deliver(
      [literal("lda", 1), access("sta", first), call("adjust"), access("sta", second)],
      [first, second],
      [load, output],
    );
    expect(result.applied).toEqual([]);
  });

  it("directly delivers both bytes when the last sample supplies the saved status", () => {
    const result = deliver(
      [literal("lda", 1), access("sta", first), literal("lda", 0), access("sta", second)],
      [first, second],
      [php],
    );
    expect(result.actual.map((item) => item.opcode)).toEqual(["lda", "sta", "lda", "sta", "jsr"]);
    expect(result.actual[1]?.operand).toMatchObject({
      requestId: parameter + 0,
    });
    expect(result.actual[3]?.operand).toMatchObject({
      requestId: parameter + 1,
    });
  });

  it("does not use a disappearing middle load as proof of the last byte", () => {
    const result = deliver(
      [...adjusted, literal("lda", 0), access("sta", last)],
      [first, second, last],
      [php],
    );
    expect(result.applied[0]?.changed.map((site) => site.index)).toEqual([8, 9]);
    expect(result.actual[3]?.operand).toMatchObject({
      requestId: parameter + 1,
    });
    expect(result.actual.at(-3)?.operand).toMatchObject({ requestId: last });
    expect(result.actual.at(-2)?.operand).toMatchObject({
      requestId: parameter + 2,
    });
  });

  it("retains a reload after an index load changes flags but leaves A alone", () => {
    const result = deliver(
      [literal("lda", 0), access("sta", second), literal("ldx", 0x80)],
      [second],
      [php],
    );
    expect(result.applied).toEqual([]);
  });

  it("keeps ordinary delivery when an empty receiver has no entry state consumer", () => {
    const result = deliver(adjusted, [first, second], []);
    expect(result.actual.map((item) => item.opcode)).toEqual([
      "jsr",
      "sta",
      "lda",
      "sta",
      "lda",
      "sta",
      "jsr",
    ]);
  });
});

/** Exercise planned and late stage identities on the real unoptimized lowering path. */
function lowerCaller(text: string) {
  const source = lowerSource(text);
  if (source.kind !== "complete") throw new Error(JSON.stringify(source.diagnostics));
  const profile = selectedProfile();
  const closed = closeWholeProgram(source.program, profile.interrupts, profile.storage);
  if (closed.kind !== "complete") throw new Error(JSON.stringify(closed.diagnostics));
  const logicalStorage = inventoryStorage(closed.program);
  const result = lowerMachineProgram({ program: closed.program, logicalStorage, profile });
  if (result.kind !== "complete") throw new Error(result.reason);
  return result;
}

describe("argument delivery before storage placement", () => {
  const producers = [
    literal("lda", 1),
    access("sta", first),
    literal("lda", 0),
    access("sta", second),
  ];

  it("counts late requests and overlapping zero-page reservations only once", () => {
    const { run, draft } = deliver(producers, [first, second], [load, output]);
    const narrow = {
      ...draft,
      storageProfile: {
        ...selectedProfile().storage,
        zeroPage: [
          { start: 2, end: 3 },
          { start: 3, end: 3 },
        ],
      },
    };
    expect(run(narrow).applied[0]?.changed).toHaveLength(4);
    const extra = {
      ...draft.requiredStorage[0]!,
      id: "late",
      region: "zero-page-preferred" as const,
    };
    expect(run({ ...narrow, requiredStorage: [...draft.requiredStorage, extra] }).applied).toEqual(
      [],
    );
    expect(
      run({
        ...draft,
        requiredStorage: [...draft.requiredStorage, draft.requiredStorage[0]!],
      }).applied,
    ).toEqual([]);
    expect(
      run({
        ...narrow,
        storageProfile: { ...narrow.storageProfile, ram: [{ start: 3, end: 0xcfff }] },
      }).applied,
    ).toEqual([]);
  });

  it("keeps the stage if the producer writes a different byte", () => {
    const shifted = {
      ...producers[1]!,
      operand: { kind: "storage" as const, requestId: first, offset: 1 },
    };
    expect(deliver([producers[0]!, shifted], [first], [load, output]).applied).toEqual([]);
  });

  it.each([
    ["wrong sampled value", { value: "retained-value:other" }],
    ["stale source", { source: sourceSpan(90) }],
    ["non-private byte", { persistent: true }],
    ["wide stage", { bytes: 2 }],
    ["possible zero-page stage", { region: "zero-page-preferred" }],
  ] as const)("retains a stage with %s", (_reason, change) => {
    const { run, draft, applied } = deliver(producers.slice(0, 2), [first], [load, output]);
    expect(applied).toHaveLength(1);
    expect(
      run({
        ...draft,
        requiredStorage: [{ ...draft.requiredStorage[0]!, ...change }],
      }).applied,
    ).toEqual([]);
  });

  it("requires the actual receiver binding and overlapping entry lifetimes for simultaneous stores", () => {
    const { run, draft, initial, applied } = deliver(producers, [first, second], [load, output]);
    expect(applied[0]?.changed).toHaveLength(4);
    const [a, b] = initial.requests;
    for (const changed of [
      { ...a!, binding: b!.binding },
      { ...a!, lifetime: { ...a!.lifetime, liveAt: [] } },
    ]) {
      expect(run(draft, { ...initial, requests: [changed, b!] }).applied).toEqual([]);
    }
  });

  it("refuses an intervening symbolic read without a lifetime crossing this exact call", () => {
    const { draft, run } = deliver(
      [...producers.slice(0, 2), access("lda", "local")],
      [first],
      [load, output],
    );
    const local = {
      ...draft.requiredStorage[0]!,
      id: "local",
      region: "zero-page-preferred" as const,
    };
    expect(
      run({ ...draft, requiredStorage: [...draft.requiredStorage, local] }).applied,
    ).toHaveLength(1);
    const expired = {
      ...local,
      lifetime: { ...local.lifetime, callsCrossed: [sourceSpan(92)] },
    };
    expect(run({ ...draft, requiredStorage: [...draft.requiredStorage, expired] }).applied).toEqual(
      [],
    );
  });

  /** One source sample, including the independent address and effect records. */
  function fixedInput(address: number) {
    const read: MemoryReadOperation = {
      kind: "memory-read",
      result: second,
      address: "address",
      width: 1,
      byteOrder: "low-first",
      volatile: true,
      type: BYTE,
      integer: null,
      span,
    };
    const operand = { kind: "absolute" as const, value: address };
    const sample: MachineInstruction = {
      ...machineInstruction(
        NMOS_6510,
        "lda",
        "absolute",
        operand,
        [
          {
            kind: "read",
            address: operand,
            width: 1,
            volatile: true,
            order: 0,
          },
        ],
        span,
      ),
      observerOrigins: [
        {
          kind: "raw",
          recipe: "raw-fixed",
          operation: read,
          addressInput: { kind: "constant", value: address, bytes: 2 },
          position: 0,
          length: 1,
          byte: 0,
        },
      ],
    };
    return { read, sample };
  }

  it("keeps the first argument private across an indexed or unproved load", () => {
    const address = 0xc102;
    const { read, sample } = fixedInput(address);
    const probe = (instruction: MachineInstruction, sourceAddress = address) =>
      deliver(
        [...producers.slice(0, 2), instruction, producers[3]!],
        [first, second],
        [load, output],
        "receiver",
        undefined,
        { read, address: sourceAddress },
      ).applied;
    expect(probe(sample)[0]?.changed).toHaveLength(4);
    expect(probe({ ...sample, mode: "absolute-x" })).toEqual([]);
    expect(probe({ ...sample, observerOrigins: [] })).toEqual([]);
    expect(probe({ ...sample, memory: [] })).toEqual([]);
    expect(probe(sample, 2)).toEqual([]);
    const origin = sample.observerOrigins![0]!;
    for (const mismatch of [
      { operation: { ...read } },
      { byte: 1 },
      { position: 1 },
      { length: 2 },
      { addressInput: { kind: "constant", value: 2, bytes: 2 } },
    ] as const) {
      expect(probe({ ...sample, observerOrigins: [{ ...origin, ...mismatch }] })).toEqual([]);
    }
    const effect = sample.memory[0]!;
    for (const mismatch of [
      { address: { kind: "absolute", value: 2 } },
      { kind: "write" },
      { order: 1 },
      { width: 2 },
    ] as const) {
      expect(probe({ ...sample, memory: [{ ...effect, ...mismatch }] })).toEqual([]);
    }
  });

  it("protects the surviving writer even when pressure prevents early delivery", () => {
    const address = 2;
    const { read, sample } = fixedInput(address);
    const { draft, initial, run, actual } = deliver(
      [...producers.slice(0, 2), sample, producers[3]!],
      [first, second],
      [load, output],
      "receiver",
      undefined,
      { read, address },
    );
    const storage = selectedProfile().storage;
    const collect = (instructions: readonly MachineInstruction[], requests = initial.requests) => {
      const [caller, receiver] = draft.functions;
      const block = { ...caller!.blocks[0]!, instructions };
      return pendingArgumentReads(
        { ...initial, requests },
        [{ ...caller!, blocks: [block] }, receiver!],
        storage,
        true,
      );
    };
    const exclusions = collect(actual);
    expect(exclusions).toEqual([{ requestId: parameter + 0, addresses: [address] }]);
    expect(Object.isFrozen(exclusions)).toBe(true);
    expect(Object.isFrozen(exclusions?.[0])).toBe(true);
    expect(Object.isFrozen(exclusions?.[0]?.addresses)).toBe(true);
    const narrow = { ...storage, zeroPage: [{ start: 2, end: 3 }] };
    const staged = run({ ...draft, storageProfile: narrow });
    expect(staged.applied).toEqual([]);
    const stages = [...initial.requests, ...draft.requiredStorage];
    expect(collect(staged.functions[0]!.blocks[0]!.instructions, stages)).toEqual([
      { requestId: first, addresses: [address] },
    ]);

    // Missing or damaged facts after projection must not mean "no exclusions".
    const [value, writer, input, ...tail] = actual;
    expect(collect(actual, initial.requests.slice(1))).toBeNull();
    expect(collect([value!, writer!, ...tail])).toBeNull();
    expect(collect([value!, writer!, { ...input!, memory: [] }, ...tail])).toBeNull();
    for (const change of [
      { opcode: "stx" },
      { opcode: "inc" },
      { source: sourceSpan(43) },
      { mode: "absolute-x" },
      { operand: { kind: "storage", requestId: parameter + 0, offset: 1 } },
    ] as const)
      expect(collect([value!, { ...writer!, ...change }, input!, ...tail])).toBeNull();
  });

  it("protects the planned result of one call across the next argument's read", () => {
    const result = lowerCaller(`module Game;
      function adj(v: byte): byte { return v + 1; }
      function deliver(a: byte, b: byte): void { poke($C120, a); poke($C121, b); }
      function main(): void { deliver(adj(peek($C100)), adj(peek($C102))); }`);
    const stage = result.inventory.requests.find((r) => r.storageClass === "return-stage");
    if (!stage) throw new Error("Missing first call result");
    expect(result.binder.pendingReads).toContainEqual({
      requestId: stage.id,
      addresses: [0xc102],
    });
    const requests = result.inventory.requests.map((r) =>
      r === stage ? { ...stage, value: "different-result" } : r,
    );
    expect(
      pendingArgumentReads(
        { ...result.inventory, requests },
        result.program.functions,
        selectedProfile().storage,
        false,
      ),
    ).toBeNull();
  });

  it("counts startup saves before allowing a read at the first free byte", () => {
    const { program, inventory, binder } = lowerCaller(`module Game;
      function deliver(a: byte, b: byte, c: byte): void {
        poke($C120, a); poke($C121, b); poke($C122, c);
      }
      function main(): void { deliver(peek($C100), peek($0AD9), peek($0002)); }`);
    // The full returning image occupies $0801–$0AA7; the 49-byte save
    // area ends at $0AD8. The next byte is available to a private stage.
    expect(binder.pendingReads?.some((r) => r.addresses.includes(0xad9))).toBe(true);
    const [entry, restore] = program.startup.blocks;
    const grown = {
      ...program.startup,
      blocks: [{ ...entry!, instructions: [...entry!.instructions, php] }, restore!],
    };
    const collect = (startup: MachineFunction, relied = false) =>
      pendingArgumentReads(
        inventory,
        program.functions,
        selectedProfile().storage,
        false,
        startup,
        relied,
      );
    expect(collect(grown)).toBeUndefined();
    expect(collect({ ...program.startup, blocks: [entry!] })).toBeUndefined();
    expect(collect(grown, true)).toBeNull();
  });

  it.each([2, 3, 0x0aee, 0x0af0, 0xd000])(
    "keeps ordinary delivery and placement when a receiver can write $%i",
    (write) => {
      const { read, sample } = fixedInput(2);
      const check = (address: number) => {
        const { actual, draft, initial } = deliver(
          [call("adjust"), access("sta", first), sample, producers[3]!],
          [first, second],
          [php],
          "receiver",
          undefined,
          { read, address: 2, write: address },
        );
        const pending = pendingArgumentReads(
          { ...initial, requests: [...initial.requests, ...draft.requiredStorage] },
          draft.functions,
          selectedProfile().storage,
          true,
        );
        return { actual: actual.map(({ opcode }) => opcode), pending };
      };
      expect(check(0xc120).actual).toHaveLength(9);
      const ordinary = check(write);
      expect(ordinary.actual).toEqual(["jsr", "sta", "lda", "sta", "lda", "sta", "jsr"]);
      expect(ordinary.pending).toBeUndefined();
    },
  );

  it("does not retarget across an unaccounted interrupt root", () => {
    const { run, initial, draft, applied } = deliver(producers, [first, second], [load, output]);
    expect(applied).toHaveLength(1);
    const program = initial.program;
    const root = {
      kind: "interrupt" as const,
      function: program.semantic.main,
      domain: "irq" as const,
      variant: "c64_kernal_cinv_chain",
    };
    expect(
      run(draft, {
        ...initial,
        program: { ...program, roots: [...program.roots, root] },
      }).applied,
    ).toEqual([]);
  });
});
