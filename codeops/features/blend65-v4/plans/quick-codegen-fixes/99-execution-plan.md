# T-337–T-339: Fix three general code-generation defects found in Slither

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Implements**: blend65-v4/T-337, blend65-v4/T-338, blend65-v4/T-339
> **Progress**: 6/6 tasks (100%)
> **Reasoning**: high — storage lifetimes and NMOS bus effects need exact proofs.
> **Baseline**: `86f70885`

## Objective

Slither DEF-7 root-cause work found three general defects that apply in
every optimization mode, including `none`. The user approved fixing them
before the full DEF-7 plan. Each fix is a separate commit with its own
oracle and verification.

| Task | Defect | Evidence in the unchanged Slither witness |
|---|---|---|
| T-337 | `peek(&array[k])` on a fixed-address array builds a zero-page pointer and reads through it. Static addresses are recognized only without a path. | 13 reads at ~20 bytes each; 12 private zero-page pairs (24 of 34 function ZP bytes). |
| T-338 | A constant field offset of a borrowed object is added into a fresh 16-bit pointer on every access, with Y=0. | ~250 bytes across `chooseDirection`, `incrementScore`, `startRound`, `nextPosition`, `pixelByteOffset`. |
| T-339 | 49 of 50 machine temporary requests omit the semantic value they hold, so every temporary is live for the whole function and never shares storage. | 144 function home bytes vs 18 expert. |

## Smallest viable design

**T-337.** Extend the existing static raw-address path from whole objects
to constant field/index paths of link-time-fixed objects. Reuse the
existing packed offset plan; fall back to the current lowering when any
index is a runtime value or the root is a borrowed parameter or returned
local.

**T-338.** Specification 4.0 §2.3 forbids ordinary objects in MMIO, so a
borrowed object is ordinary storage. An NMOS `(zp),Y` page-cross dummy read
stays in the base's page. Stage the borrowed base once, add only the high
part of the offset, and select bytes with Y. Reuse the existing aggregate
address cache for fixed offsets; existing invalidation at calls and other
address formation keeps it sound. Amend the frozen fixed-offset oracle,
whose Y=0 form encoded the refuted MMIO concern (user authorization,
2026-12-14).

**T-339.** Record the semantic value for temporaries that hold one
operation's result or operation-local scratch, so they take that value's
existing CFG lifetime, following the existing precedent in unary
lowering. Keep merge homes, snapshots, captures, span-keyed stores,
counters, helper homes and shared pointers function-wide: their accesses
can occur outside the value's own positions.

No new subsystem, pass or dependency.

## Tasks

- [x] T-337.1 Independent spec oracle `test/rd04/constant-element-address.spec.test.ts`; record RED. ✅ (completed: 2026-12-14 17:15)
- [x] T-337.2 Lower constant-path addresses of fixed objects as static addresses; GREEN, reviews, affected gate, Slither remeasure, commit. ✅ (completed: 2026-12-14 17:15)
- [x] T-338.1 Independent spec oracle `test/rd05/borrowed-field-offset.spec.test.ts` and the exact fixed-offset amendment; record RED. ✅ (completed: 2026-12-14 20:49)
- [x] T-338.2 Y-offset borrowed fields with one staged pointer; GREEN, reviews, affected gate, Slither remeasure, commit. ✅ (completed: 2026-12-14 20:49)
- [x] T-339.1 Spec oracle for overlaid temporaries; record RED. ✅ (completed: 2026-12-15 10:39)
- [x] T-339.2 Value lifetimes for result and scratch temporaries; GREEN, SFA review, affected gate, Slither remeasure, commit. ✅ (completed: 2026-12-15 10:39)
- [ ] Verify each task with `yarn typecheck` and `yarn test:changed` including its new spec files and an affected serial VICE case.
- [ ] Replay the unchanged Slither witness in VICE after each commit; frozen hashes and pin unchanged.
- [ ] Update roadmaps and clean temporary files.

**Verify:** `yarn build`, `yarn typecheck`, `yarn test:changed --include <new spec files>` with affected VICE tests; one complete gate after T-339 because storage allocation affects every program.

Authority: frozen Specification 4.0, expert 2.0.4 at
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, `MOS-PGM-1976`. PAL/8580
KERNAL PRG, NMOS 6510, ACME 0.97, serial VICE 3.10. Results are
VICE-verified / hardware-unverified.

## T-337 result (2026-12-14)

`peek/poke/peekw/pokew(&object.field)` and `(&array[constant])` on a module or
local object now use the object's link-time address: `peek(&table[3])` is
`LDA $C103; RTS` (4 bytes, 10 cycles; was 21 bytes) and `peekw(&words[2])` is
`LDA $C124; LDX $C125; RTS`. Raw accesses that run past a local's private home
keep the pointer path (correctness review RV-001 / machine-code MC-001, guarded
by `test/rd04/constant-element-address-bounds.impl.test.ts`, which fails without
the width check). The storage plan no longer declares a word-read low-byte home
for such addresses; lowering requests a value-scoped temporary only if it still
needs the pointer path (SFA audit: no findings).

| Unchanged Slither witness | `none` | `size` |
|---|---:|---:|
| PRG bytes | 4,019 → 3,548 | 3,777 → 3,308 |
| Function code | 3,068 → 2,857 | 2,806 → 2,597 |
| Function zero page | 34 → 8 | 36 → 10 |
| Function homes | 144 → 118 | 144 → 118 |

The extra 260 PRG bytes come from startup no longer saving and restoring 26
zero-page bytes. Serial VICE replay against the ACME-assembled frozen reference
with the frozen inputs matches words, full bitmap and inputs in both modes;
SP is balanced. Oracle `test/rd04/constant-element-address.spec.test.ts` was
RED on `86f70885` (pointer-built leaves, 4–5 ZP bytes), corrected twice by its
author for parameter-home attribution, and is now 3/3. Gate: typecheck;
compiler package 5,141 passed, 2 skipped; 93 affected root files: fast 124,
integration 1,369, serial VICE 1,012, all passing. Two implementation
cost-locks were updated to the smaller exact outputs (57 bytes, 4 ZP bytes
less each). Residual: none for this path.

## T-338 result (2026-12-14)

A constant field of a borrowed object now stages the base pointer once, adds
only whole pages of the offset to the high byte, and selects each byte with
`LDY #k`/`INY`/`DEY` and `(zp),Y`. Later fields reuse the staged pointer, also
across blocks, until a call or another write to it. Specification 4.0 §11 §2.3
keeps objects out of MMIO, so the NMOS page-cross dummy read stays in the
object's own pages (machine-code audit: confirmed for the selected profile).

The size-mode proofs matched the old per-read pointer rebuild. One shared
recogniser (`services/size-observer-borrowed-field.ts`) replaces three copies:
a per-byte reaching-definition analysis over the placed blocks proves the read
address, and a stage is removed only when every consumer it may reach is a
replaced read and the A/N/Z/C/V it leaves are dead. Three correctness-review
rounds closed RV-001 (aliases, indirect stores), RV-002 (per-byte reach,
possible versus certain writes, indexed forms), RV-003 (envelope Y and page)
and RV-004 (fixture types); each protection has a mutation-checked negative.

| Unchanged Slither witness | `none` | `size` |
|---|---:|---:|
| PRG bytes | 3,548 → 3,262 | 3,308 → 3,022 |
| Function code | 2,857 → 2,571 | 2,597 → 2,311 |

Other exact outputs shrank and were re-pinned: four implementation cost
locks (2–4 bytes each), `optimizer-exact-output` `none`/`balanced` payloads
(2,159 → 2,076, 2,386 → 2,303; `size` and `speed` unchanged), and the frozen
`test/m1/pipeline.spec.test.ts` sprite padding (2,938 → 2,948, because code
before the sprite shrank by 10 bytes; user permission to amend frozen tests).
New execution witness `test/rd05/borrowed-word-field-pages.impl.test.ts`:
word fields at offsets 255/256/257 across pages, `none` and `size`, VICE.

Open, owned elsewhere: MC-001 (redundant Y selection, 20 bytes in Slither) is
a carried finding of the optimizer-foundation phase of the Slither recovery
plan; `test/rd05/borrowed-field-values.spec.test.ts` (value handling) stays
uncommitted until the values phase.

T-338 final gate (2026-12-14): serial VICE over 133 affected files (every root
test with a borrowed aggregate parameter, the standard-library input tests and
both new field witnesses): 1,877 passed, 4 skipped by the `RD07_VICE` gate (then
run explicitly: 4/4). The only failure was the frozen saved-data pin in
`canonical-fixed-object-abi-fallback.spec.test.ts` (2,159 → 2,076 bytes, new
SHA-256 `aab1ce9a…`); that amendment and `m1/pipeline.spec.test.ts` sprite
padding 2,938 → 2,948 were approved by the user for these exact values.
Slither VICE replay matches the expert reference in `none` and `size`.

T-338 post-split RED (2026-12-14): `test/rd05/borrowed-field-offset.spec.test.ts`
on the `bd1a6580` compiler fails its three shape checks (three base stagings
instead of one; `ADC #4` address arithmetic instead of restaging the borrowed
home after a call) and passes its two VICE behavior checks.


## T-339 result (2026-12-15)

Published canonical builds (`none`, the `balanced` fallback, and the optimized empty-frontier
fallback when the mode's own cost order proves it better) give compiler temporaries and private
locals only the occupancy their values need.

- `storage/lifetime-narrowing.ts`: a temporary takes the lifetime of the operation result it serves,
  widened to every position where a value computed from it is live; locals reuse the covered-access
  proof with the same widening. Every narrowed home also conflicts with each call at an occupied
  position (including the call that consumes or defines it). Address-forming accesses and accesses
  that execute outside their attributed source block (`machine/semantic-block-owner.ts`) keep the
  declared lifetime.
- Size candidates narrow temporaries the same way; the optimized proof reference keeps declared
  lifetimes until the size observers prove time-shared homes (recovery plan, Phases 1–2).
- `services.ts`: the empty-frontier fallback rebuilds the canonical program with narrowing and
  publishes it only when `compareOptimizationCosts` for the mode says it is strictly better and its
  code is no larger; the size-only raster-dispatch step follows whichever form is published.
- Debug evidence anchors every unused parameter (word, borrowed aggregate) at entry.

| Witness | Before (`420b220f`) | After |
|---|---|---|
| Lifetime oracle, storage 2 → 8 repetitions | 12 → 48 B (none, size) | constant (6/6 with serial VICE) |
| Slither `none` private storage | 118 B | 74 B (code unchanged; VICE replay matches) |
| Boing Ball `size` | 974 code, ZP 10 | 969, ZP 9 |
| Raw-read fallback witness `size` | 772 B payload | 762 B |

Reviews: correctness RV-001..RV-004 closed; SFA SF-001, SF-002 closed (round 5/6 no findings).
Regression `test/rd04/narrowed-call-storage.impl.test.ts` (argument and aggregate-result homes
versus the callee frame). Dropping the call positions from narrowed lifetimes fails its `none` case
(values `[17, 17, 91, 91, 130, 17]` instead of `[17, 90, 91, 53, 130, 17]`); the `size` witness does
not depend on that fact.
Frozen expectation changes: 13 values in six spec files plus one helper rule in
`returned-local-safety.spec` (an overlay interval naming the function counts as its home), each
shown to and approved by the user (2026-12-15).

Gate: compiler package 5,152 passed (2 skipped); root host tier green except the two RED value
oracles below; serial VICE tier 2,692 passed, 24 failed: 20 were the `returned-local-safety` helper
(40/40 after the approved edit, run serially) and 4 were checkpoint timeouts in
`source-library-roots.spec` caused by parallel host runs (8/8 run alone). Slither VICE replay matches
the frozen expert reference in `none` and `size`. Value-cost oracles `temporary-storage-values.spec` and `borrowed-field-values.spec`
remain RED and uncommitted; owned by the recovery plan's values phase.
