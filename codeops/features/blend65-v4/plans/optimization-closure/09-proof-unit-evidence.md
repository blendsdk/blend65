# Proof-unit execution evidence

## Specification freeze

The independent authors used the public source, platform behavior, cost
requirements and test helper interfaces. They did not inspect compiler
implementation. The following cases were run before production changes to
their units.

| Unit | Directed integration RED | Directed serial behavior controls |
|---|---|---|
| T-119 | `test/rd08/finite-loop-single-trip.spec.test.ts`: all four `size`/`balanced` plain/displaced cases failed on emitted work bytes. Each retained X initialization, an indexed store, increment, comparison and backward branch. | `test/rd08/finite-loop-single-trip-vice.spec.test.ts`: **5/5**. Ordinary, displaced, `none`, zero-trip and three ordered raster read/store pairs reached their live endpoints. |
| T-133 | `test/rd08/predicate-proved-return.spec.test.ts`: exact edge is `4C 94 08`, expected `A9 02 60`. The positive 237-byte and separate 120-byte fallthrough ceilings passed. | `test/rd08/predicate-proved-return-vice.spec.test.ts`: **4/4**. Five `size` inputs reached distinct return paths and the shared comparison; the three other modes passed their caller-visible control. |

Commands used `yarn vitest run --config vitest.integration.config.ts
<host file>` and one serialized `yarn vitest run --config
vitest.vice.config.ts <two runtime files>` in the repository. The pre-change
PRG and bridge comparator identities are in [Phase 1 evidence](08-phase-1-evidence.md).

| Specification | SHA-256 at freeze |
|---|---|
| `test/rd08/finite-loop-single-trip.spec.test.ts` | `d56d0c5995646f52cc3177264581819f228035644824d5d2dad207e3d1b28fc1` |
| `test/rd08/finite-loop-single-trip-vice.spec.test.ts` | `c05ebeb9af637f91591dd40fa97f10fa3d50af962ed882079ab9c2f8e220a6fb` |
| [Predicate host](predicate-proved-return.spec.test.ts.txt) | `c133d0822d328c0cde3d2d292faddacc4e76667fa35a5f592075d89764e87c88` |
| [Predicate runtime](predicate-proved-return-vice.spec.test.ts.txt) | `9cafbfc865eb0543dc146ffd7961556ba2d4f94d5bfa2a990f2eddddfd68ae40` |

The predicate files are retained unchanged outside automatic discovery
until the public candidate passes the frozen tests.
