import { describe, expect, it } from "vitest";
import type { BindingId, SemanticType } from "../frontend/semantic-types.js";
import type { SemanticBlock, SemanticFunction, SemanticOperation } from "../semantic/operations.js";
import type { ValueLifetime, WholeProgram } from "../semantic/whole-program.js";
import { closeStorage } from "./closure.js";
import type {
  StorageInventory,
  StorageProfile,
  StorageRequest,
  StorageBinder,
} from "./storage-types.js";

/** Supply synthetic platform facts only to test root accounting, not startup instruction legality. */
function startupBinder(heldBytes: number, transientPeakBytes: number): StorageBinder {
  return {
    candidateRequestIds: [],
    helperCalls: [],
    startupStack: { heldBytes, transientPeakBytes },
    discover: () => [],
  };
}

const BYTE: SemanticType = Object.freeze({ kind: "scalar", name: "byte" });

function binding(start: number): BindingId {
  const span = Object.freeze({ sourceId: "src/closure-impl.blend", start, end: start + 1 });
  return Object.freeze({ sourceId: span.sourceId, span });
}

function fn(id: BindingId): SemanticFunction {
  const block: SemanticBlock = Object.freeze({
    id: `entry:${id.span.start}`,
    operations: Object.freeze([]),
    terminator: Object.freeze({ kind: "return", value: null }),
  });
  return Object.freeze({
    id,
    parameters: Object.freeze([]),
    result: Object.freeze({ kind: "scalar", name: "void" }),
    entry: block.id,
    blocks: Object.freeze([block]),
    source: id.span,
  });
}

function lifetime(owner: BindingId, value: string, operation = 1): ValueLifetime {
  return Object.freeze({
    function: owner,
    value,
    definition: Object.freeze({ block: `entry:${owner.span.start}`, operation: 0 }),
    liveAt: Object.freeze([Object.freeze({ block: `entry:${owner.span.start}`, operation })]),
    callsCrossed: Object.freeze([]),
  });
}

function request(owner: BindingId, id: string, bytes = 1, operation = 1): StorageRequest {
  return Object.freeze({
    id,
    storageClass: "helper-scratch",
    owner,
    binding: null,
    value: id,
    type: BYTE,
    bytes,
    alignment: 1,
    region: "ram",
    lifetime: lifetime(owner, id, operation),
    source: owner.span,
    reason: "Focused closure case",
  });
}

function inventory(
  functions: readonly SemanticFunction[],
  requests: readonly StorageRequest[] = [],
  results: StorageInventory["results"] = [],
): StorageInventory {
  const main = functions[0]!.id;
  const callees = functions.slice(1).map(({ id }) => id);
  const callGraph = functions.map(({ id }, index) =>
    Object.freeze({
      function: id,
      callees: Object.freeze(index + 1 < functions.length ? [functions[index + 1]!.id] : []),
    }),
  );
  return Object.freeze({
    program: Object.freeze({
      semantic: Object.freeze({
        main,
        globals: Object.freeze([]),
        functions: Object.freeze(functions),
        assets: Object.freeze([]),
        initializerOrder: Object.freeze([]),
      }),
      roots: Object.freeze([
        Object.freeze({ kind: "startup" as const }),
        Object.freeze({ kind: "main" as const, function: main }),
      ]),
      callGraph: Object.freeze(callGraph),
      effects: Object.freeze([]),
      lifetimes: Object.freeze([]),
      reachableFunctions: Object.freeze([main, ...callees]),
      reachableAssets: Object.freeze([]),
    }),
    requests: Object.freeze(requests),
    results: Object.freeze(results),
  });
}

function profile(capacity = 16): StorageProfile {
  return Object.freeze({
    profileId: "test-profile",
    zeroPage: Object.freeze([]),
    ram: Object.freeze([Object.freeze({ start: 0x4000, end: 0x4000 })]),
    hardwareStackCapacity: capacity,
    hardwareStackReserve: 2,
    interruptStackBytes: 3,
  });
}

describe("pending input bytes during storage closure", () => {
  const main = fn(binding(409));
  const start = 0x4000;
  const first = {
    ...request(main.id, "first"),
    storageClass: "temporary" as const,
  };
  const last = { ...first, id: "last", lifetime: lifetime(main.id, "last") };
  const space = { ...profile(), ram: [{ start, end: start + 1 }] };
  const source = inventory([main], [first]);
  const binder = { ...startupBinder(0, 0), candidateRequestIds: [last.id] };

  it("reports a contradictory input proof before capacity or discovery can hide it", () => {
    for (const ram of [space.ram, []]) {
      const result = closeStorage(
        source,
        { ...space, ram },
        {
          ...binder,
          pendingReads: null,
          discover: () => {
            throw new Error("Cannot discover homes without the input proof");
          },
        },
      );
      expect(result).toEqual({ kind: "error", reason: "nonconvergent" });
    }
  });

  it("backtracks across an earlier home after discovering a constrained stage", () => {
    const addresses = [start + 1];
    const seen: number[][] = [];
    const closed = closeStorage(source, space, {
      ...binder,
      pendingReads: [{ requestId: last.id, addresses }],
      discover: (placement) => {
        seen.push(placement.homes.map(({ address }) => address));
        // Discovery cannot change which input the later stage must protect.
        addresses[0] = start;
        return [last];
      },
    });
    expect(closed.kind).toBe("complete");
    expect(seen).toEqual([[start], [start + 1, start]]);
  });

  it("applies the same exclusion when trailing RAM moves onto the sampled byte", () => {
    const fixed = {
      ...startupBinder(0, 0),
      pendingReads: [{ requestId: first.id, addresses: [start + 1] }],
    };
    const provisional = closeStorage(source, space, fixed);
    if (provisional.kind !== "complete") throw new Error("Missing provisional home");
    expect(provisional.certificate.homes[0]?.address).toBe(start);
    const shifted = { ...space, ram: [{ start: start + 1, end: start + 2 }] };
    const final = closeStorage(provisional.inventory, shifted, fixed);
    if (final.kind !== "complete") throw new Error("Missing final home");
    expect(final.certificate.homes[0]?.address).toBe(start + 2);
    expect(
      closeStorage(source, { ...space, ram: [{ start: start + 1, end: start + 1 }] }, fixed),
    ).toEqual({ kind: "error", reason: "resource", requestId: first.id });
  });

  it("never certifies a stale, missing, duplicate or invalid exclusion", () => {
    const valid = { requestId: first.id, addresses: [start] };
    for (const pendingReads of [
      [valid, valid],
      [{ ...valid, requestId: "unknown" }],
      [{ ...valid, requestId: last.id }],
      ...[[], [-1], [1.5], [65536], [2, 2], [3, 2]].map((addresses) => [{ ...valid, addresses }]),
    ]) {
      expect(closeStorage(source, space, { ...binder, pendingReads })).toEqual({
        kind: "error",
        reason: "nonconvergent",
      });
    }
  });
});

/** Construct only the supplied graph through real closure's selected helper conflicts. */
function weightedGraphClosure(
  weights: readonly number[],
  pairs: readonly (readonly [number, number])[],
  regions: readonly StorageRequest["region"][] = weights.map(() => "ram"),
) {
  const main = fn(binding(600));
  const requests = weights.map((bytes, index) => ({
    ...request(main.id, `v${index}`, bytes, index + 1),
    region: regions[index]!,
  }));
  return closeStorage(
    inventory([main], requests),
    {
      ...profile(),
      ram: [{ start: 0x5000, end: 0x50ff }],
      zeroPage: [{ start: 0x40, end: 0x7f }],
    },
    {
      candidateRequestIds: [],
      helperCalls: pairs.map(([left, right], index) => ({
        id: `edge:${index}`,
        caller: main.id,
        liveRequestIds: [`v${left}`],
        helperRequestIds: [`v${right}`],
        stackBytes: 0,
      })),
      discover: () => [],
    },
  );
}

/** Independently enumerate all subsets; no coloring or search-bound logic is reused. */
function subsetCliquePeak(
  weights: readonly number[],
  pairs: readonly (readonly [number, number])[],
) {
  let peak = 0;
  for (let subset = 0; subset < 2 ** weights.length; subset += 1) {
    const members = weights.map((_weight, index) => index).filter((index) => subset & (1 << index));
    const clique = members.every((left, index) =>
      members.slice(index + 1).every((right) => pairs.some(([a, b]) => a === left && b === right)),
    );
    if (clique)
      peak = Math.max(
        peak,
        members.reduce((sum, index) => sum + weights[index]!, 0),
      );
  }
  return peak;
}

describe("static storage closure implementation", () => {
  it.each(
    [
      [1, 10],
      [9, 10, 1],
      [0, 10, 0],
    ].map((weights) => ({ weights })),
  )(
    "should keep the heaviest independent request when ordered weights are $weights",
    ({ weights }) => {
      const result = weightedGraphClosure(weights, []);
      expect(result).toMatchObject({
        kind: "complete",
        certificate: { peakBytes: { ram: 10, zeroPage: 0 } },
      });
    },
  );

  it("should report clique demand rather than physical coloring volume on an odd cycle", () => {
    const result = weightedGraphClosure(
      [1, 1, 1, 1, 1],
      [
        [0, 1],
        [0, 4],
        [1, 2],
        [2, 3],
        [3, 4],
      ],
    );
    expect(result).toMatchObject({
      kind: "complete",
      certificate: { peakBytes: { ram: 2, zeroPage: 0 }, staticBytes: { ram: 3, zeroPage: 0 } },
    });
  });

  it("should match independent subset enumeration for every five-vertex weighted graph", () => {
    const weights = [0, 1, 2, 4, 3];
    const possible: [number, number][] = [];
    for (let left = 0; left < weights.length; left += 1)
      for (let right = left + 1; right < weights.length; right += 1) possible.push([left, right]);
    for (let graph = 0; graph < 2 ** possible.length; graph += 1) {
      const pairs = possible.filter((_pair, index) => graph & (1 << index));
      const result = weightedGraphClosure(weights, pairs);
      expect(result, `graph ${graph}`).toMatchObject({
        kind: "complete",
        certificate: { peakBytes: { ram: subsetCliquePeak(weights, pairs), zeroPage: 0 } },
      });
    }
  });

  it("should compute weighted peaks independently for final RAM and zero-page homes", () => {
    const result = weightedGraphClosure(
      [5, 2, 7, 3],
      [
        [0, 1],
        [0, 2],
        [0, 3],
        [1, 2],
        [1, 3],
        [2, 3],
      ],
      ["ram", "zero-page-required", "ram", "zero-page-required"],
    );
    expect(result).toMatchObject({
      kind: "complete",
      certificate: { peakBytes: { ram: 12, zeroPage: 5 }, staticBytes: { ram: 12, zeroPage: 5 } },
    });
  });

  it.each([false, true])("counts only live saves at a direct call (nested=%s)", (nested) => {
    const called = { ...fn(binding(503)), statusStackPeak: 3 };
    const main = fn(binding(501));
    const call: SemanticOperation = {
      kind: "call",
      callee: called.id,
      result: null,
      arguments: [],
      type: { kind: "scalar", name: "void" },
      span: binding(502).span,
    };
    const save: SemanticOperation = { kind: "cpu-control", control: "asm_php", span: main.source };
    const restore: SemanticOperation = { ...save, control: "asm_plp" };
    const operations = nested ? [save, call, restore] : [save, restore, call];
    const caller = { ...main, statusStackPeak: 1, blocks: [{ ...main.blocks[0]!, operations }] };
    const result = closeStorage(inventory([caller, called]), profile(), () => []);
    expect(result).toMatchObject({
      kind: "complete",
      certificate: { hardwareStackProgramPeak: nested ? 6 : 5 },
    });
  });

  it.each([false, true])("counts only live saves at a selected helper (nested=%s)", (nested) => {
    const main = fn(binding(510));
    const source = binding(511).span;
    const operation: SemanticOperation = {
      kind: "binary",
      operator: "*",
      left: "a",
      right: "b",
      result: "c",
      type: BYTE,
      span: source,
    };
    const save: SemanticOperation = { kind: "cpu-control", control: "asm_php", span: main.source };
    const restore: SemanticOperation = { ...save, control: "asm_plp" };
    const operations = nested ? [save, operation, restore] : [save, restore, operation];
    const caller = { ...main, statusStackPeak: 1, blocks: [{ ...main.blocks[0]!, operations }] };
    const result = closeStorage(inventory([caller]), profile(), {
      candidateRequestIds: [],
      discover: () => [],
      helperCalls: [
        {
          id: "multiply",
          caller: main.id,
          source,
          liveRequestIds: [],
          helperRequestIds: [],
          stackBytes: 2,
        },
      ],
    });
    expect(result).toMatchObject({
      kind: "complete",
      certificate: { hardwareStackProgramPeak: nested ? 3 : 2 },
    });
  });

  it("closes a discovered aggregate snapshot and pointer before final emission", () => {
    const main = fn(binding(110));
    const array: SemanticType = Object.freeze({
      kind: "array",
      element: BYTE,
      length: 300,
      size: 300,
    });
    const snapshot: StorageRequest = Object.freeze({
      ...request(main.id, "aggregate-snapshot", 300),
      storageClass: "temporary",
      type: array,
    });
    const pointer: StorageRequest = Object.freeze({
      ...request(main.id, "aggregate-pointer", 2),
      storageClass: "pointer",
      region: "zero-page-required",
    });
    const storage: StorageProfile = Object.freeze({
      ...profile(),
      zeroPage: Object.freeze([Object.freeze({ start: 0x40, end: 0x41 })]),
      ram: Object.freeze([Object.freeze({ start: 0x4000, end: 0x412b })]),
    });
    const rounds: number[] = [];
    const result = closeStorage(inventory([main]), storage, {
      candidateRequestIds: Object.freeze([snapshot.id, pointer.id]),
      helperCalls: Object.freeze([]),
      discover: (_placement, round) => {
        rounds.push(round);
        return Object.freeze([snapshot, pointer]);
      },
    });
    expect(rounds).toEqual([0, 1]);
    expect(result).toMatchObject({
      kind: "complete",
      certificate: {
        closed: true,
        staticBytes: { ram: 300, zeroPage: 2 },
      },
    });
    if (result.kind !== "complete") throw new Error("Expected aggregate closure");
    expect(result.certificate.homes.map(({ requestId }) => requestId)).toEqual(
      expect.arrayContaining([snapshot.id, pointer.id]),
    );

    const undeclared = closeStorage(inventory([main]), storage, {
      candidateRequestIds: Object.freeze([snapshot.id]),
      helperCalls: Object.freeze([]),
      discover: () => Object.freeze([snapshot, pointer]),
    });
    expect(undeclared).toEqual({ kind: "error", reason: "nonconvergent" });
    expect(undeclared).not.toHaveProperty("certificate");
  });

  it("adds one late request, stabilizes, and emits deterministic provisional evidence", () => {
    const main = fn(binding(1));
    const late = request(main.id, "late");
    const initial = inventory([main]);
    const rounds: number[] = [];
    const discover = (_placement: object, round: number): readonly StorageRequest[] => {
      rounds.push(round);
      return Object.freeze([late]);
    };

    const first = closeStorage(initial, profile(), {
      candidateRequestIds: Object.freeze([late.id]),
      helperCalls: Object.freeze([]),
      discover,
    });
    const second = closeStorage(initial, profile(), {
      candidateRequestIds: Object.freeze([late.id]),
      helperCalls: Object.freeze([]),
      discover: () => Object.freeze([late]),
    });

    expect(rounds).toEqual([0, 1]);
    expect(first).toEqual(second);
    expect(first).toMatchObject({
      kind: "complete",
      certificate: {
        profileId: "test-profile",
        staticBytes: { ram: 1, zeroPage: 0 },
        peakBytes: { ram: 1, zeroPage: 0 },
        hardwareStackPeak: 3,
        closed: true,
      },
    });
  });

  it("includes nested return addresses and interrupt entry in the stack capacity proof", () => {
    const initial = inventory([fn(binding(20)), fn(binding(21)), fn(binding(22))]);

    const exact = closeStorage(initial, profile(9), () => Object.freeze([]));
    expect(exact).toMatchObject({ kind: "complete", certificate: { hardwareStackPeak: 7 } });

    const exceeded = closeStorage(initial, profile(8), () => Object.freeze([]));
    expect(exceeded).toMatchObject({ kind: "error", reason: "stack", measured: 7, available: 6 });
    expect(exceeded).not.toHaveProperty("certificate");
  });

  it("includes balanced processor-status saves on a nested call route", () => {
    const main = Object.freeze({ ...fn(binding(23)), statusStackPeak: 2 });
    const called = fn(binding(24));
    const initial = inventory([main, called]);

    const exact = closeStorage(initial, profile(9), () => Object.freeze([]));
    expect(exact).toMatchObject({
      kind: "complete",
      certificate: { hardwareStackProgramPeak: 4, hardwareStackPeak: 7 },
    });

    const exceeded = closeStorage(initial, profile(8), () => Object.freeze([]));
    expect(exceeded).toMatchObject({ kind: "error", reason: "stack", measured: 7, available: 6 });
  });

  it("takes the deepest initializer call chain into the stack proof", () => {
    const main = fn(binding(30));
    const first = fn(binding(31));
    const second = fn(binding(32));
    const global = binding(33);
    const base = inventory([main, first, second]);
    const initial: StorageInventory = Object.freeze({
      ...base,
      program: Object.freeze({
        ...base.program,
        roots: Object.freeze([
          Object.freeze({ kind: "startup" as const }),
          Object.freeze({ kind: "initializer" as const, binding: global }),
          Object.freeze({ kind: "main" as const, function: main.id }),
        ]),
        callGraph: Object.freeze([
          Object.freeze({ function: main.id, callees: Object.freeze([]) }),
          Object.freeze({ function: first.id, callees: Object.freeze([second.id]) }),
          Object.freeze({ function: second.id, callees: Object.freeze([]) }),
        ]),
        initializers: Object.freeze([
          Object.freeze({
            binding: global,
            callees: Object.freeze([first.id]),
            lifetimes: Object.freeze([]),
          }),
        ]),
      }),
    });

    const result = closeStorage(initial, profile(), () => Object.freeze([]));
    expect(result).toMatchObject({ kind: "complete", certificate: { hardwareStackPeak: 9 } });
  });

  it("takes the larger program route before adding simultaneous interrupt use", () => {
    const initial = inventory([fn(binding(34)), fn(binding(35))]);
    const startupProfile: StorageProfile = Object.freeze({
      ...profile(32),
      startupStackBytes: 10,
    });

    const result = closeStorage(initial, startupProfile, () => Object.freeze([]));
    expect(result).toMatchObject({
      kind: "complete",
      certificate: {
        hardwareStackProgramPeak: 10,
        hardwareStackSystemPeak: 3,
        hardwareStackPeak: 13,
        hardwareStackRoute: ["startup"],
      },
    });
  });

  it("stops a callback which invents a new identity every round", () => {
    const main = fn(binding(40));
    const initial = inventory([main]);
    const roomyProfile: StorageProfile = Object.freeze({
      ...profile(),
      ram: Object.freeze([Object.freeze({ start: 0x4000, end: 0x40ff })]),
    });
    const result = closeStorage(initial, roomyProfile, {
      candidateRequestIds: Object.freeze(["late:0"]),
      helperCalls: Object.freeze([]),
      discover: (_placement, round) => Object.freeze([request(main.id, `late:${round}`)]),
    });

    expect(result).toEqual({ kind: "error", reason: "nonconvergent" });
    expect(result).not.toHaveProperty("certificate");
  });

  it("should add a platform-held byte once across nested calls at the exact capacity boundary", () => {
    const initial = inventory([fn(binding(730)), fn(binding(731)), fn(binding(732))]);
    const exact = closeStorage(initial, profile(10), startupBinder(1, 2));
    expect(exact).toMatchObject({
      kind: "complete",
      certificate: {
        hardwareStackProgramPeak: 5,
        hardwareStackSystemPeak: 3,
        hardwareStackPeak: 8,
      },
    });
    expect(closeStorage(initial, profile(9), startupBinder(1, 2))).toMatchObject({
      kind: "error",
      reason: "stack",
      measured: 8,
      available: 7,
    });
  });

  it("should treat the transient peak as absolute rather than adding the held byte twice", () => {
    const initial = inventory([fn(binding(740))]);
    expect(closeStorage(initial, profile(), startupBinder(1, 2))).toMatchObject({
      kind: "complete",
      certificate: { hardwareStackProgramPeak: 2, hardwareStackPeak: 5 },
    });
  });

  it("should keep callable-root competition independent of startup-held state", () => {
    const main = fn(binding(750));
    const callable = { ...fn(binding(751)), statusStackPeak: 4 };
    const base = inventory([main, callable]);
    const initial = {
      ...base,
      program: {
        ...base.program,
        roots: [...base.program.roots, { kind: "callable" as const, function: callable.id }],
        callGraph: [main, callable].map((entry) => ({ function: entry.id, callees: [] })),
      },
    };
    expect(closeStorage(initial, profile(), startupBinder(1, 2))).toMatchObject({
      kind: "complete",
      certificate: { hardwareStackProgramPeak: 4, hardwareStackPeak: 7 },
    });
  });

  it("should include the held base once below initializer return addresses", () => {
    const main = fn(binding(760)),
      first = fn(binding(761)),
      second = fn(binding(762)),
      global = binding(763);
    const base = inventory([main, first, second]);
    const initial = {
      ...base,
      program: {
        ...base.program,
        roots: [
          { kind: "startup" as const },
          { kind: "initializer" as const, binding: global },
          { kind: "main" as const, function: main.id },
        ],
        callGraph: [
          { function: main.id, callees: [] },
          { function: first.id, callees: [second.id] },
          { function: second.id, callees: [] },
        ],
        initializers: [{ binding: global, callees: [first.id], lifetimes: [] }],
      },
    };
    expect(closeStorage(initial, profile(), startupBinder(1, 2))).toMatchObject({
      kind: "complete",
      certificate: { hardwareStackProgramPeak: 7, hardwareStackPeak: 10 },
    });
  });

  it.each([
    [-1, 2],
    [0.5, 2],
    [2, 1],
    [Number.NaN, 2],
    [1, Number.POSITIVE_INFINITY],
  ])("should reject malformed startup demand held=%s transient=%s", (held, transient) => {
    expect(
      closeStorage(inventory([fn(binding(770))]), profile(), startupBinder(held, transient)),
    ).toEqual({ kind: "error", reason: "nonconvergent" });
  });

  it("permits every declared candidate plus one final stability round", () => {
    const main = fn(binding(60));
    const initial = inventory([main]);
    const candidates = Object.freeze(
      Array.from({ length: 65 }, (_, index) => request(main.id, `finite:${index}`)),
    );
    const result = closeStorage(
      initial,
      {
        ...profile(),
        ram: Object.freeze([Object.freeze({ start: 0x4000, end: 0x40ff })]),
      },
      {
        candidateRequestIds: Object.freeze(candidates.map(({ id }) => id)),
        helperCalls: Object.freeze([]),
        discover: (_placement, round) => Object.freeze(candidates.slice(0, round + 1)),
      },
    );

    expect(result).toMatchObject({ kind: "complete" });
    if (result.kind !== "complete") throw new Error("Expected finite closure to stabilize");
    expect(result.inventory.requests).toHaveLength(65);
  });

  it("reports simultaneous demand instead of summing mutually exclusive requests", () => {
    const main = fn(binding(80));
    const initial = inventory(
      [main],
      [request(main.id, "left", 4, 1), request(main.id, "right", 4, 2)],
    );
    const result = closeStorage(
      initial,
      Object.freeze({
        zeroPage: Object.freeze([]),
        ram: Object.freeze([Object.freeze({ start: 0x5000, end: 0x5003 })]),
      }),
      () => Object.freeze([]),
    );

    expect(result).toMatchObject({
      kind: "complete",
      certificate: {
        staticBytes: { ram: 4, zeroPage: 0 },
        peakBytes: { ram: 4, zeroPage: 0 },
      },
    });
  });

  it("includes selected helper storage conflicts and stack bytes", () => {
    const main = fn(binding(90));
    const live = request(main.id, "live", 1, 1);
    const scratch = request(main.id, "scratch", 1, 2);
    const helperProfile: StorageProfile = Object.freeze({
      ...profile(),
      ram: Object.freeze([Object.freeze({ start: 0x4000, end: 0x4001 })]),
    });
    const result = closeStorage(inventory([main], [live, scratch]), helperProfile, {
      candidateRequestIds: Object.freeze([]),
      helperCalls: Object.freeze([
        Object.freeze({
          id: "helper:byte-multiply",
          caller: main.id,
          liveRequestIds: Object.freeze([live.id]),
          helperRequestIds: Object.freeze([scratch.id]),
          stackBytes: 4,
        }),
      ]),
      discover: () => Object.freeze([]),
    });

    expect(result).toMatchObject({
      kind: "complete",
      certificate: {
        hardwareStackPeak: 7,
        helperCalls: [{ id: "helper:byte-multiply" }],
        interference: [{ left: "live", right: "scratch", reason: "call-overlap" }],
      },
    });
    if (result.kind !== "complete") throw new Error("Expected helper-aware closure");
    expect(new Set(result.placement.homes.map(({ address }) => address)).size).toBe(2);
  });

  it("includes ABI result locations in the inventory identity", () => {
    const main = fn(binding(100));
    const a = closeStorage(
      inventory([main], [], [Object.freeze({ function: main.id, location: { kind: "a" } })]),
      profile(),
      () => Object.freeze([]),
    );
    const ax = closeStorage(
      inventory([main], [], [Object.freeze({ function: main.id, location: { kind: "ax" } })]),
      profile(),
      () => Object.freeze([]),
    );

    expect(a.kind).toBe("complete");
    expect(ax.kind).toBe("complete");
    if (a.kind !== "complete" || ax.kind !== "complete") {
      throw new Error("Expected both ABI certificates");
    }
    expect(a.certificate.inventoryHash).not.toBe(ax.certificate.inventoryHash);
  });
});
