import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { BindingId } from "../frontend/semantic-types.js";
import { continuationsIgnoreState } from "../machine/byte-update-continuations.js";
import { asynchronousWritersPossible } from "../machine/fixed-loop-selection.js";
import { BYTE_WINDOW_CHANGED, machineSuccessors } from "../machine/lower-control.js";
import { SCREEN_FILL_POINTERS } from "../machine/lower-pointer-screen-fill.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "../machine/machine-types.js";
import { instructionAccessEnvelope } from "../machine/nmos6510-access.js";
import { reachablePredecessors } from "../machine/register-carries.js";
import { validFixedLoopFacts } from "../semantic/aggregate-place-proof.js";
import type { FixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import type { MemoryWriteOperation, SemanticBlock } from "../semantic/operations.js";
import {
  counterByteWrites,
  heldRawRows,
  heldRowTilePair,
  orderedScreenFills,
} from "../semantic/ordered-raw-writes.js";
import type { OrderedScreenFill } from "../semantic/ordered-raw-writes.js";
import { failure } from "./size-observer-raw-layout.js";
import type { ResidualFailure } from "./size-observer-raw-layout.js";
import type { StorageInventory } from "../storage/storage-types.js";
import { isPalKernalPrg } from "../target/profile.js";
import type { FinalObserverInput } from "./size-observers.js";

/** Source obligations discharged by the independently decoded page chain. */
export interface ScreenFillProof {
  /** Header and body whose ordinary control edges have been replaced. */
  readonly blocks: ReadonlySet<SemanticBlock>;
  /** The paired writes, kept separate from all ordinary raw templates. */
  readonly writes: ReadonlySet<MemoryWriteOperation>;
}

/** The selected opcode and byte immediate must agree with the source value. */
function immediate(instruction: MachineInstruction | undefined, opcode: string, value: number) {
  return (
    instruction?.opcode === opcode &&
    instruction.mode === "immediate" &&
    instruction.operand?.kind === "immediate" &&
    instruction.operand.value === value
  );
}

/** Follow physical empty transfers introduced by fallthrough and branch placement. */
function reachesLabel(
  from: string,
  to: string,
  blocks: ReadonlyMap<string, MachineBlock>,
): boolean {
  const visited = new Set<string>();
  while (from !== to && !visited.has(from)) {
    visited.add(from);
    const block = blocks.get(from);
    const edge = block?.terminator;
    if (block?.instructions.length !== 0 || (edge?.kind !== "jump" && edge?.kind !== "fallthrough"))
      return false;
    from = edge.target;
  }
  return from === to;
}

/** Both selected store modes provisionally read the exact byte they write. */
function sameStoreEnvelope(
  access: ReturnType<typeof instructionAccessEnvelope>,
  base: number,
  maximum: number,
): boolean {
  const effects = access?.filter(({ role }) => role === "dummy" || role === "data") ?? [];
  return (
    effects.length === 2 &&
    effects[0]?.kind === "read" &&
    effects[0].role === "dummy" &&
    effects[1]?.kind === "write" &&
    effects[1].role === "data" &&
    effects.every(
      ({ ranges }) =>
        ranges.length === 1 && ranges[0]?.start === base && ranges[0].end === base + maximum,
    )
  );
}

/**
 * Validate the exact two-pointer setup, wrap and last-page limit. Both
 * pointers' low bytes remain zero, so the certified page and Y intervals
 * also determine every provisional NMOS read before the store.
 */
function pointerFillFailure(
  input: FinalObserverInput,
  fill: OrderedScreenFill,
  preheader: MachineBlock | undefined,
  setup: MachineBlock,
  work: readonly MachineBlock[],
  actual: ReadonlyMap<string, MachineBlock>,
  exit: string,
  covered: Set<MachineInstruction>,
): string | null {
  const [body, low, high, advance] = work;
  const { certificate } = input.candidate.shared.certificate;
  const owner = bindingIdentityKey(fill.loop.function.id);
  const colorId = `machine:${owner}:${SCREEN_FILL_POINTERS.color}`;
  const screenId = `machine:${owner}:${SCREEN_FILL_POINTERS.screen}`;
  const home = (id: string) =>
    certificate.homes.find(
      (row) => row.requestId === id && row.region === "zero-page" && row.bytes === 2,
    )?.address;
  const screen = home(screenId);
  const color = home(colorId);
  const interference = certificate.interference.some(
    ({ left, right }) =>
      (left === screenId && right === colorId) || (left === colorId && right === screenId),
  );
  if (
    fill.cells !== 1000 ||
    screen === undefined ||
    color === undefined ||
    screen > 0xfe ||
    color > 0xfe ||
    Math.abs(screen - color) < 2 ||
    !interference
  )
    return "Screen fill does not have two disjoint certified pointer pairs";
  const zp = (instruction: MachineInstruction | undefined, opcode: string, address: number) =>
    instruction?.opcode === opcode &&
    instruction.mode === "zero-page" &&
    instruction.operand?.kind === "absolute" &&
    instruction.operand.value === address;
  const implied = (instruction: MachineInstruction | undefined, opcode: string) =>
    instruction?.opcode === opcode && instruction.mode === "implied";
  const jumps = (block: MachineBlock, target: string) => {
    const edge = block.terminator;
    return (
      (edge.kind === "jump" || edge.kind === "fallthrough") &&
      reachesLabel(edge.target, target, actual)
    );
  };
  const branch = (block: MachineBlock, opcode: string, taken: string, next: string) => {
    const edge = block.terminator;
    return (
      edge.kind === "branch" &&
      edge.opcode === opcode &&
      reachesLabel(edge.target, taken, actual) &&
      reachesLabel(edge.fallthrough, next, actual)
    );
  };
  const [screenWrite, colorWrite] = fill.writes;
  const sharedAdvance =
    input.candidate.lowered.program.storageSelection?.sourceFacts.drawingBiasFill === true;
  const [zero, screenLow, colorLow, seedScreen] = setup.instructions;
  // TAY is an exact zero seed only with one incoming edge and a zero
  // accumulator at the end of that predecessor. Stores preserve A.
  const oneSetupEntry =
    preheader !== undefined &&
    jumps(preheader, setup.label) &&
    ![...actual.values()].some(
      (block) =>
        block !== preheader &&
        block !== setup &&
        machineSuccessors(block).some((label) => reachesLabel(label, setup.label, actual)),
    );
  const carriesZero =
    implied(zero, "tay") &&
    oneSetupEntry &&
    immediate(
      preheader.instructions.findLast(({ opcode }) => opcode !== "sta"),
      "lda",
      0,
    );
  // The shared step has only the seeded first entry and the exact INY wrap
  // edge. Neither the screen store nor the advance can be entered unseeded.
  const setupMatches = (body: MachineBlock, advance: MachineBlock) =>
    sharedAdvance
      ? setup.instructions.length === 6 &&
        immediate(seedScreen, "ldx", (screenWrite.base >> 8) - 1) &&
        immediate(setup.instructions[4], "lda", (colorWrite.base >> 8) - 1) &&
        zp(setup.instructions[5], "sta", color + 1) &&
        setup.terminator.kind === "fallthrough" &&
        setup.terminator.target === advance.label &&
        advance.terminator.kind === "fallthrough" &&
        advance.terminator.target === body.label &&
        oneSetupEntry
      : setup.instructions.length === 7 &&
        immediate(seedScreen, "ldx", screenWrite.base >> 8) &&
        zp(setup.instructions[4], "stx", screen + 1) &&
        immediate(setup.instructions[5], "lda", colorWrite.base >> 8) &&
        zp(setup.instructions[6], "sta", color + 1) &&
        jumps(setup, body.label);
  if (
    work.length !== 4 ||
    advance === undefined ||
    body === undefined ||
    low === undefined ||
    high === undefined ||
    (!immediate(zero, "ldy", 0) && !carriesZero) ||
    !zp(screenLow, "sty", screen) ||
    !zp(colorLow, "sty", color) ||
    !setupMatches(body, advance) ||
    advance.instructions.length !== 3 ||
    !implied(advance.instructions[0], "inx") ||
    !zp(advance.instructions[1], "stx", screen + 1) ||
    !zp(advance.instructions[2], "inc", color + 1) ||
    !jumps(advance, body.label) ||
    body.origin === undefined ||
    body.instructions.length !== 5 ||
    !immediate(body.instructions[0], "lda", screenWrite.value) ||
    !immediate(body.instructions[2], "lda", colorWrite.value) ||
    !implied(body.instructions[4], "iny") ||
    !branch(body, "beq", advance.label, low.label) ||
    low.instructions.length !== 1 ||
    !immediate(low.instructions[0], "cpy", fill.cells & 0xff) ||
    !branch(low, "bne", body.label, high.label) ||
    high.instructions.length !== 1 ||
    !immediate(high.instructions[0], "cpx", (screenWrite.base + fill.cells) >> 8) ||
    !branch(high, "bne", body.label, exit)
  )
    return "Screen fill pointer setup, wrap or tail is not the selected fixed stream";

  for (const [instruction, write, address, offset] of [
    [body.instructions[1], screenWrite, screen, 2],
    [body.instructions[3], colorWrite, color, 6],
  ] as const) {
    if (
      instruction?.opcode !== "sta" ||
      instruction.mode !== "indirect-indexed-y" ||
      instruction.operand?.kind !== "absolute" ||
      instruction.operand.value !== address
    )
      return "Screen fill does not write through its closed pointer pair";
    for (let page = 0; page < 4; page += 1) {
      const base = write.base + page * 256;
      const end = Math.min(256, fill.cells - page * 256) - 1;
      const access = instructionAccessEnvelope({
        cpu: input.checked.profile.cpu,
        instruction,
        pc: body.origin + offset,
        index: { start: 0, end },
        pointees: [{ start: base, end: base }],
      });
      if (!sameStoreEnvelope(access, base, end))
        return "Screen fill pointer has a different discarded read or effective write";
    }
    covered.add(instruction);
  }
  return null;
}

/**
 * Validate the actual final page bodies against the source count and pair.
 * The original layout still goes through ordinary raw induction. In the new
 * layout no source counter home supplies the index: the selected chain owns
 * X from its initialization through every full-page wrap and the tail exit.
 */
export function validateScreenFills(
  input: FinalObserverInput,
  fills: readonly OrderedScreenFill[],
  covered: Set<MachineInstruction>,
): ScreenFillProof | ResidualFailure {
  const blocks = new Set<SemanticBlock>();
  const writes = new Set<MemoryWriteOperation>();
  const cpu = input.checked.profile.cpu;
  const facts = input.candidate.lowered.program.storageSelection?.sourceFacts;
  const usePointers = facts?.orderedScreenFillUsesPointers === true;
  const sharedAdvance = facts?.drawingBiasFill === true;
  if (
    fills.length > 0 &&
    (facts?.loopPolicy !== "original" ||
      facts.startupPolicy !== "full" ||
      asynchronousWritersPossible(input.checked.program))
  )
    return failure("rejected", "Screen fill requires full entry and no asynchronous source writer");
  for (const fill of fills) {
    const { loop } = fill;
    const unsupported = (reason: string) => failure("rejected", reason, loop.comparison.span);
    if (
      !isPalKernalPrg(input.checked.profile) ||
      loop.program !== input.checked.program ||
      !validFixedLoopFacts(loop) ||
      blocks.has(loop.header) ||
      blocks.has(loop.body)
    )
      return failure(
        "error",
        "Screen fill has stale or overlapping source evidence",
        loop.comparison.span,
      );
    const expected = orderedScreenFills(input.checked.program, [loop])[0];
    if (
      expected === undefined ||
      expected.cells !== fill.cells ||
      expected.writes.some(
        (write, index) =>
          write.operation !== fill.writes[index]?.operation ||
          write.base !== fill.writes[index]?.base ||
          write.value !== fill.writes[index]?.value,
      )
    )
      return failure(
        "error",
        "Screen fill does not describe the exact ordered source pair",
        loop.comparison.span,
      );
    const functions = input.candidate.shared.layout.program.functions.filter(
      (fn) => fn.sourceFunction === loop.function.id,
    );
    const fn = functions[0];
    if (
      functions.length !== 1 ||
      fn?.executionContext?.domain !== "main" ||
      fn.executionContext.activationRoot !== undefined
    )
      return unsupported("Screen fill requires one mainline construction");
    const actual = new Map(fn.blocks.map((block) => [block.label, block] as const));
    const source = new Map(fn.observerBlocks ?? []);
    const header = source.get(loop.header);
    const setup = header?.length === 1 ? actual.get(header[0]!) : undefined;
    const preheader = source.get(loop.preheader)?.at(-1);
    const entry = preheader === undefined ? undefined : actual.get(preheader)?.terminator;
    const pages = source.get(loop.body) ?? [];
    const exit = source.get(loop.exit)?.[0];
    if (
      setup === undefined ||
      (setup.terminator.kind !== "jump" && setup.terminator.kind !== "fallthrough") ||
      (entry?.kind !== "jump" && entry?.kind !== "fallthrough") ||
      !reachesLabel(entry.target, setup.label, actual) ||
      pages.length < Math.ceil(fill.cells / 256) ||
      exit === undefined
    )
      return unsupported("Screen fill has no exact index entry and ordered pages");
    // Branch layout may insert empty jumps for a nonadjacent exit. All work
    // blocks must still belong to this body and be visited in source order.
    const work = pages
      .map((label) => actual.get(label))
      .filter((block): block is MachineBlock => (block?.instructions.length ?? 0) > 0);
    if (
      work.length !== Math.ceil(fill.cells / 256) ||
      !reachesLabel(setup.terminator.target, (sharedAdvance ? work[3] : work[0])!.label, actual)
    )
      return unsupported("Screen fill does not begin at the first page");
    const bodyLabels = new Set(pages);
    for (const block of fn.blocks) {
      if (block === setup || bodyLabels.has(block.label)) continue;
      if (
        machineSuccessors(block).some((target) =>
          work.some((page) => reachesLabel(target, page.label, actual)),
        )
      )
        return unsupported("Screen fill can be entered without initializing its index");
    }
    if (usePointers) {
      const reason = pointerFillFailure(
        input,
        expected,
        preheader === undefined ? undefined : actual.get(preheader),
        setup,
        work,
        actual,
        exit,
        covered,
      );
      if (reason !== null) return unsupported(reason);
      blocks.add(loop.header);
      blocks.add(loop.body);
      for (const write of expected.writes) writes.add(write.operation);
      continue;
    }
    if (setup.instructions.length !== 1 || !immediate(setup.instructions[0], "ldx", 0))
      return unsupported("Screen fill does not initialize its absolute index");
    for (const [page, block] of work.entries()) {
      const count = Math.min(256, fill.cells - 256 * page);
      const edge = block.terminator;
      const next = work[page + 1]?.label ?? exit;
      const [screenValue, screenStore, colorValue, colorStore, step, limit] = block.instructions;
      if (
        block.origin === undefined ||
        block.instructions.length !== (count === 256 ? 5 : 6) ||
        !immediate(screenValue, "lda", 32) ||
        !immediate(colorValue, "lda", 1) ||
        step?.opcode !== "inx" ||
        step.mode !== "implied" ||
        (count < 256 && !immediate(limit, "cpx", count)) ||
        edge.kind !== "branch" ||
        edge.opcode !== "bne" ||
        edge.target !== block.label ||
        !reachesLabel(edge.fallthrough, next, actual)
      )
        return unsupported("Screen fill has an unproved page transfer or tail limit");
      for (const [store, write, offset] of [
        [screenStore, expected.writes[0], 2],
        [colorStore, expected.writes[1], 7],
      ] as const) {
        const base = write.base + 256 * page;
        if (
          store?.opcode !== "sta" ||
          store.mode !== "absolute-x" ||
          store.operand?.kind !== "absolute" ||
          store.operand.value !== base
        )
          return unsupported("Screen fill changes a page's destination");
        const access = instructionAccessEnvelope({
          cpu,
          instruction: store,
          pc: block.origin + offset,
          index: { start: 0, end: count - 1 },
        });
        if (!sameStoreEnvelope(access, base, count - 1))
          return unsupported("Screen fill has a different discarded read or effective write");
        covered.add(store);
      }
    }
    blocks.add(loop.header);
    blocks.add(loop.body);
    for (const write of expected.writes) writes.add(write.operation);
  }
  return { blocks, writes };
}

/**
 * Walk back from the tile consumer to the producer's actual loop exit.
 * The old source exit label may be the consumer setup itself. It is the
 * producer's non-taken BNE, not that label, that proves A holds the tile.
 */
function receivesHeldTile(
  fn: MachineFunction,
  blocks: ReadonlyMap<string, MachineBlock>,
  producer: MachineBlock | undefined,
  setup: MachineBlock,
  backEdge?: MachineBlock,
): boolean {
  const entry = fn.blocks[0];
  const exit = producer?.terminator;
  if (
    entry === undefined ||
    producer === undefined ||
    exit?.kind !== "branch" ||
    exit.opcode !== "bne" ||
    !reachesLabel(exit.fallthrough, setup.label, blocks)
  )
    return false;
  const parents = reachablePredecessors(fn);
  const seen = new Set<string>();
  let label = setup.label;
  while (label !== entry.label && !seen.has(label)) {
    seen.add(label);
    const incoming = parents.get(label)?.filter((parent) => parent !== backEdge?.label);
    if (incoming?.length !== 1) return false;
    const parent = blocks.get(incoming[0]!);
    if (parent === producer) return true;
    if (
      parent?.instructions.length !== 0 ||
      (parent.terminator.kind !== "jump" && parent.terminator.kind !== "fallthrough")
    )
      return false;
    label = parent.label;
  }
  return false;
}

/**
 * Check the final single-store row before excluding its old memory-based
 * counter steps. The surrounding raw proof still checks both actual layouts,
 * including the same destination range against every allocated object.
 * @param input Canonical source and final candidate placement.
 * @param rows The exact pending row facts offered to lowering.
 * @param covered Receives only physical stores whose access envelopes close.
 * @returns The independently decoded bodies and writes, or a refusal.
 */
export function validateHeldRawRows(
  input: FinalObserverInput,
  rows: readonly FixedLoopFacts[],
  covered: Set<MachineInstruction>,
): ScreenFillProof | ResidualFailure {
  const blocks = new Set<SemanticBlock>();
  const writes = new Set<MemoryWriteOperation>();
  if (rows.length === 0) return { blocks, writes };
  const { checked, candidate } = input;
  const facts = candidate.lowered.program.storageSelection?.sourceFacts;
  if (
    new Set(rows.map(({ initialization }) => initialization)).size !== rows.length ||
    rows.some((row) => row.program !== checked.program || !validFixedLoopFacts(row))
  )
    return failure("error", "Held row source evidence is stale or duplicated");
  if (
    facts?.loopPolicy !== "original" ||
    facts.startupPolicy !== "full" ||
    !isPalKernalPrg(checked.profile) ||
    asynchronousWritersPossible(checked.program) ||
    rows.some(
      (row) => !facts.orderedScreenFills?.some(({ loop }) => loop.function === row.function),
    )
  )
    return failure("rejected", "Held rows require the ordinary mainline screen construction");
  if (heldRawRows(rows).length !== rows.length)
    return failure("rejected", "Held rows do not own every use of their counters");
  const sharedTile = facts.reuseHeldDrawingTile === true ? heldRowTilePair(rows) : undefined;
  if (facts.reuseHeldDrawingTile === true && sharedTile === undefined)
    return failure("rejected", "Held tile needs two consecutive rows storing the same value");

  for (const row of rows) {
    const decline = (reason: string) => failure("rejected", reason, row.comparison.span);
    const [write] = counterByteWrites(row);
    const [fn, ...other] = candidate.shared.layout.program.functions.filter(
      ({ sourceFunction }) => sourceFunction === row.function.id,
    );
    if (
      write === undefined ||
      row.initial.kind !== "constant" ||
      fn?.executionContext?.domain !== "main" ||
      fn.executionContext.activationRoot !== undefined ||
      other.length !== 0 ||
      blocks.has(row.header) ||
      blocks.has(row.body)
    )
      return decline("Held row does not have one exact mainline body");
    const actual = new Map(fn.blocks.map((block) => [block.label, block]));
    const source = new Map(fn.observerBlocks ?? []);
    const placed = (block: SemanticBlock) => {
      const labels = source.get(block);
      return labels?.length === 1 ? actual.get(labels[0]!) : undefined;
    };
    const setup = placed(row.preheader);
    const header = placed(row.header);
    const body = placed(row.body);
    const exit = source.get(row.exit)?.[0];
    const reusesTile = sharedTile?.consumer === row;
    const biased = reusesTile && facts.drawingBiasFill === true;
    const bias = biased ? sharedTile.producer.bound - row.initial.value : 0;
    const indexStart = row.initial.value + bias;
    const indexEnd = row.bound + bias;
    if (
      setup === undefined ||
      header === undefined ||
      body?.origin === undefined ||
      exit === undefined ||
      header.instructions.length !== 0 ||
      !reachesLabel(header.label, body.label, actual) ||
      (setup.terminator.kind !== "jump" && setup.terminator.kind !== "fallthrough") ||
      !reachesLabel(setup.terminator.target, body.label, actual) ||
      setup.instructions.length !== (biased ? 0 : reusesTile ? 1 : 2) ||
      (!biased && !immediate(setup.instructions[0], "ldx", row.initial.value)) ||
      (!reusesTile && !immediate(setup.instructions[1], "lda", write.value))
    )
      return decline("Held row has no exact X and tile setup");
    // The consumer store does not read N/Z left by LDX. Its INX defines
    // them before the bound comparison and the branch.
    const producer = reusesTile ? placed(sharedTile.producer.body) : undefined;
    if (
      reusesTile &&
      !receivesHeldTile(fn, actual, producer, biased ? body : setup, biased ? body : undefined)
    )
      return decline("Held tile can reach the second setup without the first row's exit");

    // Nothing may enter the store using registers left by another source path.
    if (
      (sharedTile !== undefined &&
        fn.blocks[0] !== undefined &&
        reachesLabel(fn.blocks[0].label, body.label, actual)) ||
      fn.blocks.some(
        (block) =>
          block !== setup &&
          block !== header &&
          block !== body &&
          (!biased || block !== producer) &&
          machineSuccessors(block).some((label) => reachesLabel(label, body.label, actual)),
      )
    )
      return decline("Held row store can bypass its register setup");

    const [store, step, limit] = body.instructions;
    const edge = body.terminator;
    // Removing the ledge reset makes the ground loop's source exit an
    // empty alias. The placed branch may already name the alias's target.
    const exitMatches =
      edge.kind === "branch" &&
      (reachesLabel(edge.fallthrough, exit, actual) ||
        (facts.drawingBiasFill === true &&
          sharedTile?.producer === row &&
          actual.get(exit)?.origin === actual.get(edge.fallthrough)?.origin &&
          reachesLabel(exit, edge.fallthrough, actual)));
    if (
      (biased && (bias <= 0 || indexEnd > 0xff)) ||
      body.instructions.length !== 3 ||
      store?.opcode !== "sta" ||
      store.mode !== "absolute-x" ||
      store.operand?.kind !== "absolute" ||
      store.operand.value !== write.base - bias ||
      store.source !== write.operation.span ||
      step?.opcode !== "inx" ||
      step.mode !== "implied" ||
      !immediate(limit, "cpx", indexEnd) ||
      edge.kind !== "branch" ||
      edge.opcode !== "bne" ||
      edge.target !== body.label ||
      !exitMatches
    )
      return decline("Held row changes its store, step or exit");
    const access = instructionAccessEnvelope({
      cpu: checked.profile.cpu,
      instruction: store,
      pc: body.origin,
      index: { start: indexStart, end: indexEnd - 1 },
    });
    if (
      !sameStoreEnvelope(access, write.base + row.initial.value, row.bound - 1 - row.initial.value)
    )
      return decline(
        biased
          ? "Carried row index changes a discarded read or effective write"
          : "Held row changes a discarded read or effective write",
      );
    covered.add(store);
    blocks.add(row.header);
    blocks.add(row.body);
    writes.add(write.operation);
  }
  return { blocks, writes };
}

/**
 * Check the changed physical X at the ledge exit across the actual callers.
 * The unbiased and biased bounds both finish at equality, so flags agree.
 * Use the final continuation view, which also proves any impossible frame edge.
 */
export function carriedDrawingExitCloses(
  program: MachineProgram,
  rows: readonly FixedLoopFacts[],
): boolean {
  const row = heldRowTilePair(rows)?.consumer;
  const owner = program.functions.find(({ sourceFunction }) => sourceFunction === row?.function.id);
  const labels = owner?.observerBlocks?.find(([block]) => block === row?.exit)?.[1];
  const exit = owner?.blocks.find(({ label }) => label === labels?.[0]);
  return (
    exit !== undefined &&
    continuationsIgnoreState(program, [{ block: exit, index: 0, changed: BYTE_WINDOW_CHANGED.x }])
  );
}

/** The certified storage facts a counter-home proof reads from one candidate. */
export interface CounterHomeClosure {
  /** Certified storage inventory of the candidate. */
  readonly certificate: { readonly inventory: Pick<StorageInventory, "requests"> };
}

/** The loop identities a counter-home proof reads. */
export interface CounterLoop {
  /** Private word binding updated by the loop. */
  readonly counter: BindingId;
  /** Source function that owns the loop. */
  readonly function: { readonly id: BindingId };
}

/** Certified homes of a loop's own mainline word counter. */
export function counterHomeRequests(shared: CounterHomeClosure, loop: CounterLoop) {
  return shared.certificate.inventory.requests.filter(
    (request) =>
      request.binding !== null &&
      bindingIdentityKey(request.binding) === bindingIdentityKey(loop.counter) &&
      bindingIdentityKey(request.owner) === bindingIdentityKey(loop.function.id) &&
      (request.domain === undefined || request.domain === "main") &&
      request.activationRoot === undefined,
  );
}

/**
 * Screen fill resets that the candidate may omit. The admitted fill has no
 * counter access outside its loop, and its paged lowering never reads the
 * counter. When no instruction anywhere names the counter home and the
 * function reports it unmaterialized, no code can observe the reset. Binding
 * turns every home into a plain address that overlapping homes share, so the
 * proof reads the candidate's symbolic instructions, which keep each request.
 * @param shared Certified storage of the candidate.
 * @param symbolic The candidate's selected instructions before binding.
 * @param fills Admitted ordered screen fills.
 * @param paged Source loop bodies replaced by paged fill lowering.
 * @returns The source resets the candidate does not have to write.
 */
export function unmaterializedFillResets<Block, Reset>(
  shared: CounterHomeClosure,
  symbolic: Pick<MachineProgram, "functions" | "startup">,
  fills: readonly {
    readonly loop: CounterLoop & {
      readonly body: Block;
      readonly outsideAccesses: readonly unknown[];
      readonly initialization: Reset;
    };
  }[],
  paged: ReadonlySet<Block>,
): Reset[] {
  const mentioned = new Set(
    [...symbolic.functions, symbolic.startup].flatMap(({ blocks }) =>
      blocks.flatMap(({ instructions }) =>
        instructions.flatMap(({ operand }) =>
          operand?.kind === "storage" || operand?.kind === "indirect-y" ? [operand.requestId] : [],
        ),
      ),
    ),
  );
  return fills.flatMap(({ loop }) => {
    const requests = counterHomeRequests(shared, loop);
    const owner = symbolic.functions.filter((fn) => fn.sourceFunction === loop.function.id);
    return paged.has(loop.body) &&
      loop.outsideAccesses.length === 0 &&
      requests.length === 1 &&
      owner.length === 1 &&
      owner[0]!.unmaterializedHomes?.includes(requests[0]!.id) === true &&
      !mentioned.has(requests[0]!.id)
      ? [loop.initialization]
      : [];
  });
}
