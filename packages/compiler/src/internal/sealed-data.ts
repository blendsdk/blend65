/**
 * An immutable value constructed here, with an explicit refusal when its visible
 * children are borrowed. A refused value stays on the observer's complete path.
 */
export interface ImmutableConstruction<T extends object> {
  /** Newly constructed identity; no existing object is adopted or replaced in place. */
  readonly value: T;
  /** Whether every observer-visible child was already construction-registered. */
  readonly sealed: boolean;
  /** Why this otherwise immutable container must remain fully observed. */
  readonly refusal: "unregistered-child" | null;
}

/** Full content and identity captured by the existing observer, never by a child digest splice. */
export interface SealedDataObservation {
  /** Complete, uncut content digest. */
  readonly fingerprint: string;
  /** Exact original identities in full traversal order. */
  readonly references: readonly object[];
}

/** Test-only state is absent in production; temporal tracking is separately opt-in. */
interface TestChecks {
  observed: WeakSet<object> | undefined;
  readonly baselines: WeakMap<object, SealedDataObservation>;
  observer?: (value: object) => SealedDataObservation;
  integrity: boolean;
  auditing: boolean;
}

/** Only factory-created identities can ever enter the sealed registry. */
const constructed = new WeakSet<object>();
/** An inductive proof over actual identities, not a content cache or producer authority. */
const sealed = new WeakSet<object>();
/** Registration auditing is deliberately not a production correctness mechanism. */
const tests: TestChecks | undefined =
  process.env.NODE_ENV === "test"
    ? { observed: undefined, baselines: new WeakMap(), integrity: false, auditing: false }
    : undefined;

/** A native-compatible immutable Map; native prototype writer bypass is outside its contract. */
class ImmutableMap<K, V> extends Map<K, V> {
  /** Fill before publication without dispatching through the forbidden public writer. */
  constructor(entries: Iterable<readonly [K, V]>) {
    super();
    for (const [key, value] of entries) Map.prototype.set.call(this, key, value);
  }

  /** Ordinary mutation is always an error, even if it would preserve the current value. */
  override set(_key: K, _value: V): this {
    throw new TypeError("Immutable observation Map");
  }

  /** Deletion cannot silently change a published proof graph. */
  override delete(_key: K): boolean {
    throw new TypeError("Immutable observation Map");
  }

  /** Clearing is forbidden for empty Maps too. */
  override clear(): void {
    throw new TypeError("Immutable observation Map");
  }
}

/** A native-compatible immutable Set with the same iteration and identity semantics. */
class ImmutableSet<T> extends Set<T> {
  /** Fill privately; Set's iterable constructor would call the throwing override. */
  constructor(values: Iterable<T>) {
    super();
    for (const value of values) Set.prototype.add.call(this, value);
  }

  /** Adding an existing member is still a forbidden write. */
  override add(_value: T): this {
    throw new TypeError("Immutable observation Set");
  }

  /** Published membership cannot be removed. */
  override delete(_value: T): boolean {
    throw new TypeError("Immutable observation Set");
  }

  /** Clearing is never a read-only operation. */
  override clear(): void {
    throw new TypeError("Immutable observation Set");
  }
}

Object.freeze(ImmutableMap.prototype);
Object.freeze(ImmutableSet.prototype);

/** Validate descriptors without ever invoking an accessor, including an undefined getter. */
function dataMember(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined || !("value" in descriptor))
    throw new TypeError("Immutable observation values require own data properties");
  return descriptor.value;
}

/** Admit only the exact record prototypes whose storage this module can close. */
function requireRecord(value: object): void {
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError("Unsupported immutable observation prototype");
  for (const key of Object.keys(value)) dataMember(value, key);
}

/** Follow exactly indices, entries or enumerable own string fields, never private carriers. */
function visibleChildren(value: object): readonly unknown[] {
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype === ImmutableMap.prototype && value instanceof Map)
    return [...value].flatMap(([key, member]) => [key, member]);
  if (prototype === ImmutableSet.prototype && value instanceof Set) return [...value];
  if (prototype === Array.prototype && Array.isArray(value)) {
    const children: unknown[] = [];
    for (let index = 0; index < value.length; index++) {
      if (!Object.hasOwn(value, index))
        throw new TypeError("Immutable observation arrays must be dense");
      children.push(dataMember(value, String(index)));
    }
    return children;
  }
  requireRecord(value);
  return Object.keys(value)
    .sort()
    .map((key) => dataMember(value, key));
}

/** Functions are opaque identities under the observer contract; symbols are not admitted values. */
function registeredChild(value: unknown): boolean {
  if (typeof value === "symbol") throw new TypeError("Unsupported immutable observation member");
  return value === null || typeof value !== "object" || sealed.has(value);
}

/** A test audit must not turn its own registration capture into a prior consumer observation. */
function fullAudit(value: object, state: TestChecks): SealedDataObservation {
  if (state.observer === undefined) throw new Error("Missing full sealed-data test observer");
  const previous = state.auditing;
  state.auditing = true;
  try {
    return state.observer(value);
  } finally {
    state.auditing = previous;
  }
}

/** Refuse foreign or previously observed identities before any new freeze or registration. */
function requireConstruction(value: object): void {
  if (tests?.observed?.has(value))
    throw new Error("Sealed-data registration refused: object was already observed");
  if (!constructed.has(value))
    throw new Error("Sealed-data registration refused: object was not constructed here");
}

/** Close only this newly constructed container; unregistered children are an explicit refusal. */
function finish<T extends object>(value: T): ImmutableConstruction<T> {
  requireConstruction(value);
  const children = visibleChildren(value); // Validate prototype and descriptors before freezing.
  const eligible = children.every(registeredChild);
  Object.freeze(value);
  if (!Object.isFrozen(value)) throw new Error("Immutable observation value was not frozen");
  if (eligible) {
    if (tests?.integrity) tests.baselines.set(value, fullAudit(value, tests));
    sealed.add(value);
  }
  return Object.freeze({
    value,
    sealed: eligible,
    refusal: eligible ? null : "unregistered-child",
  });
}

/**
 * Construct a new record from its exact own descriptors, preserving private fields without
 * observing them. Borrowed children are not adopted, even if they happen to be frozen.
 * @example const point = createImmutableRecord({ x: 7, y: 9 }).value;
 */
export function createImmutableRecord<const T extends object>(
  fields: T,
): ImmutableConstruction<Readonly<T>>;
export function createImmutableRecord(fields: object): ImmutableConstruction<object> {
  requireRecord(fields);
  const value = {};
  Object.setPrototypeOf(value, Object.getPrototypeOf(fields));
  Object.defineProperties(value, Object.getOwnPropertyDescriptors(fields));
  constructed.add(value);
  return finish(value);
}

/**
 * Construct a dense immutable array of the supplied element identities. Extra array properties
 * are not part of this constructor's input or the observer projection.
 * @example const bytes = createImmutableArray([7, 9]).value;
 */
export function createImmutableArray<T>(
  members: readonly T[],
): ImmutableConstruction<readonly T[]> {
  if (Object.getPrototypeOf(members) !== Array.prototype)
    throw new TypeError("Unsupported immutable observation array prototype");
  visibleChildren(members);
  const value: T[] = [];
  for (let index = 0; index < members.length; index++) value.push(members[index]!);
  constructed.add(value);
  return finish(value);
}

/**
 * Construct an immutable native-compatible Map. A borrowed key or value explicitly refuses
 * registration of the Map, but ordinary writers still throw and complete observation remains.
 * @example const counts = createImmutableMap([["irq", 1]]).value;
 */
export function createImmutableMap<K, V>(
  entries: Iterable<readonly [K, V]>,
): ImmutableConstruction<ReadonlyMap<K, V>> {
  const value = new ImmutableMap(entries);
  constructed.add(value);
  return finish(value);
}

/**
 * Construct an immutable native-compatible Set, preserving order and member identities.
 * Registration requires every object member to have been constructed and registered already.
 * @example const names = createImmutableSet(["main", "handler"]).value;
 */
export function createImmutableSet<T>(members: Iterable<T>): ImmutableConstruction<ReadonlySet<T>> {
  const value = new ImmutableSet(members);
  constructed.add(value);
  return finish(value);
}

/** Test registry membership without adopting, freezing or validating a borrowed object. */
export function isSealedData(value: object): boolean {
  return sealed.has(value);
}

/**
 * Record one walk's original references only when its temporal test has opted in.
 * The walker calls this once, even on failure. Disabled tests do not scan references.
 */
export function noteSealedDataObservation(references: readonly object[]): void {
  if (tests?.observed === undefined || tests.auditing) return;
  for (const value of references) tests.observed.add(value);
}

/**
 * Enable first-observation tracking for one temporal test, with an isolated reference set.
 * Restore the prior scope in a finally block; nested scopes do not leak observations.
 * @returns Cleanup that restores the enclosing tracking scope, or disables tracking.
 * @example const restore = enableSealedDataObservationTrackingForTests();
 */
export function enableSealedDataObservationTrackingForTests(): () => void {
  if (tests === undefined) throw new Error("Sealed-data observation tracking is test-only");
  const previous = tests.observed;
  tests.observed = new WeakSet();
  return () => {
    tests.observed = previous;
  };
}

/** Install the existing full observer only in tests; this module never imports a backend. */
export function installSealedDataTestObserver(
  observer: (value: object) => SealedDataObservation,
): void {
  if (tests !== undefined) tests.observer = observer;
}

/**
 * Permit a leaf marker only for a construction-registered identity. Integrity mode fully
 * re-walks the original projection every time; production never performs that extra walk.
 */
export function canCutOffSealedData(value: object): boolean {
  if (!sealed.has(value)) return false;
  if (tests?.integrity) {
    const expected = tests.baselines.get(value);
    if (expected === undefined)
      throw new Error("Sealed-data integrity mode began after construction");
    const actual = fullAudit(value, tests);
    if (
      actual.fingerprint !== expected.fingerprint ||
      actual.references.length !== expected.references.length ||
      actual.references.some((reference, index) => reference !== expected.references[index])
    )
      throw new Error("Sealed-data integrity mismatch");
  }
  return true;
}

/** Enable integrity before constructing a test graph; return a cleanup that restores the mode. */
export function enableSealedDataIntegrityForTests(): () => void {
  if (tests === undefined) throw new Error("Sealed-data integrity mode is test-only");
  const previous = tests.integrity;
  tests.integrity = true;
  return () => {
    tests.integrity = previous;
  };
}

/** Exercise refusal ordering in tests; it cannot grant registration to foreign identities. */
export function assertSealedDataRegistrationForTests(value: object): void {
  if (tests === undefined) throw new Error("Sealed-data registration probes are test-only");
  if (sealed.has(value)) return;
  requireConstruction(value);
  throw new Error("Sealed-data registration probe cannot register a value");
}
