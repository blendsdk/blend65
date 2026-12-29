import { afterEach, describe, expect, it, vi } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import * as check from "../machine/known-values-check.js";
import type { KnownValueEdit } from "../machine/known-values.js";
import type { MachineFunction } from "../machine/machine-types.js";
import * as evidence from "./evidence.js";
import { KNOWN_VALUE_ATTEMPTS, knownValuesEntrant } from "./known-values-candidate.js";
import * as timing from "./known-values-timing.js";

afterEach(() => vi.restoreAllMocks());

/** Two functions that both store repeated constants, placed one behind the other. */
const REPEATED = `module Game;
    function first(at: byte): void {
      poke($C200, at); poke($C100, 7); poke($C101, 7); poke($C102, 7);
    }
    function second(at: byte): void {
      poke($C300, at); poke($C110, 9); poke($C111, 9); poke($C112, 9);
    }
    function main(): void {
      first(peek($C010)); second(peek($C011)); first(peek($C012)); second(peek($C013));
      while (true) {}
    }`;

/** The argument could stay in A, if both zeros in between were stored from another register. */
const KEPT_ARGUMENT = `module Game;
    place(at: $C384) let tally: word;
    function show(value: byte): void { poke($C200, value); poke($C201, value); }
    function main(): void {
      let requested: byte = peek($C010);
      tally = 0;
      show(requested);
      while (true) {}
    }`;

/** A build without any changes, with its functions in the order of their addresses. */
function fixture(optimization: "none" | "size" | "speed" = "size", source = REPEATED) {
  const { reference } = effectFixture(source, optimization, false);
  const base = { pipeline: reference.checked, shared: reference.shared };
  const before = reference.shared.layout.program.functions;
  const placed = [...before].sort((a, b) => a.origin! - b.origin!);
  return { base, before, placed };
}
const code = (fn: MachineFunction) =>
  fn.blocks.map(({ label, origin, instructions }) => ({
    label,
    origin,
    instructions: instructions.map(({ opcode, mode, operand }) => [opcode, mode, operand]),
  }));
const bytes = (fn: MachineFunction) =>
  fn.blocks.flatMap((b) => b.instructions).reduce((n, i) => n + i.cost.bytes, 0);

describe("one refusal does not cost a build its other changes", () => {
  it("should put a function that would lose time back as it was and keep the others shorter", () => {
    const { base, before, placed } = fixture();
    const free = knownValuesEntrant(base)!.shared.layout.program.functions;
    const shorter = placed.filter((fn) => bytes(free.find(({ id }) => id === fn.id)!) < bytes(fn));
    expect(shorter.length).toBeGreaterThan(1);
    // The last one also moves when the code in front of it shrinks.
    const slow = shorter.at(-1)!;
    expect(free.find(({ id }) => id === slow.id)!.origin).toBeLessThan(slow.origin!);
    vi.spyOn(timing, "slowerFunctions").mockReturnValueOnce([slow.id]);
    const kept = knownValuesEntrant(base)!.shared.layout.program.functions;
    expect(code(kept.find(({ id }) => id === slow.id)!)).toEqual(code(slow));
    for (const { id } of shorter.slice(0, -1))
      expect(bytes(kept.find((fn) => fn.id === id)!)).toBeLessThan(
        bytes(before.find((fn) => fn.id === id)!),
      );
  });

  it("should also shorten a plain build, which carries the unoptimized manifest", () => {
    const { base, before } = fixture("none");
    const entrant = knownValuesEntrant(base);
    expect(entrant).toBeDefined();
    const total = (functions: readonly MachineFunction[]) =>
      functions.reduce((n, fn) => n + bytes(fn), 0);
    expect(total(entrant!.shared.layout.program.functions)).toBeLessThan(total(before));
  });

  it.each([
    ["speed", true],
    ["speed", false],
    ["size", true],
  ] as const)(
    "should ask in %s, at equal costs: %s, that no place at all gets slower only when a proof has to decide",
    (mode, equal) => {
      const { base, placed } = fixture(mode);
      const slow = placed.at(-1)!;
      if (equal)
        vi.spyOn(evidence, "sizeCostVector").mockReturnValue(
          evidence.sizeCostVector(base.shared.layout, base.shared.certificate.certificate),
        );
      const judge = timing.slowerFunctions;
      let asked = false;
      vi.spyOn(timing, "slowerFunctions").mockImplementation((...input) => {
        if (input[3] !== true) return judge(...input);
        asked = true;
        const changed = input[2].some(({ functionId }) => functionId === slow.id);
        return changed ? [slow.id] : judge(...input);
      });
      const kept = knownValuesEntrant(base)!.shared.layout.program.functions;
      expect(asked).toBe(mode === "speed" && equal);
      const same = code(kept.find(({ id }) => id === slow.id)!);
      if (asked) expect(same).toEqual(code(slow));
      else expect(same).not.toEqual(code(slow));
    },
  );

  it("should keep the first build when leaving something out for the proof leads to nothing", () => {
    const { base, placed } = fixture("speed");
    vi.spyOn(evidence, "sizeCostVector").mockReturnValue(
      evidence.sizeCostVector(base.shared.layout, base.shared.certificate.certificate),
    );
    const judge = timing.slowerFunctions;
    let next = 0;
    const strict = vi
      .spyOn(timing, "slowerFunctions")
      .mockImplementation((...input) =>
        input[3] === true ? [placed.at(-1)!.id, `another ${(next += 1)}`] : judge(...input),
      );
    const kept = knownValuesEntrant(base)!;
    expect(next).toBeGreaterThan(KNOWN_VALUE_ATTEMPTS);
    expect(kept.faster).toBeUndefined();
    strict.mockImplementation((...input) => (input[3] === true ? [] : judge(...input)));
    const free = knownValuesEntrant(base)!;
    expect(kept.shared.layout.program.functions.map(code)).toEqual(
      free.shared.layout.program.functions.map(code),
    );
  });

  it("should judge what is left as one new program", () => {
    const { base } = fixture();
    const judge = check.refusedKnownValues;
    const seen: (readonly KnownValueEdit[])[] = [];
    const spy = vi.spyOn(check, "refusedKnownValues").mockImplementation((...input) => {
      seen.push(input[2]);
      return seen.length === 1 ? new Set([input[2][0]!]) : judge(...input);
    });
    expect(knownValuesEntrant(base)).toBeDefined();
    const place = ({ functionId, block, index }: KnownValueEdit) => [functionId, block, index];
    expect(seen.length).toBeGreaterThan(1);
    expect(seen[1]!.map(place)).not.toContainEqual(place(seen[0]![0]!));
    expect(seen[1]!.length).toBeGreaterThan(0);
    // The old code is what every attempt is compared with, never an earlier attempt.
    for (const [before] of spy.mock.calls) expect(before).toBe(base.shared.layout.program);
  });

  it("should still save the second load of a constant when storing it from X is refused", () => {
    // The check does not follow the argument in A over the stores and refuses them from X. The
    // plain form needs only one load of the zero as well.
    const { base, before } = fixture("size", KEPT_ARGUMENT);
    const refused = vi.spyOn(check, "refusedKnownValues");
    const after = knownValuesEntrant(base)!.shared.layout.program.functions;
    const moved = [...(refused.mock.results[0]!.value as ReadonlySet<KnownValueEdit>)];
    expect(moved.map((e) => e.before.length)).toEqual([2, 2]);
    const zeros = (functions: readonly MachineFunction[]) =>
      functions
        .find(({ id }) => id === moved[0]!.functionId)!
        .blocks.flatMap(({ instructions }) => instructions)
        .filter(({ operand }) => operand?.kind === "immediate" && operand.value === 0)
        .map(({ opcode }) => opcode);
    expect(zeros(before)).toEqual(["lda", "lda"]);
    expect(zeros(after)).toEqual(["lda"]);
  });

  it("should leave out a place whose plain form is refused as well, and keep the rest", () => {
    const { base, before } = fixture("size", KEPT_ARGUMENT);
    const judge = check.refusedKnownValues;
    let owner = "";
    const own = (e: KnownValueEdit) => e.functionId === owner;
    const seen: (readonly KnownValueEdit[])[] = [];
    vi.spyOn(check, "refusedKnownValues").mockImplementation((...input) => {
      seen.push(input[2]);
      owner ||= input[2].find((e) => e.before.length > 1)!.functionId;
      const wrong = input[2].filter(own);
      return wrong.length > 0 ? new Set(wrong) : judge(...input);
    });
    const after = knownValuesEntrant(base)!.shared.layout.program.functions;
    // First the stores from another register, then their plain form, then nothing at all.
    expect(seen).toHaveLength(3);
    expect(seen[0]!.filter(own).some((e) => e.before.length > 1)).toBe(true);
    expect(seen[1]!.filter(own).every((e) => e.before.length === 1)).toBe(true);
    expect(seen[1]!.filter(own).length).toBeGreaterThan(0);
    const total = (functions: readonly MachineFunction[], other: boolean) =>
      functions.filter(({ id }) => (id === owner) !== other).reduce((n, fn) => n + bytes(fn), 0);
    expect(total(after, false)).toBe(total(before, false));
    expect(total(after, true)).toBeLessThan(total(before, true));
  });

  it("should stop after a fixed number of attempts and keep the old code", () => {
    const { base } = fixture();
    let next = 0;
    const spy = vi
      .spyOn(timing, "slowerFunctions")
      .mockImplementation(() => [`always another ${(next += 1)}`]);
    expect(knownValuesEntrant(base)).toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(KNOWN_VALUE_ATTEMPTS);
  });

  it("should not repeat an attempt that has nothing new to leave out", () => {
    const { base } = fixture();
    const spy = vi.spyOn(timing, "slowerFunctions").mockReturnValue(["the same every time"]);
    expect(knownValuesEntrant(base)).toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("should give up when a refusal cannot be laid at one change", () => {
    const { base } = fixture();
    const spy = vi.spyOn(check, "refusedKnownValues").mockReturnValue(undefined);
    expect(knownValuesEntrant(base)).toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
