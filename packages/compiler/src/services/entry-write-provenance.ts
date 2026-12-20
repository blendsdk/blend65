import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { BindingId } from "../frontend/semantic-types.js";
import type {
  MemoryReadOperation,
  SemanticBlock,
  SemanticOperation,
  StoreOperation,
} from "../semantic/operations.js";

/** Positive value evidence; a missing or unsupported producer is never a runtime proof. */
interface ValueProvenance {
  /** Bounded operands can accompany a runtime word but cannot make an address unbounded alone. */
  readonly kind: "runtime" | "bounded" | "unknown";
  /** Scalar caller dependencies, including those reached through local copies. */
  readonly parameters: readonly BindingId[];
  /** Private source bindings read while forming this value, for final placed-write interference. */
  readonly bindings: readonly BindingId[];
  /** Runtime input identities prevent cancellation from being mistaken for independent data. */
  readonly roots: ReadonlySet<string>;
  /** Physical input bytes whose contents must not be supplied by a recovered writer. */
  readonly readBytes: readonly number[];
}

/** Information needed to follow scalar source values without inventing an alias proof. */
export interface WriteProvenanceInput {
  /** Actual source entry; absence cannot authenticate a reaching definition. */
  readonly entry: string | null;
  /** Original body containing the definitions and local stores. */
  readonly blocks: readonly SemanticBlock[];
  /** Indexed value definitions from that same body. */
  readonly definitions: ReadonlyMap<string, SemanticOperation>;
  /** Scalar parameters whose incoming values must be checked at actual callers. */
  readonly parameters: ReadonlyMap<string, BindingId>;
  /** Places whose mutable alias/reaching-value facts are not supplied, including module storage. */
  readonly constrainedPlaces: ReadonlySet<string>;
  /** Values with existing induction constraints. */
  readonly counters: ReadonlySet<string>;
  /** Constant query, retaining the language's integer widths. */
  readonly literal: (value: string) => bigint | undefined;
  /** Positive proof that every input byte is visible ordinary RAM, not device or resident data. */
  readonly runtimeRead: (operation: MemoryReadOperation) => boolean;
  /** Shared finite source-proof budget. */
  readonly charge: (amount: number) => boolean;
  /** Typed-index classification may preserve a positive RAM word through multiplication by a bounded operand. */
  readonly typedIndex?: boolean;
}

const UNKNOWN: ValueProvenance = {
  kind: "unknown",
  parameters: [],
  bindings: [],
  roots: new Set(),
  readBytes: [],
};
const CONSTANT: ValueProvenance = {
  kind: "bounded",
  parameters: [],
  bindings: [],
  roots: new Set(),
  readBytes: [],
};

/**
 * Follow only modelled scalar producers. A whole-word read supplies runtime bits
 * only after its complete ordinary-RAM source is proved; copies retain that identity.
 * Addition, subtraction and XOR with an independent bounded operand preserve a
 * full runtime word in raw-address mode. Typed-index mode also follows bounded
 * counter arithmetic and multiplication by a bounded operand; its caller must
 * separately reject every known guard or recurrence bound. That mode proves
 * positive RAM dataflow, not that every word value is possible or in bounds.
 * Other operations, aliases, joins and cyclic definitions remain unsupported.
 * Physical read dependencies follow the value so final write bounds can revoke
 * a provisional runtime-input proof without changing any emitted access.
 *
 * @param input Exact source body and existing constant/constraint facts.
 * @returns A memoized positive-input query; missing producer evidence stays unsupported.
 * @example const proof = writeProvenanceResolver(input)(write.address);
 */
export function writeProvenanceResolver(input: WriteProvenanceInput): (value: string) => {
  readonly runtime: boolean;
  readonly parameters: readonly BindingId[];
  readonly bindings: readonly BindingId[];
  readonly readBytes: readonly number[];
} {
  const stores = new Map<string, StoreOperation[]>();
  const addressed = new Set<string>();
  const sites = new Map<SemanticOperation, { block: SemanticBlock; index: number }>();
  const byId = new Map(input.blocks.map((block) => [block.id, block]));
  for (const block of input.blocks)
    for (const [index, op] of block.operations.entries()) {
      sites.set(op, { block, index });
      if (op.kind === "place-address") addressed.add(bindingIdentityKey(op.place.root));
      if (op.kind !== "store") continue;
      const key = bindingIdentityKey(op.place.root);
      if (op.place.path.length !== 0) addressed.add(key);
      const values = stores.get(key) ?? [];
      values.push(op);
      stores.set(key, values);
    }
  /** Removing a store's block exposes any route which reaches a load without executing that store. */
  const reachableWithout = (omitted?: string): ReadonlySet<string> | null => {
    if (input.entry === null) return null;
    const pending = [input.entry];
    const seen = new Set<string>();
    while (pending.length > 0) {
      if (!input.charge(1)) return null;
      const id = pending.pop()!;
      if (id === omitted || seen.has(id)) continue;
      const block = byId.get(id);
      if (!block) return null;
      seen.add(id);
      const end = block.terminator;
      if (end.kind === "jump") pending.push(end.target);
      else if (end.kind === "branch") pending.push(end.whenTrue, end.whenFalse);
    }
    return seen;
  };
  const reachable = reachableWithout();
  const avoiding = new Map<string, ReadonlySet<string> | null>();
  /**
   * A unique definition must precede the load in the same block, or its block
   * must dominate the load: every entry-to-load route goes through that block.
   * Existence elsewhere in the body, even later in the same block, proves nothing.
   */
  const reaches = (store: StoreOperation, load: SemanticOperation): boolean => {
    const source = sites.get(store);
    const target = sites.get(load);
    if (!source || !target || !reachable?.has(source.block.id) || !reachable.has(target.block.id))
      return false;
    if (source.block === target.block) return source.index < target.index;
    if (!avoiding.has(source.block.id))
      avoiding.set(source.block.id, reachableWithout(source.block.id));
    const excluded = avoiding.get(source.block.id);
    return excluded !== null && excluded !== undefined && !excluded.has(target.block.id);
  };
  const memo = new Map<string, ValueProvenance>();
  const active = new Set<string>();
  /** A finite recursion boundary also rejects local self-updates and unresolved copy cycles. */
  const visit = (value: string): ValueProvenance => {
    if (!input.charge(1) || active.has(value) || active.size >= 128) return UNKNOWN;
    const cached = memo.get(value);
    if (cached) return cached;
    active.add(value);
    const prove = (): ValueProvenance => {
      if (input.literal(value) !== undefined) return CONSTANT;
      const op = input.definitions.get(value);
      if (!op || !reachable?.has(sites.get(op)?.block.id ?? "")) return UNKNOWN;
      if (input.typedIndex === true && input.counters.has(value)) return CONSTANT;
      if (op.kind === "memory-read") {
        if (!input.runtimeRead(op)) return UNKNOWN;
        const address = input.literal(op.address);
        if (address === undefined) return UNKNOWN;
        return {
          kind: op.width === 2 ? "runtime" : "bounded",
          parameters: [],
          bindings: [],
          // Volatile reads remain distinct effects, but their values are not
          // assumed independent when their physical source bytes overlap.
          roots: new Set(
            Array.from(
              { length: op.width },
              (_, offset) => `memory:${(Number(address) + offset) & 65535}`,
            ),
          ),
          readBytes: Array.from(
            { length: op.width },
            (_, offset) => (Number(address) + offset) & 65535,
          ),
        };
      }
      if (op.kind === "load") {
        const key = bindingIdentityKey(op.place.root);
        if (op.place.path.length !== 0 || addressed.has(key) || input.constrainedPlaces.has(key))
          return UNKNOWN;
        const values = stores.get(key);
        const parameter = input.parameters.get(key);
        if (parameter && values === undefined)
          return {
            kind: op.integer?.width === 16 ? "runtime" : "bounded",
            parameters: [parameter],
            bindings: [parameter],
            roots: new Set([`parameter:${key}`]),
            readBytes: [],
          };
        // A single whole-place definition is useful only at the loads it reaches.
        // Multiple writes need a more general value/alias proof not supplied here.
        if (values?.length !== 1 || !reaches(values[0]!, op)) return UNKNOWN;
        const definition = visit(values[0]!.value);
        return { ...definition, bindings: [...definition.bindings, op.place.root] };
      }
      if (op.kind === "convert") {
        const operand = visit(op.operand);
        if (operand.kind === "unknown") return UNKNOWN;
        if (operand.kind === "runtime")
          return op.integer?.width === 16 &&
            (op.conversion === "identity" || op.conversion === "reinterpret")
            ? operand
            : UNKNOWN;
        return op.conversion === "identity" || op.conversion === "zero-extend" ? operand : UNKNOWN;
      }
      if (
        op.kind !== "binary" ||
        op.integer?.width !== 16 ||
        !(
          ["+", "-", "^"].includes(op.operator) ||
          (input.typedIndex === true && op.operator === "*")
        )
      )
        return UNKNOWN;
      const left = visit(op.left);
      const right = visit(op.right);
      if (left.kind === "unknown" || right.kind === "unknown") return UNKNOWN;
      if ([...left.roots].some((root) => right.roots.has(root))) return UNKNOWN;
      const bounded =
        input.typedIndex === true && left.kind === "bounded" && right.kind === "bounded";
      if (left.kind === right.kind && !bounded) return UNKNOWN;
      return {
        kind: bounded ? "bounded" : "runtime",
        parameters: [...left.parameters, ...right.parameters],
        bindings: [...left.bindings, ...right.bindings],
        roots: new Set([...left.roots, ...right.roots]),
        readBytes: [...left.readBytes, ...right.readBytes],
      };
    };
    const candidate = prove();
    const proof = candidate.kind === "runtime" && input.counters.has(value) ? UNKNOWN : candidate;
    active.delete(value);
    memo.set(value, proof);
    return proof;
  };
  return (value) => {
    const proof = visit(value);
    return {
      runtime: proof.kind === "runtime",
      parameters: proof.parameters,
      bindings: proof.bindings,
      readBytes: proof.readBytes,
    };
  };
}
