import type { SemanticFunction } from "../semantic/operations.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import type { CpuFacts } from "../target/nmos6510.js";
import { plainImmediate } from "./block-tightening.js";
import { directCallSites } from "./call-site-facts.js";
import { bindingRequestId } from "../storage/inventory.js";
import { asynchronousWritersPossible } from "./fixed-loop-selection.js";
import { guardedSupportShape } from "./guarded-support.js";
import { inputGuardShape } from "./input-guard-shape.js";
import { bindingLabel, machineCost, machineInstruction, machineState } from "./lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
  MachineTerminator,
} from "./machine-types.js";
import { emptyTransfer, floorStateStaysBounded, residentOperation } from "./private-floor-state.js";

/** Match an unsigned immediate byte operand without effects. */
function immediate(instruction: MachineInstruction | undefined, opcode: string) {
  if (plainImmediate(instruction, opcode) && instruction?.operand?.kind === "immediate") {
    const { value } = instruction.operand;
    if (Number.isInteger(value) && value >= 0 && value <= 255) return value;
  }
}

/** Decode the selected constant-return leaf, including all its aliases and exits. */
function floorLeaf(body: MachineFunction, column: string, feet: string) {
  const [entry, ...rest] = body.blocks;
  const blocks = new Map(rest.map((block) => [block.label, block]));
  const low = immediate(entry?.instructions[1], "cmp");
  if (
    entry?.instructions.length !== 2 ||
    !residentOperation(entry.instructions[0], "lda", column) ||
    low === undefined ||
    entry.terminator.kind !== "branch" ||
    entry.terminator.opcode !== "bcs"
  )
    return;
  const upper = blocks.get(entry.terminator.target);
  const bypass = blocks.get(entry.terminator.fallthrough);
  const limit = immediate(upper?.instructions[0], "cmp");
  if (
    upper?.instructions.length !== 1 ||
    limit === undefined ||
    limit <= low ||
    upper.terminator.kind !== "branch" ||
    upper.terminator.opcode !== "bcc" ||
    upper.terminator.fallthrough !== bypass?.label
  )
    return;
  const high = blocks.get(upper.terminator.target);
  const ledge = immediate(high?.instructions[0], "lda");
  const groundBlock = blocks.get(emptyTransfer(bypass) ?? "");
  const ground = immediate(groundBlock?.instructions[0], "lda");
  if (
    high?.instructions.length !== 2 ||
    ledge === undefined ||
    ground === undefined ||
    ground <= ledge ||
    !residentOperation(high.instructions[1], "cmp", feet) ||
    high.terminator.kind !== "branch" ||
    high.terminator.opcode !== "bcs" ||
    high.terminator.fallthrough !== bypass.label ||
    groundBlock?.instructions.length !== 1 ||
    groundBlock.terminator.kind !== "jump" ||
    groundBlock.terminator.target !== high.terminator.target
  )
    return;
  const done = blocks.get(high.terminator.target);
  if (
    done?.instructions.length !== 0 ||
    done.terminator.kind !== "return" ||
    done.terminator.opcode !== "rts" ||
    new Set([entry, upper, high, bypass, groundBlock, done]).size !== 6 ||
    body.blocks.length !== 6 ||
    body.blocks.some(({ indirectTargets }) => indirectTargets !== undefined)
  )
    return;
  return {
    entry,
    high,
    groundBlock,
    returnEdge: done.terminator,
    low,
    width: limit - low,
    ledge,
    ground,
  };
}

/** Both admitted bodies have one ordinary mainline instance. */
function ordinaryBody(body: MachineFunction): boolean {
  return (
    body.executionContext?.domain === "main" &&
    body.executionContext.activationRoot === undefined &&
    body.observerBodies === undefined
  );
}

/** Emit one of the two conditions used by the private floor result. */
function branch(
  cpu: CpuFacts,
  opcode: "bne" | "bcs",
  target: string,
  fallthrough: string,
): MachineTerminator {
  return Object.freeze({
    kind: "branch",
    opcode,
    target,
    fallthrough,
    uses: machineState([], [opcode === "bne" ? "z" : "c"]),
    cost: machineCost(cpu, opcode, "relative"),
  });
}

/**
 * Whether the leaf receives its two byte parameters in registers: both of its
 * parameter homes were left unmaterialized. Any other home another rewrite left
 * unmaterialized, such as an emptied temporary, says nothing about how the
 * arguments arrive and is ignored.
 */
function registerParameters(leaf: MachineFunction, source: SemanticFunction): boolean {
  const homes = new Set(leaf.unmaterializedHomes ?? []);
  return (
    source.parameters.length === 2 &&
    source.parameters.every((parameter) =>
      homes.has(bindingRequestId(source.id, "parameter", parameter.id)),
    )
  );
}

/**
 * Use C set for `feet < floor`, with C clear meaning equality under the
 * proved resident row bound. No other callers see this register contract.
 * The linked observer checks both continuations and any other changed state.
 */
export function selectPrivateFloorCarry(
  program: WholeProgram,
  machine: Pick<MachineProgram, "functions" | "startup">,
  source: SemanticFunction,
  cpu: CpuFacts,
) {
  if (
    source.exported ||
    !program.semantic.functions.includes(source) ||
    asynchronousWritersPossible(program)
  )
    return;
  const shape = inputGuardShape(source);
  const gate = shape === undefined ? undefined : guardedSupportShape(program, shape);
  if (shape === undefined || gate === undefined) return;
  const [body, ...otherCallers] = machine.functions.filter(
    ({ sourceFunction }) => sourceFunction === source.id,
  );
  const [leaf, ...otherLeaves] = machine.functions.filter(
    ({ sourceFunction }) => sourceFunction === shape.call.callee,
  );
  const sourceLeaf = program.semantic.functions.find(({ id }) => id === shape.call.callee);
  if (
    body === undefined ||
    leaf === undefined ||
    otherCallers.length !== 0 ||
    otherLeaves.length !== 0 ||
    !ordinaryBody(body) ||
    !ordinaryBody(leaf) ||
    sourceLeaf === undefined ||
    !registerParameters(leaf, sourceLeaf) ||
    sourceLeaf?.exported !== false ||
    sourceLeaf.entryKind !== "ordinary" ||
    sourceLeaf.result.kind !== "scalar" ||
    sourceLeaf.result.name !== "byte" ||
    sourceLeaf.placement != null
  )
    return;
  const column = bindingLabel("global", gate.column);
  const feet = bindingLabel("global", gate.feet);
  const steps = bindingLabel("global", gate.steps);
  const bodies = [machine.startup, ...machine.functions];
  const sites = directCallSites(bodies, leaf);
  if (
    new Set([column, feet, steps]).size !== 3 ||
    directCallSites(bodies, body) === null ||
    sites?.length !== 2 ||
    !sites.every(({ caller, index }) => caller === body && index === 0)
  )
    return;
  const support = sites.find(({ block }) => block.label === shape.captureBlock.id)?.block;
  const gravity = sites.find(({ block }) => block !== support)?.block;
  const supported = support?.terminator;
  const falling = gravity?.terminator;
  const compared = floorLeaf(leaf, column, feet);
  if (
    support?.instructions.length !== 2 ||
    !residentOperation(support.instructions[1], "cmp", feet) ||
    supported?.kind !== "branch" ||
    supported.opcode !== "bne" ||
    supported.fallthrough !== gate.launch ||
    gravity?.instructions.length !== 3 ||
    gravity.instructions[1]?.opcode !== "clc" ||
    !residentOperation(gravity.instructions[2], "sbc", feet) ||
    falling?.kind !== "branch" ||
    falling.opcode !== "bcs" ||
    compared === undefined ||
    !floorStateStaysBounded(machine, body, {
      support,
      gravity,
      feet,
      steps,
      ledge: compared.ledge,
      ground: compared.ground,
      launchCount: gate.count,
      stepGuard: shape.leftGuard.test.id,
      launch: gate.launch,
      remember: gate.remember,
    })
  )
    return;

  const { entry, high, groundBlock, returnEdge } = compared;
  const literal = (opcode: string, value: number) =>
    machineInstruction(cpu, opcode, "immediate", { kind: "immediate", value });
  const byte = (opcode: string, label: string) =>
    machineInstruction(cpu, opcode, "zero-page", { kind: "label", label, offset: 0 });
  const replace = (
    block: MachineBlock,
    instructions: readonly MachineInstruction[],
    terminator: MachineTerminator,
  ): MachineBlock =>
    Object.freeze({ ...block, instructions: Object.freeze(instructions), terminator });
  const newLeaf = Object.freeze({
    ...leaf,
    blocks: Object.freeze([
      replace(
        entry,
        [byte("lda", feet), literal("cmp", compared.ledge)],
        branch(cpu, "bne", groundBlock.label, high.label),
      ),
      replace(
        high,
        [byte("lda", column), literal("sbc", compared.low), literal("cmp", compared.width)],
        returnEdge,
      ),
      replace(groundBlock, [literal("lda", compared.ground - 1), byte("cmp", feet)], returnEdge),
      ...leaf.blocks
        .filter((block) => block !== entry && block !== high && block !== groundBlock)
        .map((block) => replace(block, [], Object.freeze({ kind: "unreachable" }))),
    ]),
  });
  const newCaller = Object.freeze({
    ...body,
    blocks: Object.freeze(
      body.blocks.map((block) => {
        if (block === support)
          return replace(
            support,
            support.instructions.slice(0, 1),
            branch(cpu, "bcs", supported.target, supported.fallthrough),
          );
        if (block === gravity)
          return replace(
            gravity,
            gravity.instructions.slice(0, 1),
            branch(cpu, "bcs", falling.target, falling.fallthrough),
          );
        return block;
      }),
    ),
  });
  return {
    functions: Object.freeze(
      machine.functions.map((fn) => (fn === leaf ? newLeaf : fn === body ? newCaller : fn)),
    ),
    caller: body.id,
    leaf: leaf.id,
    bounds: Object.freeze({ column, feet, ground: compared.ground, motion: shape }),
    result: Object.freeze({
      function: sourceLeaf.id,
      location: Object.freeze({
        kind: "private-floor-predicate" as const,
        support: support.label,
        gravity: gravity.label,
      }),
    }),
    support: support.label,
    gravity: gravity.label,
    supportClear: supported.fallthrough,
    supportSet: supported.target,
    gravityClear: falling.fallthrough,
    gravitySet: falling.target,
  };
}
