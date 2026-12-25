import { isDeepStrictEqual } from "node:util";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { BindingId } from "../frontend/semantic-types.js";
import type { MachineFunction } from "../machine/machine-types.js";
import type { FinalObserverInput } from "./size-observers.js";

/**
 * Admit control only when the complete raw-owning body is unchanged.
 * Every access and its order on the executed path is preserved, not timing.
 * Faster surroundings can change sampling moments and therefore the trip count.
 * Address, visibility, storage, typed-effect and interrupt checks remain separate obligations.
 * @param input Already authenticated lowering, binding and final layouts.
 * @param owner Exact checked source body.
 * @returns Whether this tuple discharges only the unchanged-body control premise.
 * @example unchangedRawBody(input, body.id);
 */
export function unchangedRawBody(input: FinalObserverInput, owner: BindingId): boolean {
  if (input.reference.kind !== "feasible") return false;
  const key = bindingIdentityKey(owner);
  const programs = [
    input.reference.checked.lowered.program,
    input.reference.shared.machine.program,
    input.reference.shared.layout.program,
    input.candidate.lowered.program,
    input.candidate.shared.machine.program,
    input.candidate.shared.layout.program,
  ];
  const matches = programs.map((program) =>
    program.functions.filter(
      (fn) => fn.sourceFunction !== undefined && bindingIdentityKey(fn.sourceFunction) === key,
    ),
  );
  if (matches.some((functions) => functions.length !== 1)) return false;
  const functions = matches.map(([fn]) => fn!);
  const referenceSymbolic = functions[0]!;
  const identity = (fn: MachineFunction) => [
    fn.id,
    fn.sourceFunction,
    fn.executionContext,
    fn.stackBytes,
    fn.blocks[0]?.label,
  ];
  if (
    functions.some(
      (fn) =>
        fn.blocks.length === 0 ||
        new Set(fn.blocks.map(({ label }) => label)).size !== fn.blocks.length ||
        !isDeepStrictEqual(identity(fn), identity(referenceSymbolic!)),
    )
  )
    return false;
  const shapes = functions.map((fn) =>
    fn.blocks.map(({ label, instructions, terminator }) => ({ label, instructions, terminator })),
  );
  const [rs, rb, rf, cs, cb, cf] = shapes;
  if (!isDeepStrictEqual(rs, cs)) return false;
  // Binding has already authenticated each physical home and label. Retain the
  // complete symbolic operand across builds, and match each final instruction
  // verbatim to its own genuine bound producer: relocation cannot hide an edit.
  const instructions = (shape: NonNullable<typeof rs>) =>
    new Map(shape.map(({ label, instructions }) => [label, instructions]));
  const control = (shape: NonNullable<typeof rs>) =>
    shape.map(({ label, terminator }) => [label, terminator]);
  return (
    isDeepStrictEqual(instructions(rb!), instructions(rf!)) &&
    isDeepStrictEqual(instructions(cb!), instructions(cf!)) &&
    isDeepStrictEqual(control(rf!), control(cf!))
  );
}
