# Technique: build record results field by field, and update in place when the result replaces its source

> **Status**: Proposed · **Studied**: 2026-12-16 (source reading only; Oscar64 1.32.273, LLVM/llvm-mos
> `main` as fetched that day, cc65 2.19)

## Problem

A routine that returns a record built from a read-only record parameter copies every field through
private temporaries, then writes the whole record to the destination. When the result differs from
the source in one field, the expert work is: copy the unchanged fields once (or not at all, when the
caller writes the result back over the source) and compute only the changed field. The common source
form `p = stepped(p, h)` is exactly that in-place case.

## Blend65 today

Same witness as `fixed-borrow-addresses.md` (266–273 B). Every field passes through an SFA temporary
before reaching the destination, including fields that are copied unchanged.

## Comparative evidence

| Compiler | Where | How | Preconditions / limits |
|---|---|---|---|
| llvm-mos | `clang/lib/CodeGen/Targets/MOS.cpp:64–94` | Records of 4 bytes or less are passed and returned directly as scalars (A, X, then zero-page registers); larger ones by hidden pointer | Record not required in memory |
| LLVM | `SROA.cpp` `runOnAlloca` (~6426–6460), `splitAlloca` 6105 | Splits a non-escaping aggregate into per-field SSA values; each arm then defines only its fields, merged at the join | Fixed size; address does not escape; no volatile slices |
| LLVM | `ArgumentPromotion.cpp:804–911`, `findArgParts` 520–735, `isArgUnmodifiedByAllCalls` 499–516 | A pointer parameter becomes one value per field read; loads move to callers | Internal linkage, all callers direct, loads only, unmodified during the call, early load safe; at most 2 elements by default |
| Oscar64 | `GlobalOptimizer.cpp:120–227` `SplitLocalAggregate`; `GlobalAnalyzer.cpp:762–777` const reference → value | Splits locals ≤ 16 B (not parameters, not whole-copied or returned locals); C++ `const T&` ≤ 4 B becomes by value | Address not taken; value types only |
| Oscar64 | `InterCodeGenerator.cpp:4907–4970` | Larger struct returns are built directly through the hidden result pointer, with no temporary copy | — |
| cc65 | `stmt.c:309–346`, `assignment.c:77–100` | No struct-return mechanism; 3-byte copies use `memcpy` | — |

No studied compiler writes only the changed field when the destination is the source; that is the
expert's form and a place where Blend65 can beat them.

## Match / applicability

- Result construction: each field of the returned literal is a side-effect-free expression of the
  borrowed parameter's fields and scalars.
- In place: the caller's destination is provably the same object as the borrowed source (same placed
  object, same offset), and every field is either copied unchanged (no write needed) or computed from
  values read before any write.

## Blend65 constraints

- FN-4: the result goes to a caller-owned destination; direct construction is allowed only when it
  preserves value, aliasing and effect order (`spec/06-functions.md:175–179`, `211–215`).
- A `const` parameter forbids writes through that borrow, but the object may still change through
  another borrow, a global or an interrupt handler during the call: reading fields early needs a
  no-intervening-write proof, and interrupt-visible objects keep their reads in place.
- All temporaries stay inside SFA closure; no new storage after closure.

## Profitability

Removes one temporary write and read per field (about 6 B / 8 cycles absolute each) and, in place,
the unchanged-field copies entirely. Field-wise values held in registers can raise register pressure
across calls; keep the destination form when a call intervenes.

## Counterexamples

- Swapped fields with destination equal to source: `return { x: p.y, y: p.x }` written field by field
  into `p` reads an already-written field. All reads must happen before the first write.
- A borrowed object written by an interrupt handler between the field reads: early reads change the
  observed value.
- Destination and source overlapping partially (different offsets in one array of records).

## Witness and oracles

Non-workload program: `p = moved(p, d)` and `q = moved(p, d)` for a 3-byte record, plus the swapped-
field and partial-overlap cases. Behaviour oracle: final memory for all directions in serial VICE.
Assembly oracle: in-place form writes only the changed byte(s); copy form copies each unchanged byte
once and has no temporaries.

## Owner

Phase 4.2 (direct construction, AR-12) covers writing fields straight into the destination. Not
covered: field-wise results without temporaries for copied fields, and the in-place update. Proposed:
extend 4.2's scope or add 4.2b.
