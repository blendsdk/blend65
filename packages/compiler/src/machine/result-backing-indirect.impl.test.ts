import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineProgram } from "./machine-types.js";
import { deriveEntryPathCycles } from "../services/entry-path-cycles.js";
import { resultBackingWrites } from "../services/entry-result-backings.js";

const HEADER = `module Game;
struct Record { x: byte; y: byte; z: byte; }
place(at: $4000) let first: Record;
place(at: $4100) let second: Record;
function make(seed: byte): Record { return { x: seed, y: seed + 1, z: seed + 2 }; }
function other(seed: byte): Record { return { x: seed + 3, y: seed + 4, z: seed + 5 }; }
`;

/** Lower a real original indirect operation and all of the finite arms it selects. */
function indirect(twoTargets: boolean, mode: "none" | "size" = "none") {
  const input = effectFixture(
    HEADER +
      `function main(): void {
      asm_sei();
      let maker: fn(byte): Record = ${twoTargets ? "peek($C000) != 0 ? &make : &other" : "&make"};
      first = maker(20);
      second = make(30);
    }`,
    mode,
    false,
    mode === "size" ? "original" : undefined,
  );
  const selected =
    mode === "none"
      ? { lowered: input.candidate.lowered, shared: input.reference.shared }
      : input.candidate;
  const operation = input.checked.program.semantic.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.operations))
    .find((operation) => operation.kind === "indirect-call");
  if (!operation || operation.kind !== "indirect-call")
    throw new Error("Missing the original finite indirect operation");
  return { input, selected, operation };
}

describe.each(["none", "size"] as const)(
  "original indirect result call transport in %s",
  (mode) => {
    it.each([false, true])("should retain every selected arm, two targets=%s", (twoTargets) => {
      const { input, selected, operation } = indirect(twoTargets, mode);
      const rows = selected.lowered.binder.resultBackings ?? [];
      const arms = rows.filter((row) => row.call.operation === operation);
      const targets = input.checked.program.indirectTargets?.get(operation);
      expect(arms).toHaveLength(twoTargets ? 2 : 1);
      expect(arms.map((row) => row.callee.function)).toEqual(targets);
      expect(new Set(arms.map((row) => row.occurrence)).size).toBe(1);
      expect(rows.some((row) => row.call.operation.kind === "call")).toBe(true);
      expect(deriveEntryPathCycles(selected.shared.layout.program).kind).toMatch(
        /^(exact|range)$/u,
      );
    });
  },
);

it.each(["missing", "contradicted"] as const)(
  "should leave all callers unknown when one indirect arm relation is %s",
  (damage) => {
    const { selected, operation } = indirect(true);
    const program = selected.shared.layout.program;
    expect(deriveEntryPathCycles(program).kind).toMatch(/^(exact|range)$/u);
    let changed = false;
    const target: MachineProgram = {
      ...program,
      functions: program.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions: block.instructions.map((instruction) => {
            if (
              changed ||
              !instruction.resultCalls?.some((call) => call.relation.call.operation === operation)
            )
              return instruction;
            changed = true;
            return {
              ...instruction,
              resultCalls:
                damage === "missing"
                  ? []
                  : instruction.resultCalls.map((call) => ({
                      ...call,
                      relation: {
                        ...call.relation,
                        callee: {
                          ...call.relation.callee,
                          function: call.relation.caller.function,
                        },
                      },
                    })),
            };
          }),
        })),
      })),
    };
    expect(changed).toBe(true);
    expect(resultBackingWrites(target, () => true, 6).envelopes).toHaveLength(0);
    expect(deriveEntryPathCycles(target)).toEqual({ kind: "unknown" });
  },
);
