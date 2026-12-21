import type { SlicePair, RouteWorkBudget } from "./route-admission.js";
import type { RouteSegmentTable, RouteSlice } from "./route-segments.js";
import { routeInstructionIdentity } from "./route-segments.js";
import { routeMemoryAddress, routeReadsMemory } from "./route-memory.js";
import { routeUntainted } from "./route-value-flow.js";

/** Machine-state names separate registers from processor flags. */
export function stateNames(state: {
  readonly registers: readonly string[];
  readonly flags: readonly string[];
}) {
  return [
    ...state.registers.map((register) => `r:${register}`),
    ...state.flags.map((flag) => `p:${flag}`),
  ];
}

/**
 * Relate S at one occurrence by following every actual control/call ingress.
 * Returning calls preserve caller depth under the already validated ABI.
 * Explicit pushes and pulls must have equal net changes on each paired prefix;
 * an earlier arbitrary TXS makes this relation unavailable. A later TXS is not
 * grounds for refusing an indexed read that happened before it.
 */
function equivalentStackEntry(
  root: SlicePair,
  baseline: RouteSegmentTable,
  candidate: RouteSegmentTable,
  budget: RouteWorkBudget,
): boolean {
  const pending = [{ pair: root, leftPosition: 0, rightPosition: 0 }];
  const visited = new Map<SlicePair, Set<string>>();
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (--budget.remaining < 0) return false;
    const key = `${current.leftPosition}:${current.rightPosition}`;
    const seen = visited.get(current.pair) ?? new Set<string>();
    if (seen.has(key)) continue;
    seen.add(key);
    visited.set(current.pair, seen);
    const change = (slice: RouteSlice, limit: number): number | undefined => {
      let delta = 0;
      for (let index = 0; index < limit; index++) {
        if (--budget.remaining < 0) return undefined;
        const instruction = slice.instructions[index]!;
        if (["txs", "brk", "rti"].includes(instruction.opcode)) return undefined;
        if (instruction.opcode === "pha" || instruction.opcode === "php") delta--;
        else if (instruction.opcode === "pla" || instruction.opcode === "plp") delta++;
        else if (instruction.defines.registers.includes("s") && instruction.opcode !== "jsr")
          return undefined;
      }
      return delta;
    };
    const left = change(current.pair.baseline, current.leftPosition);
    if (left === undefined || left !== change(current.pair.candidate, current.rightPosition))
      return false;
    // Both constructions enter from the same SYS register and hardware-stack
    // state. This exemption is an entry premise, not equality at later anchors.
    if (
      current.pair.baseline.blocks[0] === baseline.program.startup.blocks[0] &&
      current.pair.candidate.blocks[0] === candidate.program.startup.blocks[0]
    )
      continue;
    if (current.pair.stackIngress.length === 0) return false;
    pending.push(...current.pair.stackIngress);
  }
  return true;
}

/**
 * Establish equal consumed state by walking exact computations backwards.
 * A source boundary supplies equal semantic values, not equal incidental CPU
 * registers. Any unresolved register or flag there therefore refuses a match.
 * Cycles use a bounded state worklist; every non-cyclic ingress must close.
 */
export function equivalentInputs(
  root: SlicePair,
  position: number,
  demanded: readonly string[],
  baseline: RouteSegmentTable,
  candidate: RouteSegmentTable,
  budget: RouteWorkBudget,
): boolean {
  for (const [slice, table] of [
    [root.baseline, baseline],
    [root.candidate, candidate],
  ] as const) {
    const point =
      position === slice.instructions.length ? slice.blocks.at(-1) : slice.instructions[position];
    if (point === undefined || !routeUntainted(table.inputs, point, demanded)) return false;
  }
  const pending = [{ pair: root, position, demanded: new Set(demanded) }];
  const visited = new Map<SlicePair, Set<string>>();
  while (pending.length > 0) {
    const current = pending.pop()!;
    const signature = JSON.stringify([current.position, [...current.demanded].sort()]);
    const previous = visited.get(current.pair) ?? new Set<string>();
    if (previous.has(signature)) continue;
    previous.add(signature);
    visited.set(current.pair, previous);
    const left = current.pair.baseline.instructions;
    const right = current.pair.candidate.instructions;
    if (left.length !== right.length) return false;
    const needed = current.demanded;
    for (let index = current.position - 1; index >= 0 && needed.size > 0; index--) {
      if (--budget.remaining < 0) return false;
      const a = left[index]!;
      const b = right[index]!;
      const definitions = stateNames(a.defines);
      const onlyStack =
        needed.has("r:s") &&
        definitions.every((name) => name === "r:s" || !needed.has(name)) &&
        ["pha", "php", "pla", "plp"].includes(a.opcode);
      // A load into A cannot change a demanded X, for example. Do not turn
      // equality of an unrelated payload into a premise of this computation.
      // Calls remain barriers because their callee clobbers are not JSR's own
      // architectural defines.
      if (a.opcode === "jsr" || b.opcode === "jsr") return false;
      if (
        !definitions.some((name) => needed.has(name)) &&
        !stateNames(b.defines).some((name) => needed.has(name))
      )
        continue;
      const localStore = () => {
        const address = routeMemoryAddress(a, baseline.program);
        if (address === undefined || address !== routeMemoryAddress(b, candidate.program))
          return false;
        for (let at = index - 1; at >= 0; at--) {
          if (--budget.remaining < 0) return false;
          const x = left[at]!;
          const y = right[at]!;
          if (x.opcode === "jsr" || y.opcode === "jsr") return false;
          const writes = (i: typeof x) =>
            i.memory.some((effect) => effect.kind === "write") ||
            ["sta", "stx", "sty", "inc", "dec", "asl", "lsr", "rol", "ror"].includes(i.opcode);
          if (!writes(x) && !writes(y)) continue;
          const xAddress = routeMemoryAddress(x, baseline.program);
          const yAddress = routeMemoryAddress(y, candidate.program);
          if (xAddress === undefined || yAddress === undefined) return false;
          if (xAddress !== address && yAddress !== address) continue;
          const matched =
            xAddress === address &&
            yAddress === address &&
            ["sta", "stx", "sty"].includes(x.opcode) &&
            routeInstructionIdentity(x, baseline) === routeInstructionIdentity(y, candidate);
          if (matched)
            pending.push({
              pair: current.pair,
              position: at,
              demanded: new Set(stateNames(x.uses)),
            });
          return matched;
        }
        return false;
      };
      const input = current.pair.inputReads.has(a) || current.pair.inputReads.has(b);
      if (baseline.inputs.produced.has(a) || candidate.inputs.produced.has(b)) return false;
      const pairedInput = current.pair.inputPairs.get(a) === b;
      if (input && !pairedInput) return false;
      const stored = !input && routeReadsMemory(a) && routeReadsMemory(b) && localStore();
      if (
        a.opcode === "jsr" ||
        (onlyStack
          ? a.opcode !== b.opcode || a.mode !== b.mode
          : routeInstructionIdentity(a, baseline, stored, pairedInput) !==
            routeInstructionIdentity(b, candidate, stored, pairedInput))
      )
        return false;
      if (definitions.some((name) => needed.has(name))) {
        for (const name of definitions) needed.delete(name);
        // A push changes S by one regardless of the byte being pushed. Its
        // data/status inputs matter to stored contents, not to an indexed
        // stack access whose only dependency is the stack pointer.
        for (const name of onlyStack ? ["r:s"] : stateNames(a.uses)) needed.add(name);
      }
    }
    if (needed.has("r:s") && equivalentStackEntry(current.pair, baseline, candidate, budget))
      needed.delete("r:s");
    if (needed.size === 0) continue;
    // Both builds begin in the same SYS entry state, as for the stack-depth
    // exemption above. No later source boundary supplies incidental registers.
    if (
      current.pair.baseline.blocks[0] === baseline.program.startup.blocks[0] &&
      current.pair.candidate.blocks[0] === candidate.program.startup.blocks[0]
    )
      continue;
    if (
      current.pair.baseline.blocks[0]!.label === current.pair.baseline.segment.entry ||
      current.pair.predecessors.size === 0
    )
      return false;
    for (const pair of current.pair.predecessors)
      pending.push({
        pair,
        position: pair.baseline.instructions.length,
        demanded: new Set(needed),
      });
  }
  return true;
}
