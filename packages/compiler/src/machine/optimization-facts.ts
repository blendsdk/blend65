import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { EffectSummary } from "../frontend/semantic-types.js";
import type { CheckedSourceInput } from "../services/size-selection.js";
import type { ExecutionDomain } from "../semantic/interrupt-domains.js";
import type { ClosedObjectFacts } from "../semantic/closed-object-facts.js";
import { deriveClosedObjectFacts } from "../semantic/closed-object-facts.js";
import { deriveFixedLoopFacts, fixedLoopValueBounds } from "../semantic/fixed-loop-facts.js";
import type { FixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { deriveLocalStorageLifetimes } from "../semantic/local-storage-lifetimes.js";
import { placeUses } from "../semantic/aggregate-place-proof.js";
import type { SemanticPlace, SemanticFunction, SemanticBlock } from "../semantic/operations.js";
import type { ValueLifetime } from "../semantic/whole-program.js";
import { reachableBlocks } from "../semantic/value-lifetimes.js";
import type { TargetProfile } from "../target/profile.js";

/** Immutable facts shared by all rules for one checked candidate. */
export interface OptimizationFacts {
  readonly program: CheckedSourceInput["program"];
  readonly profile: TargetProfile;
  readonly functions: ReadonlyMap<SemanticFunction, OptimizationFunctionFacts>;
  readonly mode: "size" | "balanced" | "speed";
  /**
   * A reachable source `asm_php()` can expose incidental processor flags through
   * its stack byte, even when the flags are not part of a function's return ABI.
   */
  readonly hasSourceStatusSave: boolean;
  /** Try X retention only for the separately validated canonical fallback candidate. */
  readonly retainFixedHighAddress?: true;
  /**
   * Reuse a known Y index instead of reloading it, only in a separately
   * validated sibling of an already selected build. The proof reference and
   * ordinary candidates never see this rewrite: size checks compare them window
   * by window, and a Y value carried from one window into the next would make
   * proved windows look unsafe.
   */
  readonly knownYIndex?: true;
  /**
   * Private temporary homes that the canonical reference never reads after its
   * own forwarding rules run. Every admitted representation uses this same set,
   * so a removed store can never appear in one layout and survive in another.
   */
  readonly deadHomes?: ReadonlySet<string>;
  /**
   * Bytes of private temporaries that nothing reads in the canonical
   * reference's final lowering, keyed `requestId:offset`. A representation
   * removes a store to one byte only inside this set, so the reference and every
   * admitted layout agree about which stores exist. Absent for the reference
   * itself, and when no reference is feasible; each lowering then judges from
   * its own reads.
   */
  readonly unreadBytes?: ReadonlySet<string>;
  /**
   * Compute a parked value straight into its variable only where that keeps
   * the order of every store a read of a run-time address is compared against.
   * A reference built this way, and the candidates proved against it, keep
   * the source's order of those stores.
   */
  readonly keepDestinationOrder?: true;
  /**
   * Keep private values off every byte a read of a run-time address may find. A store to a
   * private value then never lands where such a read could see it, so the check that compares
   * two builds has nothing to refuse there.
   */
  readonly separateExposed?: true;
  /** Keep the wider life of a record or array that is built anew, see `shorterObjectLifetimes`. */
  readonly widerLives?: true;
}

/** Per-function facts assembled from existing pure queries only. */
export interface OptimizationFunctionFacts {
  readonly function: SemanticFunction;
  readonly reachableBlocks: readonly SemanticBlock[];
  readonly lifetimes: ReadonlyMap<string, ValueLifetime>;
  readonly places: ReadonlyMap<string, readonly SemanticPlace[]>;
  readonly loops: readonly FixedLoopFacts[];
  readonly objects: ClosedObjectFacts;
  readonly domains: readonly ExecutionDomain[];
  readonly effects: EffectSummary;
}

/** Input to the one shared fact derivation. */
export interface OptimizationFactInput {
  readonly checked: CheckedSourceInput;
  readonly mode: "size" | "balanced" | "speed";
}

/** Return one deterministic place index key for a source operation position. */
function placeKey(block: SemanticBlock, index: number): string {
  return `${block.id}\0${index}`;
}

/** Build the complete immutable fact bundle for one checked source. */
export function deriveOptimizationFacts(input: OptimizationFactInput): OptimizationFacts {
  const program = input.checked.program;
  const profile = input.checked.profile;
  const loops = deriveFixedLoopFacts(program, input.checked.loopNesting);
  const objects = deriveClosedObjectFacts(
    program,
    profile.storage,
    fixedLoopValueBounds(program, loops),
  );
  const lifetimes = deriveLocalStorageLifetimes(program);
  const domains = new Map(
    (program.executionDomains ?? []).map((entry) => [
      bindingIdentityKey(entry.function),
      entry.domains,
    ]),
  );
  const effects = new Map(
    program.effects.map((effect) => [bindingIdentityKey(effect.function), effect]),
  );
  const reachable = new Set(program.reachableFunctions.map(bindingIdentityKey));
  let hasSourceStatusSave = false;
  const functions = new Map(
    program.semantic.functions.map((fn) => {
      const blocks = reachableBlocks(fn.entry, fn.blocks);
      const canObserveStatus = reachable.has(bindingIdentityKey(fn.id));
      const places = new Map<string, readonly SemanticPlace[]>();
      for (const block of blocks)
        for (const [index, operation] of block.operations.entries()) {
          if (
            canObserveStatus &&
            operation.kind === "cpu-control" &&
            operation.control === "asm_php"
          )
            hasSourceStatusSave = true;
          const used = placeUses(operation).map(
            ({ place }: { readonly place: SemanticPlace }) => place,
          );
          if (used.length > 0) places.set(placeKey(block, index), Object.freeze(used));
        }
      const fallback: EffectSummary = Object.freeze({
        function: fn.id,
        reads: Object.freeze([]),
        writes: Object.freeze([]),
        operationEffects: Object.freeze([]),
        opaque: false,
      });
      return [
        fn,
        Object.freeze({
          function: fn,
          reachableBlocks: Object.freeze(blocks),
          lifetimes: new Map([...lifetimes].filter(([, lifetime]) => lifetime.function === fn.id)),
          places,
          loops: Object.freeze(loops.filter((loop) => loop.function === fn)),
          objects,
          domains: domains.get(bindingIdentityKey(fn.id)) ?? Object.freeze([]),
          effects: effects.get(bindingIdentityKey(fn.id)) ?? fallback,
        }),
      ] as const;
    }),
  );
  return Object.freeze({
    program,
    profile,
    functions,
    mode: input.mode,
    hasSourceStatusSave,
  });
}
