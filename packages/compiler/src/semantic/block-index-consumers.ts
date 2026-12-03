import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { semanticTypeSize } from "../frontend/semantic-type-relations.js";
import type {
  CallOperation,
  SemanticBlock,
  SemanticOperation,
  SemanticPlace,
  ValueId,
} from "./operations.js";
import {
  constantValue,
  restoredSpriteSelectorOperand,
  staticPlaceOffset,
} from "./block-index-values.js";
import { couldBeSpritePointer } from "../target/vic-fetch.js";
import { operationValueUses } from "./lower-control.js";
import type { ProgramWalk, ScannedBody } from "./block-index-program.js";
import { terminalBorrowedByteUse, terminalBorrowedByteWrite } from "./block-index-borrow.js";
import {
  SPRITE_POINTER_CAPABILITY,
  isBoundedCpuSelectorStore,
  moduleByteTerminalUse,
  restoredXorSpriteUse,
  terminalBooleanArguments,
  terminalRamBranches,
  terminalSelectorUse,
} from "./block-index-terminal.js";
import {
  SELECTOR_PRESERVING_UNARY,
  UNSHIFTED,
  complemented,
  displaced,
  negated,
} from "./block-index-selector.js";
import type { SelectorReach, SelectorState } from "./block-index-selector.js";

/**
 * The arguments that make the video chip fetch the object a value was computed
 * from, by capability and exact argument position.
 *
 * Belonging to the `c64.vic.*` namespace is not the question. A border colour, a
 * sprite's colour, its position and its index are ordinary numbers, and nothing
 * about writing one makes the chip read the object whose address happened to be
 * divided to produce it. Demanding chip-visible storage for that object narrows
 * storage the chip never looks at, which for a large object can leave no legal
 * home at all. A sprite block number is the one argument this pass recognizes
 * whose value decides where the chip looks.
 *
 * The capabilities that take an address rather than a block number — the sprite,
 * charset, bitmap and screen selectors — prove their own bank, window and
 * alignment constraints when they are lowered. They are deliberately absent:
 * their argument is an address, so even where such arithmetic appears inside one
 * it denotes some other address rather than this object's block.
 */
const VIC_FETCH_ARGUMENTS: ReadonlyMap<string, number> = new Map([[SPRITE_POINTER_CAPABILITY, 1]]);

/**
 * Values the walk has already followed, kept per body.
 *
 * A value identity is unique only within the body that defines it, so two bodies
 * may name different values the same. One shared set would treat the second as
 * already walked and answer that it reaches nothing — and answering that way
 * wrongly is what leaves a sprite where the chip cannot see it.
 */
type WalkedValues = Map<ScannedBody, Set<string>>;

/**
 * How a value handed back by this body continues, when the walk entered the
 * body through one of its parameters.
 *
 * A value passed in as this invocation's argument is handed back to this
 * invocation and to no other. Resuming at every call site instead lets one
 * invocation's argument arrive as another's result, and for nested calls of one
 * helper that invents a chain of displacements no program ever delivers:
 * `publish(forward(forward(block) + 1))` would accumulate every displacement
 * from 0 to 255 and demand the whole object.
 */
interface ReturnPath {
  /**
   * Identity of this path, which the memo needs so that two call sites of one
   * helper are explored separately rather than collapsing into the first.
   */
  readonly key: string;
  /**
   * Call sites already on this path.
   *
   * The identity grows with the chain, so a path that revisited a site would
   * never match the memo and the walk would recurse until the stack gave out.
   * A source call graph cannot contain a cycle, but the walk's own termination
   * should not depend on that holding — a missing hand-off of this path once
   * reintroduced exactly such a cycle, and the compiler crashed rather than
   * answering conservatively.
   */
  readonly sites: ReadonlySet<string>;
  /** Continue at the call site that supplied the argument. */
  readonly resume: (state: SelectorState) => void;
}

/** Where one write sits, which is what a replacement proof is measured against. */
interface StorePosition {
  /** Basic block holding the write. */
  readonly block: SemanticBlock;
  /** Index of the write among that block's operations. */
  readonly index: number;
}

/**
 * What the walk carries about how it reached the value it is following.
 *
 * Both parts exist because the answer at the end of the walk depends on where
 * the number came from, not only on what is being done to it.
 */
interface Crossing {
  /**
   * Where a value handed back by this body continues, or null when the body
   * owns the value and every caller receives it.
   */
  readonly returnPath: ReturnPath | null;
  /**
   * Whether the number has crossed into a function through one of its
   * parameters.
   *
   * Before this walk followed arguments, every number passed as one demanded
   * the whole object. Some of the places the walk stops are only *assumed* to
   * leave a value that no longer designates this object, and following the
   * argument route made those assumptions reachable where the old fallback had
   * covered them. So once a number has crossed, an assumed end escapes rather
   * than ending the search — which keeps every crossed program at least as
   * safe as it was before the route was followed, and leaves the direct forms
   * exactly as they were.
   */
  readonly crossed: boolean;
  /** Direct selector argument and untouched byte parameter that received it. */
  readonly terminalRamArgument?: {
    /** Direct call that supplies the value. */
    readonly call: CallOperation;
    /** Body holding the actual argument expressions. */
    readonly caller: ScannedBody;
    /** Binding key of the copied byte parameter. */
    readonly parameter: string;
  };
}

/** The walk starting where the arithmetic was recognized, having crossed nothing. */
const OWN_BODY: Crossing = Object.freeze({ returnPath: null, crossed: false });

/** Values already followed in one body, created on first use. */
function walkedIn(walked: WalkedValues, body: ScannedBody): Set<string> {
  const seen = walked.get(body);
  if (seen !== undefined) return seen;
  const created = new Set<string>();
  walked.set(body, created);
  return created;
}

/**
 * Identity of one step of the walk: a value together with the arithmetic
 * applied to the selector on the way here.
 *
 * The arithmetic belongs in the identity because the same value can be reached
 * with different arithmetic, and those steps answer the question differently —
 * one may designate this object's second block and another nothing at all.
 */
function walkStep(value: ValueId, state: SelectorState, crossing: Crossing): string {
  const call = crossing.terminalRamArgument?.call;
  const direct =
    call === undefined ? "" : `${call.span.sourceId}:${call.span.start}:${call.span.end}`;
  return `${value}:${state.sign}:${state.offset}:${crossing.returnPath?.key ?? ""}:${direct}`;
}

/**
 * Collect every place the video chip reads one recognized block selector.
 *
 * The walk follows the number forward through the forms ordinary code puts
 * between the arithmetic and the hardware: conversions, operators that leave
 * the value alone, a constant displacement that names a later block, a join
 * that chooses it on one path, a variable it is stored in and read back out of,
 * and a return into every call site that receives it. `lo(address / 64)`
 * narrows the number to the byte the register takes, and that narrowing is
 * followed even though it discards information, because the value the chip
 * receives is still derived from this address and no other.
 *
 * What it does not follow is arithmetic that destroys the selector: taking the
 * high byte leaves a value in `0..3` naming a block in the first 256 bytes of
 * the bank, and multiplying or masking names something unrelated. Claiming
 * provenance there would narrow storage the chip never reads.
 *
 * @param value Selector value to follow.
 * @param body Body that defines the value.
 * @param walk Indexed bodies and call sites.
 * @param reach Accumulator the caller reads the answer from.
 * @param state Arithmetic applied to the selector so far.
 * @param walked Steps already taken, which is what terminates a cycle.
 * @param returnPath Where a returned value continues, when this body was
 *   entered through one of its parameters.
 */
export function collectSelectorReach(
  value: ValueId,
  body: ScannedBody,
  walk: ProgramWalk,
  reach: SelectorReach,
  state: SelectorState = UNSHIFTED,
  walked: WalkedValues = new Map(),
  crossing: Crossing = OWN_BODY,
): void {
  // Holding a block number in a variable before publishing it is ordinary, and
  // a place can be written and read repeatedly, so the walk remembers where it
  // has been rather than assuming the derivation chain is acyclic.
  const seen = walkedIn(walked, body);
  const step = walkStep(value, state, crossing);
  if (seen.has(step)) return;
  seen.add(step);
  const follow = (next: ValueId, nextState: SelectorState): void =>
    collectSelectorReach(next, body, walk, reach, nextState, walked, crossing);
  for (const block of body.blocks) {
    for (const [index, operation] of block.operations.entries()) {
      if (
        state.sign === 1 &&
        ((operation.kind === "binary" && operation.operator === "^") ||
          (operation.kind === "call" && operation.arguments.includes(value)))
      ) {
        const restored = restoredXorSpriteUse(operation, value, body, walk);
        if (restored !== undefined) {
          reach.displacements.add(state.offset);
          if (restored === "possible-ram-publication") reach.escaped = true;
          if (restored !== "sprite") continue;
        }
      }
      if (operation.kind === "platform") {
        // The position matters as much as the capability: the same call takes a
        // sprite's index beside its block number, and only one of the two says
        // anything about where the chip reads. A negated selector rises as the
        // block number falls, so it names no fixed part of this object.
        const fetched = VIC_FETCH_ARGUMENTS.get(operation.capability);
        const argument = fetched === undefined ? undefined : operation.arguments[fetched];
        // The restored byte proves a fetch only at this known consumer. It
        // must not extend placement demands to arithmetic or ordinary RAM.
        if (
          argument !== undefined &&
          state.sign === 1 &&
          (argument === value ||
            restoredSpriteSelectorOperand(
              body.definitions.get(argument),
              body.definitions,
              walk.cpuId,
            ) === value)
        ) {
          reach.displacements.add(state.offset);
        }
      }
      if (operation.kind === "convert" && operation.operand === value)
        follow(operation.result, state);
      if (operation.kind === "unary" && operation.operand === value) {
        if (SELECTOR_PRESERVING_UNARY.has(operation.operator)) follow(operation.result, state);
        if (operation.operator === "~") follow(operation.result, complemented(state));
        if (operation.operator === "-") follow(operation.result, negated(state));
      }
      // `block + 1` names the next block of the same object, which is how an
      // author selects frame one of a sheet without writing the offset out. A
      // displacement decided at run time names an element nothing here can
      // identify, so it widens the demand rather than adding to it.
      if (
        operation.kind === "binary" &&
        (operation.operator === "+" || operation.operator === "-")
      ) {
        const left = operation.left === value;
        const right = operation.right === value;
        if (left || right) {
          const other = constantValue(
            body.definitions.get(left ? operation.right : operation.left),
            body.definitions,
          );
          if (other === null) reach.runtimeSelected = true;
          else if (operation.operator === "+") follow(operation.result, displaced(state, other));
          else if (left) follow(operation.result, displaced(state, -other));
          else follow(operation.result, displaced(negated(state), other));
        }
      }
      // Handing the number to a function continues the proof inside it: an
      // argument is the mirror of a return, and a parameter read is a read of a
      // place like any other. A call through an address names no callee here,
      // so there is no body to continue into — which is not evidence that the
      // chip never receives the number. The same is true of storing it in
      // module storage, which any other body can read.
      if (operation.kind === "indirect-call" && operation.arguments.includes(value))
        reach.escaped = true;
      if (operation.kind === "call")
        for (const [position, argument] of operation.arguments.entries())
          if (argument === value)
            enterParameter(
              bindingIdentityKey(operation.callee),
              position,
              { body, call: operation },
              walk,
              reach,
              state,
              walked,
              crossing,
            );
      // `cond ? lo(&sprites / 64) : 0` publishes the block number on one path.
      // A value that arrives at a join is the join's value on the path it came
      // from, so one incoming edge is enough: the chip receives this address
      // whenever that path runs, and a sprite the chip cannot see on some frames
      // is still a sprite the chip cannot see.
      if (operation.kind === "merge" && operation.incoming.some((edge) => edge.value === value))
        follow(operation.result, state);
      // `let block = lo(&sprites / 64);` publishes through a variable. The read
      // is matched on the written object rather than the exact field, because a
      // demand against an object that did not need one is the cheaper way to be
      // wrong than a sprite the chip cannot see. It is not free, though: an
      // object too large for a visible home pays for an unnecessary demand with
      // a failed build, which is why a value this store provably replaces stops
      // the search here.
      if (operation.kind === "store" && operation.value === value)
        collectLoadedSelectorReach(
          operation.place,
          semanticTypeSize(operation.type),
          { block, index },
          body,
          walk,
          reach,
          state,
          walked,
          crossing,
        );
      // Every remaining operation that receives this number is classified
      // rather than ignored. A route this pass does not model is not evidence
      // that the chip never receives the value, and silently dropping one is
      // exactly how a sprite ends up reading character ROM.
      if (operationValueUses(operation).includes(value))
        classifyRemainingUse(operation, value, body, walk, reach, state, walked, crossing);
    }
  }
  // Computing the block number in a helper and publishing the result is ordinary
  // style, so the walk follows the value out through the return and resumes at
  // every call site. Resuming with the same walk also covers a helper that only
  // hands another helper's answer on, and an initializer has no caller to resume
  // in, which is what distinguishes a body with an owner from one without.
  if (crossing.returnPath !== null && leavesByReturn(value, body.blocks)) {
    // This invocation's own caller, and no other.
    crossing.returnPath.resume(state);
  } else if (
    crossing.returnPath === null &&
    body.owner !== null &&
    leavesByReturn(value, body.blocks)
  ) {
    // Where this function's address exists, it can be called through that
    // address — from a pointer variable or a dispatch table — and such a call
    // names no callee here. Every call of that kind is an indirect call, so the
    // places the result can arrive are the indirect calls accepting this
    // function's shape. Following them, rather than giving up on the value,
    // keeps the demand to what the chip reads where something publishes the
    // number and states no demand at all where nothing does.
    if (walk.functionAddressTaken.has(body.owner) && body.shape !== null)
      for (const site of walk.indirectResults.get(body.shape) ?? [])
        collectSelectorReach(site.result, site.body, walk, reach, state, walked);
    for (const site of walk.callSites.get(body.owner) ?? [])
      collectSelectorReach(site.result, site.body, walk, reach, state, walked);
  }
}

/**
 * Account for every other operation that receives a block selector.
 *
 * The routes above are the ones this pass models. This decides the rest by
 * kind, and the exhaustive switch is the point: a kind added later stops
 * compiling instead of quietly dropping the number on the floor.
 *
 * Three answers are possible. An operation already inspected above needs
 * nothing. An operation that turns the number into an address, an index, or the
 * operand of arithmetic naming no block of this object ends the search
 * honestly — whatever the chip fetches afterwards, this value no longer
 * identifies it. Anything else is a route this pass does not follow, which
 * falls back to demanding the whole object.
 */
function classifyRemainingUse(
  operation: SemanticOperation,
  value: ValueId,
  body: ScannedBody,
  walk: ProgramWalk,
  reach: SelectorReach,
  state: SelectorState,
  walked: WalkedValues,
  crossing: Crossing,
): void {
  switch (operation.kind) {
    // Inspected above, each with its own reasoning about what it preserves.
    case "convert":
    case "unary":
    case "merge":
    case "store":
    case "call":
    case "indirect-call":
    case "platform":
      return;
    // Adding and subtracting are followed above, displacement and all. Other
    // operators are assumed ends except where a known consumer receives a
    // proved restored value. Boolean results cannot be sprite selectors.
    case "binary":
      if (operation.operator === "+" || operation.operator === "-") return;
      if (operation.type.kind === "scalar" && operation.type.name === "boolean") return;
      assumedEnd(crossing, reach);
      return;
    case "bcd": {
      if (!crossing.crossed) return;
      // The decimal identity still executes. The typed store must match
      // the fixed-run check above; an unobserved RAM store needs no fetch.
      // Only the latter needs a separate check of the final memory map.
      if (
        state.sign !== 1 ||
        restoredSpriteSelectorOperand(operation, body.definitions, walk.cpuId) !== value
      ) {
        reach.escaped = true;
        return;
      }
      const terminal = terminalSelectorUse(operation.result, body, walk);
      if (terminal === "sprite") return;
      const argument = crossing.terminalRamArgument;
      const load = body.definitions.get(value);
      if (
        terminal === undefined ||
        argument === undefined ||
        load?.kind !== "load" ||
        load.place.path.length !== 0 ||
        bindingIdentityKey(load.place.root) !== argument.parameter
      ) {
        reach.escaped = true;
        return;
      }
      const { call, caller } = argument;
      const { complete } = terminalRamBranches(
        body.blocks,
        body.definitions,
        body.parameters.map(({ key }) => key),
        terminalBooleanArguments(call, caller.definitions),
      );
      if (!complete) reach.escaped = true;
      else
        reach.terminalRamWrites.push(
          Object.freeze({ ...terminal, selector: reach.selector, call }),
        );
      return;
    }
    // The number is used as an address, as an element index, or in arithmetic
    // whose result designates no block of this object.
    case "constant":
    case "place-address":
    case "load":
    case "memory-read":
    case "cpu-control":
    case "function-address":
    case "embedded-address":
    case "array-count":
    case "load-unit":
      return;
    case "memory-write":
      writeThroughAddress(operation, value, body, walk, reach);
      return;
    case "aggregate":
      composedIntoAnObject(operation, body, walk, reach, state, walked, crossing);
      return;
    default: {
      // A kind added later must be classified deliberately. Until it is, this
      // walk does not know where the number went.
      const unclassified: never = operation;
      void unclassified;
      reach.escaped = true;
      return;
    }
  }
}

/**
 * Account for a block selector that became one element of a composite.
 *
 * The number is no longer a value this walk can follow on its own; it is a byte
 * inside an object. Where that object is one the program names — a local or
 * module aggregate the composite is constructed into or stored into — the reads
 * of that object answer the question, exactly as they do for an ordinary
 * assignment, which is what keeps an animation table of block numbers from
 * being demanded in its entirety. Where the composite is delivered somewhere
 * this pass does not model, a caller's own return destination most of all, the
 * honest answer is the whole object.
 */
function composedIntoAnObject(
  operation: Extract<SemanticOperation, { readonly kind: "aggregate" }>,
  body: ScannedBody,
  walk: ProgramWalk,
  reach: SelectorReach,
  state: SelectorState,
  walked: WalkedValues,
  crossing: Crossing,
): void {
  const destination = operation.destination;
  if (destination?.kind === "place") {
    collectLoadedSelectorReach(
      destination.place,
      semanticTypeSize(operation.type),
      null,
      body,
      walk,
      reach,
      state,
      walked,
      crossing,
    );
    return;
  }
  let delivered = false;
  for (const block of body.blocks)
    for (const [index, candidate] of block.operations.entries())
      if (candidate.kind === "store" && candidate.value === operation.result) {
        delivered = true;
        collectLoadedSelectorReach(
          candidate.place,
          semanticTypeSize(candidate.type),
          { block, index },
          body,
          walk,
          reach,
          state,
          walked,
          crossing,
        );
      }
  if (!delivered) reach.escaped = true;
}

/**
 * Account for a block selector written to a computed address.
 *
 * Writing to a constant address is ordinary processor work: the program puts a
 * byte somewhere of its own choosing, and nothing about that makes the video
 * chip fetch this object.
 *
 * A computed address keeps the visibility fallback unless the full access
 * stays in CPU RAM and the program has no other route to sprite publication.
 */
function writeThroughAddress(
  operation: Extract<SemanticOperation, { readonly kind: "memory-write" }>,
  value: ValueId,
  body: ScannedBody,
  walk: ProgramWalk,
  reach: SelectorReach,
): void {
  // Using the number as the destination address writes somewhere unrelated;
  // only a written value travels into storage.
  if (operation.value !== value) return;
  const address = constantValue(body.definitions.get(operation.address), body.definitions);
  if (address === null) {
    if (!isBoundedCpuSelectorStore(operation, body, walk)) reach.escaped = true;
    return;
  }
  // Two constant addresses are not ordinary processor work. One is a byte the
  // chip reads as a sprite pointer, which publishes the number to the hardware
  // without any capability being called at all. The other names bytes an object
  // was pinned to, so the write is a write to that object and another body can
  // read it by name with no address appearing anywhere.
  if (
    couldBeSpritePointer(address) ||
    walk.placedObjects.some(
      (object) => address >= object.start && address < object.start + object.size,
    )
  )
    reach.escaped = true;
}

/**
 * Answer an end the walk only assumes is harmless.
 *
 * Where the number never left the body that computed it, this is the answer
 * that body always gave and nothing changes. Where it crossed into a function
 * through a parameter, the assumption is not good enough: before the walk
 * followed arguments every crossed number demanded the whole object, so an
 * assumption reached only by crossing must not quietly weaken that.
 */
function assumedEnd(crossing: Crossing, reach: SelectorReach): void {
  if (crossing.crossed) reach.escaped = true;
}

/**
 * Require direct value provenance for a RAM exemption. The ordinary visibility
 * walk may conservatively follow a local write to unrelated branch loads; that
 * is not evidence that the actual call receives the selector.
 */
function isDirectSelectorArgument(
  value: ValueId,
  selector: SemanticOperation,
  definitions: ScannedBody["definitions"],
): boolean {
  const seen = new Set<ValueId>();
  while (!seen.has(value)) {
    const operation = definitions.get(value);
    if (operation === selector) return true;
    if (
      operation?.kind !== "convert" &&
      !(operation?.kind === "unary" && SELECTOR_PRESERVING_UNARY.has(operation.operator))
    ) {
      return false;
    }
    seen.add(value);
    value = operation.operand;
  }
  return false;
}

/**
 * Continue the walk inside a called function, at the parameter the argument was
 * passed to.
 *
 * An argument is the mirror of a return: a returned value resumes at the
 * caller's call site, and an argument resumes at the callee's parameter, with
 * the arithmetic applied to the selector crossing the boundary either way. The
 * position matters as much as the callee, because the same call takes a
 * sprite's index beside its block number.
 *
 * A parameter whose address is taken can be read through that address rather
 * than by name, and a callee or position this pass cannot resolve has no body
 * to continue into. Neither is evidence that the chip never receives the
 * number.
 */
function enterParameter(
  callee: string,
  position: number,
  site: { readonly body: ScannedBody; readonly call: CallOperation },
  walk: ProgramWalk,
  reach: SelectorReach,
  state: SelectorState,
  walked: WalkedValues,
  crossing: Crossing,
): void {
  const body = walk.bodiesByOwner.get(callee);
  const parameter = body?.parameters[position];
  if (body === undefined || parameter === undefined) {
    reach.escaped = true;
    return;
  }
  if (walk.addressTaken.has(parameter.key)) reach.escaped = true;
  const result = site.call.result;
  const siteKey = `${callee}:${position}:${result ?? "void"}`;
  // Revisiting a site means the chain would grow without ever matching the
  // memo. A source call graph cannot contain one, so reaching this is a defect
  // in the walk rather than in the program — and answering conservatively is
  // the only acceptable way to find that out.
  if (crossing.returnPath?.sites.has(siteKey) === true) {
    reach.escaped = true;
    return;
  }
  // The chain is part of the identity because this invocation's caller has a
  // caller of its own. A call graph cannot contain a cycle, so the chain is
  // finite.
  // Returning hands the value back to this invocation's caller, where the walk
  // continues with that caller's own crossing - and still marked as crossed,
  // because the number did cross and an assumed end beyond here must not be
  // trusted on the way back out.
  const path: ReturnPath = {
    key: `${siteKey}:${crossing.returnPath?.key ?? ""}`,
    sites: new Set([...(crossing.returnPath?.sites ?? []), siteKey]),
    resume:
      result === null
        ? (): void => {}
        : (returned): void =>
            collectSelectorReach(result, site.body, walk, reach, returned, walked, {
              returnPath: crossing.returnPath,
              crossed: true,
            }),
  };
  const operations = body.blocks.flatMap((block) => block.operations);
  const argument = site.call.arguments[position]!;
  const direct =
    !crossing.crossed &&
    isDirectSelectorArgument(argument, reach.selector, site.body.definitions) &&
    !operations.some(
      (operation) =>
        operation.kind === "store" && bindingIdentityKey(operation.place.root) === parameter.key,
    );
  followReads(operations, parameter.key, body, walk, reach, state, walked, {
    returnPath: path,
    crossed: true,
    ...(direct
      ? { terminalRamArgument: { call: site.call, caller: site.body, parameter: parameter.key } }
      : {}),
  });
}

/** Continue the walk at every load of one object among the given operations. */
function followReads(
  operations: readonly SemanticOperation[],
  read: string,
  body: ScannedBody,
  walk: ProgramWalk,
  reach: SelectorReach,
  state: SelectorState,
  walked: WalkedValues,
  crossing: Crossing,
): void {
  for (const operation of operations)
    if (operation.kind === "load" && bindingIdentityKey(operation.place.root) === read)
      collectSelectorReach(operation.result, body, walk, reach, state, walked, crossing);
}

/**
 * Position of the operation that provably replaces one stored value, or null
 * when nothing in this body proves the value is gone.
 *
 * Proof needs three things, and all of them are deliberately narrow. The
 * replacing store has to be in the same basic block and later, so no control
 * flow can reach the chip between the two. Both places have to resolve to the
 * same statically known bytes of the same object, since `frames[i] = 0` says
 * nothing about which element `frames[j]` named. And the written object has to
 * be private to this body: a module object can be read by another function or
 * by an interrupt that runs between the two stores, and the demand this would
 * remove is the only thing keeping such a sprite visible.
 */
function definiteReplacement(
  place: SemanticPlace,
  width: number,
  at: StorePosition,
  body: ScannedBody,
  walk: ProgramWalk,
): number | null {
  const written = bindingIdentityKey(place.root);
  if (walk.moduleObjects.has(written)) return null;
  const offset = staticPlaceOffset(place, body.definitions);
  if (offset === null) return null;
  for (const [index, operation] of at.block.operations.entries()) {
    if (index <= at.index || operation.kind !== "store") continue;
    if (bindingIdentityKey(operation.place.root) !== written) continue;
    if (staticPlaceOffset(operation.place, body.definitions) !== offset) continue;
    // A narrower store leaves part of the original value in place, so only one
    // covering the same bytes replaces what the chip would otherwise receive.
    if (semanticTypeSize(operation.type) < width) continue;
    return index;
  }
  return null;
}

/**
 * Continue the walk through every read of one written object.
 *
 * Reads are matched on the object rather than the exact field, so an unrelated
 * field of the same struct still raises the demand. When this body provably
 * replaces the stored value further down the same block, only the reads between
 * the two can see it: a read anywhere else gets either an older value or the
 * replacement, and neither is this block number.
 */
function collectLoadedSelectorReach(
  place: SemanticPlace,
  width: number,
  at: StorePosition | null,
  body: ScannedBody,
  walk: ProgramWalk,
  reach: SelectorReach,
  state: SelectorState,
  walked: WalkedValues,
  crossing: Crossing,
): void {
  const written = bindingIdentityKey(place.root);
  // A bare module byte with only known terminal readers needs the same
  // placement as the corresponding direct publication, even across bodies.
  // Other module storage can still be observed beyond this walk.
  if (walk.moduleObjects.has(written)) {
    const terminal =
      place.path.length === 0 &&
      place.rootType?.kind === "scalar" &&
      place.rootType.name === "byte" &&
      state.sign === 1
        ? moduleByteTerminalUse(written, walk)
        : undefined;
    if (terminal !== undefined) {
      if (terminal === "sprite") reach.displacements.add(state.offset);
      return;
    }
    reach.escaped = true;
  }
  // Two further writes land somewhere this walk cannot account for. Once the written
  // object's address exists, a read can be made through it by an operation this
  // walk does not match, in any body. And a write through a borrowed parameter
  // lands in the caller's object, whose reads are not in this body at all.
  // Either way the number may reach the chip unseen, so the whole object is the
  // honest demand — while the reads that are visible here still contribute
  // everything they prove.
  if (walk.addressTaken.has(written)) {
    const terminal =
      !walk.moduleObjects.has(written) && state.sign === 1
        ? terminalBorrowedByteUse(place, body, walk)
        : undefined;
    if (terminal !== undefined) {
      if (terminal === "sprite") reach.displacements.add(state.offset);
      return;
    }
    reach.escaped = true;
  }
  if (body.parameters.some((parameter) => parameter.key === written && parameter.borrowed)) {
    const store = at?.block.operations[at.index];
    const terminal =
      store?.kind === "store" && state.sign === 1
        ? terminalBorrowedByteWrite(store, body, walk)
        : undefined;
    if (terminal !== undefined) {
      if (terminal === "sprite") reach.displacements.add(state.offset);
      return;
    }
    reach.escaped = true;
  }
  // Without the position of the write, nothing can be proved about what
  // replaces it, so every read of the object stays in scope.
  const replaced = at === null ? null : definiteReplacement(place, width, at, body, walk);
  const reads =
    replaced === null || at === null
      ? body.blocks.flatMap((block) => block.operations)
      : at.block.operations.slice(at.index + 1, replaced);
  followReads(reads, written, body, walk, reach, state, walked, crossing);
}

/** Whether one value is handed to this body's callers as its result. */
function leavesByReturn(value: ValueId, blocks: readonly SemanticBlock[]): boolean {
  return blocks.some(
    (block) => block.terminator.kind === "return" && block.terminator.value === value,
  );
}
