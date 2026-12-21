import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "../machine/machine-types.js";
import type { RouteWorkBudget } from "./route-admission.js";

/** One instruction boundary in a call-site-expanded graph, including real return continuations. */
export interface RouteValueNode {
  /** Attempt-local identity used only to distinguish return contexts. */
  readonly id: number;
  /** Actual physical block, retained for instruction and decision queries. */
  readonly block: MachineBlock;
  /** Absent at function entry and block terminators. */
  readonly instruction?: MachineInstruction;
  /** A new invocation resets declared local initialization, not caller register state. */
  readonly entering?: MachineFunction;
  /** Real control transfers; a callee return reaches its own caller continuation. */
  readonly successors: RouteValueNode[];
}

/**
 * Expand call sites, never loop iterations. A tail transfer keeps the caller's
 * return continuation. Missing targets, excessive nesting and budget exhaustion
 * provide no graph, rather than a guessed external effect or register result.
 * @param program Complete final construction.
 * @param budget Shared finite proof-work allowance.
 * @returns Executable roots, or no usable contextual graph.
 */
export function routeValueGraph(
  program: MachineProgram,
  budget: RouteWorkBudget,
): RouteValueNode[] | undefined {
  const nodes: RouteValueNode[] = [];
  const owners = new Map<string, MachineFunction>();
  for (const fn of [program.startup, ...program.functions]) {
    owners.set(fn.id, fn);
    for (const block of fn.blocks) owners.set(block.label, fn);
  }
  const contexts = new Map<
    string,
    { entry: RouteValueNode; blocks: Map<string, RouteValueNode[]> }
  >();
  /** Allocate the context before wiring edges so ordinary control cycles reuse their nodes. */
  const build = (
    fn: MachineFunction,
    returned: RouteValueNode | undefined,
    depth: number,
  ): RouteValueNode | undefined => {
    if (depth > 128 || --budget.remaining < 0) return undefined;
    const key = JSON.stringify([fn.id, returned?.id ?? null]);
    const old = contexts.get(key);
    if (old !== undefined) return old.entry;
    const local = new Map<string, RouteValueNode[]>();
    for (const block of fn.blocks) {
      const sequence: RouteValueNode[] = [];
      for (let index = 0; index <= block.instructions.length; index++) {
        if (--budget.remaining < 0) return undefined;
        const node: RouteValueNode = {
          id: nodes.length,
          block,
          successors: [],
          ...(index < block.instructions.length ? { instruction: block.instructions[index]! } : {}),
        };
        nodes.push(node);
        sequence.push(node);
      }
      local.set(block.label, sequence);
    }
    const first = fn.blocks[0];
    if (first === undefined) return undefined;
    const entry: RouteValueNode = {
      id: nodes.length,
      block: first,
      entering: fn,
      successors: [local.get(first.label)![0]!],
    };
    nodes.push(entry);
    contexts.set(key, { entry, blocks: local });
    /** A transfer into another function is a tail entry, not an ordinary local edge. */
    const target = (label: string): RouteValueNode | undefined => {
      const own = local.get(label)?.[0];
      if (own !== undefined) return own;
      const owner = owners.get(label);
      if (owner === undefined) return undefined;
      const next = build(owner, returned, depth + 1);
      return label === owner.id || label === owner.blocks[0]?.label
        ? next
        : contexts.get(JSON.stringify([owner.id, returned?.id ?? null]))?.blocks.get(label)?.[0];
    };
    for (const block of fn.blocks) {
      const sequence = local.get(block.label)!;
      for (const [index, instruction] of block.instructions.entries()) {
        const next = sequence[index + 1]!;
        if (instruction.opcode !== "jsr") sequence[index]!.successors.push(next);
        else {
          const operand = instruction.operand;
          const callee = operand?.kind === "label" ? owners.get(operand.label) : undefined;
          const called = callee === undefined ? undefined : build(callee, next, depth + 1);
          if (called === undefined) return undefined;
          sequence[index]!.successors.push(called);
        }
      }
      const end = block.terminator;
      const last = sequence.at(-1)!;
      if (end.kind === "return") {
        if (returned !== undefined) last.successors.push(returned);
      } else if (end.kind !== "unreachable") {
        const labels =
          end.kind === "jump" || end.kind === "fallthrough"
            ? [end.target]
            : end.kind === "branch"
              ? [end.target, end.fallthrough]
              : [end.jump.target, end.fallthrough];
        for (const label of labels) {
          const next = target(label);
          if (next === undefined) return undefined;
          last.successors.push(next);
        }
      }
    }
    return entry;
  };
  const root = build(program.startup, undefined, 0);
  if (root === undefined) return undefined;
  const roots = [root];
  for (const fn of program.functions) {
    const key = fn.sourceFunction === undefined ? undefined : bindingIdentityKey(fn.sourceFunction);
    if (
      !program.cycleSource?.roots.some(
        (item) =>
          (item.kind === "callable" || item.kind === "interrupt") &&
          bindingIdentityKey(item.function) === key,
      )
    )
      continue;
    const entry = build(fn, undefined, 0);
    if (entry === undefined) return undefined;
    roots.push(entry);
  }
  return roots;
}
