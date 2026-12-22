import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "../machine/machine-types.js";
import type { RouteProofSourceSite } from "../machine/route-proof.js";
import type { SemanticBlock } from "../semantic/operations.js";
import { constantBranchEdges } from "./entry-constant-branch.js";
import { placedEdges, reservePlacedCycleBlock, zeroClockEndpoint } from "./entry-cycle-edges.js";
import type { PlacedCycleEdge } from "./entry-cycle-edges.js";
import { deriveCountedCycleControls, deriveCycleLoopBoundaries } from "./entry-path-cycles.js";
import type { CountedCycleControl } from "./entry-cycle-differences.js";
import { steadyCallTransfer } from "./entry-steady-call.js";
import {
  routeCertifiedRead,
  routeDeviceAddress,
  routeMemoryAddress,
  routeReadsMemory,
  routeAddressValue,
  routePlacementInput,
} from "./route-memory.js";
import { createRouteValueFacts } from "./route-value-flow.js";
import type { RouteValueFacts } from "./route-value-flow.js";

/** Source block identity, with its one physical entry in this construction. */
export interface RouteSegment {
  /** Source function, execution domain and source block identity. */
  readonly key: string;
  /** Platform startup has no source block; it is traversed from actual incoming edges. */
  readonly source: SemanticBlock | undefined;
  /** First source-associated physical block. */
  readonly entry: string;
  /** Every actual machine block attributed to this source block. */
  readonly labels: ReadonlySet<string>;
  /** Original source extents for cost explanations. */
  readonly sites: readonly RouteProofSourceSite[];
}

/** Final-layout lookup tables; no generated-name inference supplies an anchor. */
export interface RouteSegmentTable {
  /** Per-attempt reaching definitions and taint; never reused by the direct-table cache. */
  readonly inputs: RouteValueFacts;
  /** The exact placed construction from which the table was collected. */
  readonly program: MachineProgram;
  /** Physical blocks and function-entry aliases. */
  readonly blocks: ReadonlyMap<string, MachineBlock>;
  /** Source owner of every physical block. */
  readonly owners: ReadonlyMap<string, RouteSegment>;
  /** Unique source anchors in this construction. */
  readonly segments: ReadonlyMap<string, RouteSegment>;
  /** Actual call targets, distinguished by source function and execution domain. */
  readonly functions: ReadonlyMap<string, string>;
  /** Actual physical entries used by the shared terminal-call recognizer. */
  readonly entries: ReadonlyMap<string, MachineBlock>;
  /** Counted controls already validated by the absolute-cost walker. */
  readonly controls: ReadonlyMap<string, CountedCycleControl>;
  /** Number of internal predecessors at each physical label. */
  readonly incoming: ReadonlyMap<string, number>;
  /** Repeated-entry labels actually recognized by the shared absolute walker. */
  readonly loopBoundaries: ReadonlySet<string>;
}

/** One straight-line fragment, ending at a decision, source boundary or return. */
export interface RouteSlice {
  /** Blocks whose work is charged once, at the first block. */
  readonly blocks: readonly MachineBlock[];
  /** Instructions in their actual execution order, including calls. */
  readonly instructions: readonly MachineInstruction[];
  /** Already executed internal jumps and fallthroughs. */
  readonly clocks: number;
  /** Final outgoing alternatives, in normalized flag order. */
  readonly edges: readonly PlacedCycleEdge[];
  /** Normalized flag decision, or null for a non-branch. */
  readonly decision: string | null;
  /** Exact source owner of this fragment. */
  readonly segment: RouteSegment;
}

/** Nonempty source references, independent of physical block names and addresses. */
function sourceSites(
  source: SemanticBlock | undefined,
  fn: MachineFunction,
  program: MachineProgram,
): readonly RouteProofSourceSite[] {
  const spans = source?.operations.map((operation) => operation.span) ?? [];
  if (spans.length === 0) {
    const span = fn.sourceFunction?.span ?? program.cycleSource?.semantic.main.span;
    if (span !== undefined) spans.push(span);
  }
  const sites = new Map<string, RouteProofSourceSite>();
  for (const span of spans) {
    if (span.start < 0 || span.end < span.start) return [];
    const site = { path: span.sourceId, startByte: span.start, endByte: span.end };
    sites.set(JSON.stringify(site), site);
  }
  return [...sites.values()].sort(
    (left, right) =>
      Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)) ||
      left.startByte - right.startByte ||
      left.endByte - right.endByte,
  );
}

/** Source ownership and the actual ABI domain, never a generated function suffix. */
function functionKey(fn: MachineFunction, program: MachineProgram): string | undefined {
  if (fn === program.startup) return "platform-startup";
  if (fn.sourceFunction === undefined) return undefined;
  const context = fn.executionContext ?? { domain: "main", irq: 0, nmi: 0 };
  return JSON.stringify([
    bindingIdentityKey(fn.sourceFunction),
    context.domain,
    context.irq,
    context.nmi,
    context.activationRoot ?? null,
    context.localIrqDepth ?? 0,
    context.localNmiDepth ?? 0,
    context.entrySlot ?? null,
    context.releaseVariant ?? null,
  ]);
}

/**
 * Collect complete costing associations, refusing missing or multiply entered anchors.
 * Observer-only associations cannot fill a costing gap.
 * @param program Actual feasible final construction, not a lowering reference.
 * @returns A bounded complete table, or no usable correspondence.
 * @example const table = collectRouteSegments(directLayout.program);
 */
export function collectRouteSegments(program: MachineProgram): RouteSegmentTable | undefined {
  const blocks = new Map<string, MachineBlock>();
  const owners = new Map<string, RouteSegment>();
  const segments = new Map<string, RouteSegment>();
  const functions = new Map<string, string>();
  const functionKeys = new Set<string>();
  const occupied = new Set<number>();
  let work = 0;
  for (const fn of [program.startup, ...program.functions]) {
    const key = functionKey(fn, program);
    if (key === undefined || functionKeys.has(key) || fn.blocks.length === 0) return undefined;
    functionKeys.add(key);
    functions.set(fn.id, key);
    const bodyLabels = new Set(fn.blocks.map((block) => block.label));
    for (const block of fn.blocks) {
      if (++work > 200_000 || blocks.has(block.label) || !reservePlacedCycleBlock(block, occupied))
        return undefined;
      blocks.set(block.label, block);
    }
    // Expanded occurrences need their own unique anchors. A mapping that only
    // retains their common source block cannot establish that correspondence.
    if ((fn.fixedLoopProofs?.length ?? 0) > 0) return undefined;
    const mappings =
      fn === program.startup
        ? [[undefined, fn.blocks.map((block) => block.label)] as const]
        : fn.cycleBlocks;
    if (mappings === undefined || mappings.length === 0) return undefined;
    const owned = new Set<string>();
    for (const [source, labels] of mappings) {
      work += source?.operations.length ?? 0;
      if (work > 200_000) return undefined;
      const entry = labels[0];
      const sites = sourceSites(source, fn, program);
      const anchor = JSON.stringify([key, source?.id ?? null]);
      if (entry === undefined || segments.has(anchor) || sites.length === 0) return undefined;
      const group: RouteSegment = {
        key: anchor,
        source,
        entry,
        labels: new Set(labels),
        sites,
      };
      if (group.labels.size !== labels.length) return undefined;
      segments.set(anchor, group);
      for (const label of labels) {
        if (++work > 200_000 || owned.has(label) || !bodyLabels.has(label)) return undefined;
        owned.add(label);
        owners.set(label, group);
      }
    }
    if (owned.size !== fn.blocks.length) return undefined;
  }
  for (const fn of [program.startup, ...program.functions]) {
    const first = fn.blocks[0]!;
    if (blocks.has(fn.id) && blocks.get(fn.id) !== first) return undefined;
    blocks.set(fn.id, first);
  }
  const incoming = new Map<RouteSegment, Set<string>>();
  const internalIncoming = new Map<string, number>();
  const enter = (target: string, from?: RouteSegment): boolean => {
    const block = blocks.get(target);
    const owner = block === undefined ? undefined : owners.get(block.label);
    if (block === undefined || owner === undefined) return false;
    if (owner !== from && owner.source !== undefined) {
      const endpoint = zeroClockEndpoint(block.label, blocks);
      if (endpoint === undefined) return false;
      const entries = incoming.get(owner) ?? new Set<string>();
      entries.add(endpoint);
      incoming.set(owner, entries);
    }
    return true;
  };
  for (const fn of [program.startup, ...program.functions]) {
    if (!enter(fn.blocks[0]!.label)) return undefined;
    for (const block of fn.blocks) {
      const owner = owners.get(block.label);
      const noReturn = block.terminator.kind === "unreachable";
      const edges = noReturn ? [] : placedEdges(block, blocks);
      if (edges === null) return undefined;
      for (const edge of edges) {
        if (++work > 200_000 || !enter(edge.target, owner)) return undefined;
        const target = blocks.get(edge.target);
        if (target !== undefined && owners.get(target.label) === owner)
          internalIncoming.set(target.label, (internalIncoming.get(target.label) ?? 0) + 1);
      }
      for (const instruction of block.instructions) {
        if (++work > 200_000) return undefined;
        if (instruction.opcode !== "jsr") continue;
        if (
          instruction.operand?.kind !== "label" ||
          (instruction.operand.offset ?? 0) !== 0 ||
          !functions.has(instruction.operand.label) ||
          !enter(instruction.operand.label)
        )
          return undefined;
      }
    }
  }
  for (const [segment, entries] of incoming) {
    const endpoint = zeroClockEndpoint(segment.entry, blocks);
    if (entries.size !== 1 || endpoint === undefined || !entries.has(endpoint)) return undefined;
  }
  const entries = new Map([...functions.keys()].map((id) => [id, blocks.get(id)!] as const));
  const controls = deriveCountedCycleControls(program);
  const loopBoundaries = deriveCycleLoopBoundaries(program);
  if (controls === undefined || loopBoundaries === undefined) return undefined;
  return {
    inputs: createRouteValueFacts(),
    program,
    blocks,
    owners,
    segments,
    functions,
    entries,
    controls,
    incoming: internalIncoming,
    loopBoundaries,
  };
}

/** Normalize inverse branches, including inverse-branch-over-JMP repair. */
function normalizedEdges(
  block: MachineBlock,
  table: RouteSegmentTable,
):
  | {
      edges: readonly PlacedCycleEdge[];
      decision: string | null;
      prefix?: MachineBlock;
    }
  | undefined {
  const call = steadyCallTransfer(block, table.entries);
  if (call !== null) return { edges: [call.edge], decision: null, prefix: call.prefix };
  const placed = placedEdges(block, table.blocks);
  if (placed === null) return undefined;
  const edges = constantBranchEdges(block, placed, table.program);
  const end = block.terminator;
  if (edges.length !== 2 || (end.kind !== "branch" && end.kind !== "long-branch"))
    return { edges, decision: null };
  const opposites = new Map([
    ["bne", "beq"],
    ["bcc", "bcs"],
    ["bpl", "bmi"],
    ["bvc", "bvs"],
  ]);
  const positive = opposites.get(end.opcode);
  return positive === undefined
    ? { edges, decision: end.opcode }
    : { edges: [...edges].reverse(), decision: positive };
}

/**
 * Collapse only straight-line internal transfers. Source boundaries and joins stay visible.
 * @param table Complete final-layout associations.
 * @param entry Actual physical entry reached in this context.
 * @returns One bounded fragment or no proof for an unstructured cycle/transfer.
 * @example const slice = routeSlice(table, entryLabel);
 */
export function routeSlice(table: RouteSegmentTable, entry: string): RouteSlice | undefined {
  let block = table.blocks.get(entry);
  const segment = block === undefined ? undefined : table.owners.get(block.label);
  if (block === undefined || segment === undefined) return undefined;
  const blocks: MachineBlock[] = [];
  const instructions: MachineInstruction[] = [];
  let clocks = 0;
  const visited = new Set<string>();
  while (block !== undefined && !visited.has(block.label) && blocks.length <= 192) {
    visited.add(block.label);
    blocks.push(block);
    const outgoing = normalizedEdges(block, table);
    if (outgoing === undefined) return undefined;
    instructions.push(...(outgoing.prefix?.instructions ?? block.instructions));
    const target = outgoing.edges.length === 1 ? outgoing.edges[0] : undefined;
    if (target === undefined || !segment.labels.has(target.target))
      return { blocks, instructions, clocks, ...outgoing, segment };
    // A join can be reached from another fragment. Charging it as a prefix here
    // as well would double-count work when the walk follows that other entry.
    const incoming = table.incoming.get(target.target) ?? 0;
    if (incoming > 1 || visited.has(target.target))
      return { blocks, instructions, clocks, ...outgoing, segment };
    clocks += target.clocks;
    block = table.blocks.get(target.target);
  }
  return undefined;
}

/**
 * Compare the actual computation, not its nominal clock range.
 * Physical storage is named by its certified demand; source data retains its
 * original label. Placement-sensitive penalties are checked separately.
 * @param instruction Selected instruction with original source and physical operands.
 * @param table Exact construction owning its storage certificate.
 * @param matchedStore The same backward walk authenticated the last store of this byte on both sides.
 * @param pairedInput The ordered source/address/count proof authenticated this external input read.
 * @returns A computation identity, or a fresh never-matching identity for an unauthenticated read.
 */
export function routeInstructionIdentity(
  instruction: MachineInstruction,
  table: RouteSegmentTable,
  matchedStore = false,
  pairedInput = false,
): string | symbol {
  if (routeReadsMemory(instruction) && table.inputs.produced.has(instruction))
    return Symbol("tainted-memory-read");
  if (
    !pairedInput &&
    routeReadsMemory(instruction) &&
    !routeCertifiedRead(instruction, table.program, table.inputs.initialized.has(instruction))
  ) {
    const address = routeMemoryAddress(instruction, table.program);
    if (
      !matchedStore ||
      address === undefined ||
      routeDeviceAddress(address) ||
      instruction.memory.some((effect) => effect.volatile)
    )
      return Symbol("uncorrelated-memory-read");
  }
  let operand: unknown = instruction.operand;
  if (routePlacementInput(instruction)) {
    const value = routeAddressValue(instruction, table.program);
    if (value === undefined) return Symbol("unresolved-address-value");
    operand = { kind: "immediate", value };
  } else if (instruction.operand?.kind === "absolute") {
    const address = instruction.operand.value;
    const homes = table.program.cycleStorage?.homes.filter(
      (home) => address >= home.address && address < home.address + home.bytes,
    );
    if (homes?.length === 1) {
      const home = homes[0]!;
      operand = {
        kind: "certified-home",
        requestId: home.requestId,
        offset: address - home.address,
      };
    }
  }
  return JSON.stringify([
    instruction.opcode,
    instruction.mode,
    operand,
    instruction.source,
    instruction.sourceIteration ?? null,
    instruction.uses,
    instruction.defines,
  ]);
}

/**
 * Equal variable instruction clocks require equal effective bases, not just
 * equal opcode ranges. A relocated table or pointer therefore cannot cancel.
 * @param left Direct-build instruction.
 * @param leftTable Actual direct placement.
 * @param right Corresponding challenger instruction.
 * @param rightTable Actual challenger placement.
 * @returns Whether this instruction's timing condition is identical; index-state equality is separate.
 */
export function sameRoutePenalty(
  left: MachineInstruction,
  leftTable: RouteSegmentTable,
  right: MachineInstruction,
  rightTable: RouteSegmentTable,
): boolean {
  if (left.cost.minCycles !== right.cost.minCycles || left.cost.maxCycles !== right.cost.maxCycles)
    return false;
  if (left.cost.minCycles === left.cost.maxCycles) return true;
  const address = (instruction: MachineInstruction, table: RouteSegmentTable) => {
    const operand = instruction.operand;
    if (operand?.kind === "absolute") return operand.value;
    if (operand?.kind !== "label" || operand.addressByte !== undefined) return undefined;
    const base = table.program.cycleData?.find(([label]) => label === operand.label)?.[1];
    return base === undefined ? undefined : base + (operand.offset ?? 0);
  };
  const base = address(left, leftTable);
  return (
    base !== undefined &&
    base === address(right, rightTable) &&
    (left.mode === "absolute-x" || left.mode === "absolute-y")
  );
}
