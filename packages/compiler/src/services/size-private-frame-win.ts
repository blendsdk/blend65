import { isDeepStrictEqual } from "node:util";
import { continuationsIgnoreState } from "../machine/byte-update-continuations.js";
import { directCallSites } from "../machine/call-site-facts.js";
import { BYTE_WINDOW_CHANGED, machineSuccessors } from "../machine/lower-control.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "../machine/machine-types.js";
import { emptyTransfer } from "../machine/private-floor-state.js";
import type { PrivateFrameWinProof } from "../machine/private-frame-win.js";
import { reachablePredecessors } from "../machine/register-carries.js";
import { branchTo } from "./size-observer-input-guards.js";

/** Follow only empty in-body transfers to the original executable endpoint. */
function endpoint(blocks: ReadonlyMap<string, MachineBlock>, label: string) {
  const seen = new Set<string>();
  while (!seen.has(label)) {
    seen.add(label);
    const block = blocks.get(label);
    if (block === undefined) return;
    const next = emptyTransfer(block);
    if (next === undefined) return label;
    label = next;
  }
}

/** Require the physical next byte advertised by a short branch or fallthrough. */
function adjacent(blocks: ReadonlyMap<string, MachineBlock>, block: MachineBlock) {
  const edge = block.terminator;
  if (block.origin === undefined || (edge.kind !== "branch" && edge.kind !== "fallthrough"))
    return false;
  const next = edge.kind === "branch" ? edge.fallthrough : edge.target;
  const after = block.instructions.reduce(
    (pc, op) => pc + op.cost.bytes,
    block.origin + (edge.kind === "branch" ? 2 : 0),
  );
  return blocks.get(next)?.origin === after;
}

/** Check a selected branch against its exact symbolic destinations after binding. */
function placedBranch(
  before: ReadonlyMap<string, MachineBlock>,
  after: ReadonlyMap<string, MachineBlock>,
  label: string,
  opcode: "bne" | "bcc" | "bcs",
) {
  const old = before.get(label)?.terminator;
  const block = after.get(label);
  if (old?.kind !== "branch" || block?.terminator.kind !== "branch") return false;
  // The enemy equality is expressed as its inverse here; branchTo accounts
  // for either encoded polarity when matching the physical destinations.
  const yes = endpoint(before, opcode === "bne" ? old.fallthrough : old.target);
  const no = endpoint(before, opcode === "bne" ? old.target : old.fallthrough);
  return (
    yes !== undefined &&
    no !== undefined &&
    block.terminator.cost.bytes === 2 &&
    adjacent(after, block) &&
    branchTo(after, block, opcode, yes, no)
  );
}

/** Map exact labelled blocks in the original and placed copy of one body. */
function copies(program: MachineProgram, proof: PrivateFrameWinProof, owner: string) {
  const before = proof.functions.find(({ id }) => id === owner);
  const after = program.functions.find(({ id }) => id === owner);
  if (
    before === undefined ||
    after === undefined ||
    before.blocks[0]?.label !== after.blocks[0]?.label
  )
    return;
  const blocks = (body: MachineFunction) =>
    new Map(body.blocks.map((block) => [block.label, block]));
  return { before: blocks(before), after: blocks(after), body: after };
}

/**
 * Verify the exact result, single reader and enemy branch in the linked image.
 * The returned graph is only for continuation walks: the proved reversal
 * still reads Z, but its impossible successor cannot observe earlier state.
 * Assembly and cost always use the untouched placed program.
 */
export function privateFrameContinuationProgram(
  program: MachineProgram,
  proof: PrivateFrameWinProof,
  residentEnd: number,
): MachineProgram | undefined {
  const frame = copies(program, proof, proof.frame);
  const enemy = copies(program, proof, proof.enemy);
  const main = copies(program, proof, proof.main);
  if (frame === undefined || enemy === undefined || main === undefined) return;
  const row = frame.after.get(proof.row);
  const ret = frame.after.get(proof.returned);
  const removed = frame.after.get(proof.removed);
  const frameParents = reachablePredecessors(frame.body);
  /** Require the exact direct edges; a side entry could bypass a test or supply stale carry. */
  const onlyFrom = (label: string, ...expected: string[]) => {
    const actual = frameParents.get(label);
    return (
      actual?.length === expected.length && expected.every((parent) => actual.includes(parent))
    );
  };
  if (
    !isDeepStrictEqual(
      frame.after.get(proof.guard)?.instructions.slice(-2),
      frame.before.get(proof.guard)?.instructions.slice(-2),
    ) ||
    ![proof.column, proof.row].every((label) =>
      isDeepStrictEqual(
        frame.after.get(label)?.instructions,
        frame.before.get(label)?.instructions,
      ),
    ) ||
    !placedBranch(frame.before, frame.after, proof.guard, "bcc") ||
    !placedBranch(frame.before, frame.after, proof.column, "bcc") ||
    !onlyFrom(proof.column, proof.guard) ||
    !onlyFrom(proof.row, proof.column) ||
    !onlyFrom(proof.returned, proof.guard, proof.column, proof.row) ||
    row?.terminator.kind !== "fallthrough" ||
    !adjacent(frame.after, row) ||
    endpoint(frame.after, row.terminator.target) !== proof.returned ||
    ret?.instructions.length !== 0 ||
    ret.terminator.kind !== "return" ||
    ret.terminator.opcode !== "rts" ||
    removed?.instructions.length !== 0 ||
    removed.terminator.kind !== "unreachable" ||
    frame.body.blocks.filter(({ terminator }) => terminator.kind === "return").length !== 1
  )
    return;

  const bodies = [program.startup, ...program.functions];
  const sites = directCallSites(bodies, frame.body);
  const caller = sites?.[0];
  if (
    sites?.length !== 1 ||
    caller?.caller !== main.body ||
    caller.index !== 0 ||
    caller.block.label !== proof.result.location.consumer ||
    caller.block.instructions.length !== 1 ||
    !placedBranch(main.before, main.after, caller.block.label, "bcs")
  )
    return;

  const reversal = enemy.after.get(proof.reversalStore);
  const edge = reversal?.terminator;
  const impossible = enemy.after.get(proof.falseReversal);
  const parents = reachablePredecessors(enemy.body);
  const incoming = parents.get(proof.reversalStore);
  const calls = directCallSites(bodies, enemy.body);
  if (
    calls?.length !== 1 ||
    calls[0]?.caller !== frame.body ||
    reversal === undefined ||
    edge?.kind !== "branch" ||
    edge.opcode !== "beq" ||
    edge.fallthrough !== proof.falseReversal ||
    impossible?.instructions.length !== 0 ||
    impossible.terminator.kind !== "unreachable" ||
    impossible.origin === undefined ||
    impossible.origin < 0x0200 ||
    impossible.origin > residentEnd ||
    incoming?.length !== 1 ||
    incoming[0] !== proof.reversalTest ||
    ![proof.reversalTest, proof.reversalStore].every((label) =>
      isDeepStrictEqual(
        enemy.after.get(label)?.instructions,
        enemy.before.get(label)?.instructions,
      ),
    ) ||
    !placedBranch(enemy.before, enemy.after, proof.reversalTest, "bne") ||
    !placedBranch(enemy.before, enemy.after, proof.reversalStore, "bne")
  )
    return;

  const { a, n, z, c } = BYTE_WINDOW_CHANGED;
  const successors = machineSuccessors(caller.block).map((label) => main.after.get(label));
  if (successors.length !== 2 || successors.some((block) => block === undefined)) return;
  const provedReversal = Object.freeze({
    ...reversal,
    terminator: Object.freeze({ ...edge, fallthrough: edge.target }),
  });
  const proofEnemy = Object.freeze({
    ...enemy.body,
    blocks: Object.freeze(
      enemy.body.blocks.map((block) => (block === reversal ? provedReversal : block)),
    ),
  });
  const view = Object.freeze({
    ...program,
    functions: Object.freeze(
      program.functions.map((body) => (body === enemy.body ? proofEnemy : body)),
    ),
  });
  return continuationsIgnoreState(
    view,
    successors.map((block) => ({ block: block!, index: 0, changed: a | n | z | c })),
  )
    ? view
    : undefined;
}
