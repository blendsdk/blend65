# T-332: Reuse the address in a borrowed byte-array fill

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Implements**: blend65-v4/T-332
> **Progress**: 3/3 tasks (100%)
> **Reasoning**: high — prove both final memory layouts and outgoing processor state
> **Baseline**: `5ab91412`

## Objective

[Issue #255](https://github.com/blendsdk/blend65/issues/255) tracks the
57-byte, 17,440-nominal-cycle loop that clears a 300-byte borrowed array.
Compare it with the 32-byte, 3,419-nominal-cycle page-and-tail reference on
the PAL/8580 KERNAL PRG. The same ordinary source should clear either
unaligned buffer with one shared callee. As in C and Rust, the compiler may
remove a loop counter and bounds checks only when no valid observation
changes.

**Smallest viable design:** Reuse the fixed-loop recognizer and the ascending
fill emitter. The direct `none` path selects a zero-based, unit-step entry
loop that fills one or more complete pages and a nonempty tail through a
fixed borrow. The machine uses the existing parameter and aggregate-address
pair, and uses the old counter's low byte as the page count when needed. A
long, profitable fill can write the short run first and end every run by
wrapping Y. The compiler uses this order only when the earlier provisional
reads also stay in ordinary RAM.
Selection reproduces the unsigned comparison's outgoing state. The original
and reclosed layouts must prove ordinary RAM, harmless extra 6510 reads, and
no observer of the changed storage or raw address. Otherwise the ordinary
loop stays in place. Exact whole-page loops retain their different exit
comparison. No new runtime or source restriction.

## Tasks

- [x] Independently author linked-size and serial VICE witnesses. Both linked limits fail as intended on the 57-byte baseline; both native tests pass on that baseline.
- [x] Select the page loop for the proved case. Both linked cost cases, six VICE cases and ten host admission controls pass after the lowering-attestation, debugger and address-observer fixes.
- [x] Complete specialist reviews and the affected checkpoint. Replay the unchanged Slither witnesses in isolation, record behavior and output cost separately, and commit the green compiler checkpoint.

**Verify:** `yarn build`, `yarn typecheck`, targeted Prettier, and
`yarn test:changed --include test/rd04/borrowed-fill-loop.spec.test.ts --include test/rd04/borrowed-fill-loop-vice.spec.test.ts --include test/rd04/borrowed-fill-loop-fallback-vice.spec.test.ts --include test/rd04/borrowed-word-index.spec.test.ts --include test/rd04/borrowed-word-index-vice.spec.test.ts --include test/rd04/array-fill.spec.test.ts`.
Run VICE cases serially. The Slither compiler pin and all existing limits
and test inputs remain the approved ones.

The final build and typecheck passed. The affected checkpoint passed
3,426 compiler tests, 3 public linked tests and 11 serial VICE tests
(3,440 passed; 2 skipped). VICE covered both borrowed buffers, the
checked boundary and stop, the ordered volatile fallback, the borrowed
word index, and the existing array fill and initializer cases.

## Measured output and behavior

| Fixture | Code bytes | Nominal cycles | Evidence |
|---|---:|---:|---|
| 300-byte loop, original | 57 | 17,440 | Issue reproduction and baseline linked test |
| 300-byte loop, selected | 30 | 3,419 | Linked PRG, both unaligned buffers in VICE |
| 300-byte loop, assembled expert | 32 | 3,419 | Same caller and homes, at `$C100` in VICE |
| 8,000-byte loop, page-first | 40 | 88,563 | Initial candidate and fallback form |
| 8,000-byte loop, selected tail-first | 38 | 88,453 | Linked PRG at `$09B7`; no taken branch crosses a page |

Both shapes retain the two-byte zero-page pair and the existing SFA homes.
The 8,000-byte form uses the low byte of the old word counter, so it leaves
X untouched. The page-first finish gets carry from the final comparison.
The tail-first finish keeps carry from the high-byte adjustment. Both
produce zero in A and Y, set C and Z, clear N and V, and preserve X, I, D
and stack use. For 300 bytes, register transfers save two bytes against
the assembled reference at the same nominal time. The same transfers
are available to an expert, so this meets the local floor.

The separate relocation probe links the same 38-byte 8,000-byte body
with explicit `place(at:)` addresses. A taken branch adds one cycle when
its destination and the PC after its operands are on different pages.
These costs include `RTS` and exclude the caller's `JSR`.

| Clear entry | Crossing branches (PC after operand → target) | Added cycles | Total cycles |
|---|---|---:|---:|
| `$09B7` (default) | None | 0 | 88,453 |
| `$09E1` | Outer `$0A05` → `$09F9` | 31 | 88,484 |
| `$09E3` | Inner `$0A00` → `$09FB`; outer `$0A07` → `$09FB` | 7,968 + 31 | 96,452 |

This closes the missing measurement in MC-002. Placement-aware selection
remains open as T-334 under [#255](https://github.com/blendsdk/blend65/issues/255):
compare both safe forms using final addresses, and include padding if a
different placement is possible. The same issue owns the possible next
size win: reuse a borrow that dies at the end of the fill as the working
pointer. That could remove ten entry bytes and 14 nominal cycles from the
300-byte callee, subject to call-site, lifetime and zero-page proof.

| Issue base | Selected elapsed VICE clocks | Expert elapsed VICE clocks |
|---|---:|---:|
| `$4801` | 3,638 | 3,720 |
| `$4C03` | 3,724 | 3,762 |

The elapsed clocks include variable VIC and interrupt/firmware time. The
equivalent VICE traces reach the same caller with A and Y zero, X unchanged,
the same C/Z/N/V, and the same restored stack pointer. The independent
binary-monitor program uses `$4801/$4A03` for 300 bytes, and `$4001/$6803`
for 8,000 bytes. It verifies all bytes and guards, exact ascending stores
for 300 bytes, and exact counts by ordered 256-byte run for 8,000 bytes.
Two extra VICE probes fill 600 bytes with `$A5`. At `$48FF`, the
low-byte adjustment `$FF + $58` carries. At `$C001`, both the host
control and the linked VICE probe use page-first because tail-first
would read from `$BFxx`. Both VICE probes confirm all 600 stores in
order, both guards, and the return registers and flags.
The checked controls cover 255/256, the 44-byte tail, and the first rejected
store at 300. They also verify that an adjacent volatile effect still runs
once per iteration in source order. These four fallback controls were
verified on the candidate; no baseline run is recorded for them.

The incumbent checked error handler jumps back to `SEI`. Its repeating path
takes five nominal cycles. Specification 4.0, Chapter 08, AR-8 requires one
`SEI` followed by a three-cycle self-jump. The bounds control establishes
the functional stop and store boundary; it does not clear this separate
timing defect (T-333). The selected in-bounds loop removes its unreferenced
stop but does not change any reachable stop.

## Independent review

- Storage and debugger review cleared the lowering attestation and the
  borrowed parameter's live range at entry and both stores. The removed
  source counter is still marked unavailable (SF-001, SF-002).
- Platform review cleared the dummy-read proof in both layouts, including
  the moved read before the first tail-first write. The selected C64
  profile still owns startup, firmware and interrupt behavior.
- Machine-code review cleared the tail-first form and the removal of its
  redundant `SEC` (MC-001, MC-003). The relocation probe prices MC-002
  separately from the remaining placement work.
- Correctness review cleared the lowered-program identity, early filter
  and raw-address guards (RV-001 through RV-003). An uninstalled handler
  could still have its address published. Before the last guard, VICE
  observed `$0998` with a 33-byte nonzero fill; with the guard it observed
  the original `$09B0` with the 57-byte fill. The admission regression
  failed before the fix and all ten admission controls pass after it.

## Slither replay

The candidate replay uses the four byte-identical frozen tests and their
unchanged inputs. Exact existing warning sites are admitted only for the
matching wrappers and five-source fingerprint in the disposable fixture.
The behavior and fixture controls pass (86 input/board, 26 score/state,
23 fixture, and four output controls). The nine routine limits and the
combined limit still fail. The final candidate reproduces the combined
PRG byte for byte: 4,103 bytes,
SHA-256 `2c78404724be68daf2fc632fb16ef4a47181586b560029f920ee6089d13f2105`,
with 3,152 local bytes against the 790-byte limit. The complete candidate
therefore has no measured Slither cost win. The clear is recognized, but
unchecked accesses such as `src/board.blend:1883–1916` and `2548–2562`
can escape their object as far as the observer proof can tell. The current
layout stays selected. The approved compiler pin
remains `becf49e2`.

These are NMOS 6510, PAL/8580 KERNAL PRG, ACME 0.97 and VICE 3.10 results.
Nominal costs use `MOS-PGM-1976`, with NMOS bus accesses checked against
`MOS-HW-1976`. Expert authority is 2.0.4 at
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, especially _Loops and
induction_ and _Bus-visible accesses_. The VICE result is hardware-unverified.
