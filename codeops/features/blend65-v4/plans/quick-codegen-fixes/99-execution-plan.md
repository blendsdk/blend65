# T-337–T-339: Fix three general code-generation defects found in Slither

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Implements**: blend65-v4/T-337, blend65-v4/T-338, blend65-v4/T-339
> **Progress**: 2/6 tasks (33%)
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
- [ ] T-338.1 Independent spec oracle `test/rd05/borrowed-field-offset.spec.test.ts` and the exact fixed-offset amendment; record RED.
- [ ] T-338.2 Y-offset borrowed fields with one staged pointer; GREEN, reviews, affected gate, Slither remeasure, commit.
- [ ] T-339.1 Spec oracle for overlaid temporaries; record RED.
- [ ] T-339.2 Value lifetimes for result and scratch temporaries; GREEN, SFA review, affected gate, Slither remeasure, commit.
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
