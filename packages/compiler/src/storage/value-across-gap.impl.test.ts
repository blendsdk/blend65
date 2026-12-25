import { afterEach, describe, expect, it, vi } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import * as destinations from "../machine/copy-forward-destinations.js";
import { lowerMachineProgram } from "../machine/lower.js";
import type { MachineInstruction } from "../machine/machine-types.js";
import type { SourceSpan } from "../project/types.js";
import {
  deriveLocalStorageLifetimes,
  shorterObjectLifetimes,
} from "../semantic/local-storage-lifetimes.js";
import type { ValueLifetime } from "../semantic/whole-program.js";
import type { EarlyWriteObligation } from "./early-write-occupancy.js";
import { logicalStorageForLowering, projectMachineStorage } from "./selection.js";
import type { StorageRequest } from "./storage-types.js";

/**
 * A field that is computed straight into a record waits there until it is read. When the record
 * is built anew, its shorter life has a gap: the old value is no longer needed and the new one
 * is not built yet. The store may still lie in front of that gap, where the old value is in use,
 * and the read behind it. Every access then lies inside the life, but a call in the gap does not,
 * and the called function could get the bytes for variables of its own.
 */

const HEAD = `module Game;
struct Pair { a: byte; b: byte; }
struct Nested { x: byte; inner: Pair; }
let count: byte = 0;
function first(value: byte): byte { return value + 1; }
function second(): byte {
  let own: Pair = { a: peek($C302), b: peek($C303) };
  poke($C204, own.a);
  poke($C205, own.b + own.a);
  return own.a + own.b;
}
function flag(at: word): boolean { return peek(at) > 99; }
`;

/** The addition and the store of `count += 1` have the same source text. */
const SAME_TEXT = `${HEAD}function main(): void {
  let record: Pair = { a: peek($C300), b: peek($C301) };
  record = { a: first(record.a), b: second() };
  count += 1;
  poke($C201, record.a);
  poke($C202, record.b);
}
`;
/** The loads of both conditions carry the source text of the whole function. */
const TWO_CONDITIONS = `${HEAD}function main(): void {
  let left: boolean = flag($C305);
  let right: boolean = flag($C306);
  let record: Nested = { x: peek($C300), inner: { a: peek($C301), b: 1 } };
  record = { x: first(record.x), inner: { a: 3, b: second() } };
  if (left) { poke($C207, 1); }
  if (right) { poke($C208, 1); }
  poke($C201, record.x);
  poke($C202, record.inner.b);
  poke($C203, record.inner.a);
}
`;
/** `second` fills only a part of the record; the field in front of it was stored before. */
const PART = `${HEAD.replace("function second(): byte {", "function second(): Pair {").replace(
  "return own.a + own.b;",
  "return { a: own.b, b: own.a + 1 };",
)}function main(): void {
  let record: Nested = { x: peek($C300), inner: { a: peek($C301), b: 1 } };
  record = { x: first(record.x), inner: second() };
  count += 1;
  poke($C201, record.x);
  poke($C202, record.inner.a);
  poke($C203, record.inner.b);
}
`;
/** The old value has been read and the new one is not there yet while `second` runs. */
const VARIABLE = `${HEAD}function main(): void {
  let value: byte = peek($C300);
  poke($C201, value);
  poke($C202, value + 1);
  poke($C203, second());
  value = peek($C301);
  poke($C206, value);
  poke($C207, value + 1);
}
`;
/** The same, but another variable instead of a call uses the time between the two values. */
const OTHER = VARIABLE.replace(
  "poke($C203, second());",
  "let other: byte = peek($C302); poke($C203, other); poke($C204, other + 1);",
);
/** The same, but the new value is read in a later block than the one that stores it. */
const LATER = VARIABLE.replace(
  "  poke($C206, value);",
  "  if (peek($C302) > 99) { poke($C208, 1); }\n  poke($C206, value);",
);
/** A function value. The call through it goes to a small block that jumps through the variable. */
const CHOSEN = `${HEAD}function one(): byte { return peek($C304) + 1; }
function two(): byte { return peek($C305) + 2; }
function main(): void {
  let value: fn(): byte = &one;
  poke($C201, value());
  poke($C203, second());
  value = &two;
  poke($C206, value());
}
`;
/** `make` writes `second` as a whole, through a pointer. Before that call only `first` is in use. */
const RETURNED = `module Game;
struct Sample { value: word; colour: byte; }
function make(at: word): Sample {
  let base: word = peekw(at) + 1;
  pokew($C210, base);
  return { value: base + 2, colour: byte(base) };
}
function main(): void {
  let first: Sample = make($C300);
  pokew($C200, first.value + 1);
  poke($C202, first.colour + 1);
  let second: Sample = make($C303);
  pokew($C203, second.value + 2);
  poke($C205, second.colour + 2);
}
`;
const CASES = [
  { name: "an addition and its store", source: SAME_TEXT },
  { name: "the conditions of two branches", source: TWO_CONDITIONS },
  { name: "a field that the call itself fills", source: PART },
];

/** Let storage decide again, about code that some pass has changed; also give the declared homes. */
function decide(
  { loweringInput, candidate }: ReturnType<typeof effectFixture>,
  change: (instructions: readonly MachineInstruction[]) => readonly MachineInstruction[],
): { readonly requests: readonly StorageRequest[]; readonly declared: readonly StorageRequest[] } {
  if (loweringInput === undefined) throw new Error("Missing input");
  const canonical = logicalStorageForLowering(loweringInput);
  if (canonical === null) throw new Error("Missing logical storage");
  const { functions, startup, requiredStorage } = candidate.lowered.program;
  const changed = functions.map((fn) => ({
    ...fn,
    blocks: fn.blocks.map((block) => ({ ...block, instructions: change(block.instructions) })),
  }));
  const projected = projectMachineStorage(
    loweringInput,
    canonical,
    changed,
    startup,
    requiredStorage,
  );
  if (projected.kind !== "complete") throw new Error(projected.reason);
  return { requests: projected.inventory.requests, declared: canonical.requests };
}

/**
 * Lower once more with the addresses of the first build, as a real build does. Only then does a
 * call through a function value go to a small block that jumps through the variable; without
 * addresses the code compares the variable with every function it may name.
 */
function placed(input: ReturnType<typeof effectFixture>): ReturnType<typeof effectFixture> {
  const { loweringInput, reference, candidate } = input;
  const { placement } = reference.checked.certificate;
  if (loweringInput === undefined || placement === undefined) throw new Error("Missing input");
  const lowered = lowerMachineProgram({ ...loweringInput, placement });
  if (lowered.kind !== "complete") throw new Error(lowered.reason);
  return { ...input, candidate: { ...candidate, lowered } };
}

/** The number of places in `main`, all of them claimed by a home that is never given away. */
function places({ checked }: ReturnType<typeof effectFixture>): number {
  const { functions, main } = checked.program.semantic;
  const { blocks } = functions.find(
    ({ id }) => bindingIdentityKey(id) === bindingIdentityKey(main),
  )!;
  return blocks.reduce((sum, { operations }) => sum + operations.length + 1, 0);
}

/** Build one program and find the record, the record of the called function, and the call. */
function build(source: string, name = "record") {
  const input = effectFixture(source, "size", false, "original", undefined, true);
  const { program } = input.checked;
  const text = ({ start, end }: { readonly start: number; readonly end: number }) =>
    source.slice(start, end);
  const named = (requests: readonly StorageRequest[], name: string) =>
    requests.find(({ binding }) => binding && text(binding.span).startsWith(`let ${name}:`))!;
  const { inventory, certificate } = input.candidate.shared.certificate;
  const { requests } = inventory;
  const record = named(requests, name);
  const key = bindingIdentityKey(record.binding!);
  return {
    input,
    named,
    /** Whether an early store came from the statement that replaces the record. */
    replaces: ({ through }: { readonly through: SourceSpan }) =>
      /first\(record/u.test(text(through)),
    record,
    wide: deriveLocalStorageLifetimes(program).get(key)!,
    short: shorterObjectLifetimes(program).get(key)!,
    /** Whether a life claims the record's bytes while `second` runs. */
    spansCall: (life: ValueLifetime) => life.callsCrossed.some((span) => text(span) === "second()"),
    /** Addresses of a home. */
    bytes: (name: string) => {
      const { id } = named(requests, name);
      const { address, bytes } = certificate.homes.find(({ requestId }) => requestId === id)!;
      return Array.from({ length: bytes }, (_, at) => address + at);
    },
  };
}

afterEach(() => vi.restoreAllMocks());

describe.each(CASES)(
  "a field that waits in its record across a call, before $name",
  ({ source }) => {
    it("should keep its bytes while the call runs", () => {
      const { record, short, spansCall, bytes } = build(source);
      // The shorter life alone would give them away.
      expect(spansCall(short)).toBe(false);
      expect(spansCall(record.lifetime)).toBe(true);
      expect(bytes("record").filter((at) => bytes("own").includes(at))).toEqual([]);
    });

    it("should be marked and recorded as stored early", () => {
      const { destinationWrites } = destinations;
      const records: EarlyWriteObligation[] = [];
      vi.spyOn(destinations, "destinationWrites").mockImplementation((proofs, fn) => {
        const result = destinationWrites(proofs, fn);
        records.push(...result.obligations);
        return result;
      });
      const { input, record, replaces } = build(source);
      const marks = input.candidate.lowered.program.functions
        .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
        .filter(({ operand }) => operand?.kind === "storage" && operand.requestId === record.id)
        .flatMap(({ earlyWrite }) => earlyWrite ?? []);
      const recorded = records.filter(({ requestId }) => requestId === record.id);
      for (const found of [marks.filter(replaces), recorded.filter(replaces)]) {
        expect(found.length).toBeGreaterThan(0);
        expect(found.every(({ shorterOnly }) => shorterOnly === true)).toBe(true);
      }
    });

    it("should keep them also when nobody tells storage of the early store", () => {
      const { input, named, wide, spansCall } = build(source);
      const { requests } = decide(input, (code) =>
        code.map(({ earlyWrite: _, ...instruction }) => instruction),
      );
      const { lifetime } = named(requests, "record");
      expect(spansCall(lifetime)).toBe(true);
      expect(lifetime.liveAt).toHaveLength(wide.liveAt.length);
    });
  },
);

describe("a plain variable that gets a new value after a call", () => {
  it("should leave its bytes to the called function", () => {
    const { input, named, wide, spansCall } = build(VARIABLE, "value");
    const { lifetime } = named(decide(input, (code) => code).requests, "value");
    expect(spansCall(lifetime)).toBe(false);
    expect(lifetime.liveAt).toHaveLength(wide.liveAt.length);
  });

  it.each([
    { name: "a call", source: VARIABLE, gap: "second()", foreign: false },
    { name: "another variable", source: OTHER, gap: "let other", foreign: false },
    {
      name: "a call in an earlier block than the read",
      source: LATER,
      gap: "second()",
      foreign: false,
    },
    {
      name: "a call, and only a jump through it reads it",
      source: CHOSEN,
      gap: "second()",
      foreign: false,
    },
    // Its text is one where the value is in use, but in another block than the one it runs in.
    {
      name: "a call that carries the text of a later block",
      source: LATER,
      gap: "second()",
      foreign: true,
    },
  ])(
    "should keep them for the whole function when code stores the new value before $name",
    ({ source, gap, foreign }) => {
      const { input: unplaced, named, record } = build(source, "value");
      const input = source === CHOSEN ? placed(unplaced) : unplaced;
      const uses = ({ operand }: MachineInstruction) =>
        operand?.kind === "storage" && operand.requestId === record.id;
      const used = input.candidate.lowered.program.functions.flatMap((fn) =>
        fn.blocks.flatMap(({ instructions }) => instructions.filter(uses)),
      );
      const reads = used.filter(({ opcode }) => opcode !== "sta");
      expect(reads.length).toBeGreaterThan(0);
      if (source === CHOSEN)
        expect(reads.every(({ opcode, mode }) => opcode === "jmp" && mode === "indirect")).toBe(
          true,
        );
      let moved = 0;
      const { requests, declared } = decide(input, (code) => {
        const between = code.findIndex(
          ({ source: at }) => at && source.slice(at.start, at.end).startsWith(gap),
        );
        const stores = (one: MachineInstruction, at: number) =>
          between >= 0 && at > between && one.opcode === "sta" && uses(one);
        const store = code.findIndex(stores);
        if (store < 0) return code;
        moved += 1;
        // The loads and stores of the new value keep their source text, as after a real pass.
        const early = code.slice(store - 1, code.findLastIndex(stores) + 1);
        const rest = code
          .slice(between)
          .filter((one) => !early.includes(one))
          .map((one) =>
            foreign && one.opcode === "jsr" ? { ...one, source: used.at(-1)!.source } : one,
          );
        return [...code.slice(0, between), ...early, ...rest];
      });
      const { lifetime } = named(requests, "value");
      const before = named(decide(input, (code) => code).requests, "value").lifetime;
      expect(before.liveAt.length).toBeLessThan(places(input));
      expect(moved).toBe(1);
      // The declared life is the last resort. It has no gap: it claims every place of the function.
      expect(lifetime).toBe(named(declared, "value").lifetime);
      expect(lifetime.liveAt).toHaveLength(places(input));
    },
  );
});

describe("a record that a call writes as a whole", () => {
  type Code = readonly MachineInstruction[];
  /** The places of a store of an address byte of `second`, and of the call that follows it. */
  interface Sites {
    readonly low: number;
    readonly high: number;
    readonly call: number;
  }
  /** Decide again about `second`, after a change to the code that calls `make` for it. */
  const second = (change: (code: Code, sites: Sites) => Code) => {
    const { input, named, record, wide, short } = build(RETURNED, "second");
    let changed = 0;
    const { requests } = decide(input, (code) => {
      const forms = (byte: "low" | "high") =>
        code.findIndex(
          ({ operand }) =>
            operand?.kind === "storage" &&
            operand.requestId === record.id &&
            operand.addressByte === byte,
        );
      if (forms("low") < 0) return code;
      changed += 1;
      const high = forms("high") + 1;
      const call = code.findIndex(({ opcode }, at) => at > high && opcode === "jsr");
      return change(code, { low: forms("low") + 1, high, call });
    });
    expect(changed).toBe(1);
    return { liveAt: named(requests, "second").lifetime.liveAt, wide, short };
  };
  const after = (code: Code, at: number, ...extra: Code) => [
    ...code.slice(0, at + 1),
    ...extra,
    ...code.slice(at + 1),
  ];

  it("should leave its bytes to others before the call", () => {
    const { liveAt, wide, short } = second((code) => code);
    expect(liveAt).toHaveLength(short.liveAt.length);
    expect(short.liveAt.length).toBeLessThan(wide.liveAt.length);
  });

  it.each<readonly [string, (code: Code, sites: Sites) => Code]>([
    [
      "the low byte of its address is stored once more",
      (code, { low }) => after(code, low, code[low]!),
    ],
    [
      "the high byte of its address is stored once more",
      (code, { high }) => after(code, high, code[high]!),
    ],
    [
      "a byte of its address stays in another register",
      (code, { high }) =>
        after(code, high, {
          ...code[high]!,
          opcode: "tax",
          mode: "implied",
          operand: null,
          memory: [],
        }),
    ],
    [
      "another pointer got its address before an earlier call",
      (code, { low, high }) => [...code.slice(low - 1, high + 1), ...code],
    ],
    [
      "the function reads the pointer for the result",
      (code, { high, call }) =>
        after(code, call, { ...code[high - 1]!, mode: "storage", operand: code[high]!.operand }),
    ],
    [
      "nothing tells what the call returns",
      (code, { call }) =>
        code.map((one, at) => {
          const { resultCalls: _, ...plain } = one;
          return at === call ? plain : one;
        }),
    ],
    [
      "the call returns only a part of it",
      (code, { call }) =>
        code.map((one, at) => {
          const [result] = one.resultCalls ?? [];
          if (at !== call || result?.relation.destination.kind !== "place") return one;
          const { destination } = result.relation;
          const path = [{ kind: "field" as const, name: "value", offset: 0 }];
          const part = { ...destination, place: { ...destination.place, path } };
          const relation = { ...result.relation, destination: part };
          return { ...one, resultCalls: [{ ...result, relation }] };
        }),
    ],
    [
      "the call itself runs at a place that is not its own",
      (code, { call }) =>
        code.map((one, at) => (at === call ? { ...one, source: code[0]!.source } : one)),
    ],
  ])("should keep its bytes when %s", (_name, change) => {
    const { liveAt, short } = second(change);
    expect(liveAt.length).toBeGreaterThan(short.liveAt.length);
  });

  it.each([
    ["goes into the call that returns into it", "second = next(second);"],
    ["goes into a call inside that call", "second = next(next(second));"],
    ["is kept as a number", "let at: word = &second; second = make($C306); poke($C206, peek(at));"],
  ])("should never give its bytes away when its address %s", (_name, statement) => {
    const { input, record, short } = build(
      `${RETURNED.replace(/\}\n$/u, "")}  ${statement}
  poke($C207, second.colour);
}
function next(old: const Sample): Sample {
  return { value: old.value + 1, colour: byte(old.value) };
}
`,
      "second",
    );
    expect(short).toBeUndefined();
    expect(record.lifetime.liveAt).toHaveLength(places(input));
  });

  it("should never give its bytes away in a function that an interrupt runs too", () => {
    const { input } = build(
      `${RETURNED.replace(
        "module Game;",
        "module Game;\nimport {setIRQ,restoreIRQ} from c64.system;",
      ).replace("function main(): void {", "function both(): void {")}
interrupt function handler(): void { both(); }
function main(): void { both(); setIRQ(&handler); restoreIRQ(); }
`,
      "second",
    );
    const homes = ({ requests }: { readonly requests: readonly StorageRequest[] }) =>
      requests.filter(({ storageClass, bytes }) => storageClass === "local" && bytes === 3);
    const decided = decide(input, (code) => code);
    const declared = new Map(homes({ requests: decided.declared }).map((one) => [one.id, one]));
    expect(homes(decided).length).toBeGreaterThan(1);
    for (const { id, lifetime } of homes(decided))
      expect(lifetime).toBe(declared.get(id)!.lifetime);
  });
});
