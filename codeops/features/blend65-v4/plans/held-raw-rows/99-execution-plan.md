# Task T-306: Keep short raw drawing rows in X

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Implements**: blend65-v4/T-306
> **Progress**: 5/5 tasks (100%)
> **Reasoning**: xhigh — source induction, bus effects and final placement

## Objective

Reduce the unchanged public Ledge Room below the verified 1,589-byte
checkpoint. The independent 1,106-byte reference remains the parity gate
owned by T-304. Preserve the existing source, manifest, historical twin,
frozen oracles, `none` bytes and separately selectable optimized incumbent.

## Smallest viable design

Reuse the existing fixed row-address facts and the source-associated
emission and final validation seams used by the ordered screen fill.
Consider only a simple constant-start unit-step word loop with one literal
byte store, a nonempty body and an 8-bit terminal count. Keep X and the
constant tile live across the loop; a local word may stop being updated
only when every possible use belongs to admitted loops and their exact
resets. A live exit, escaped counter, unproved route or device destination
keeps ordinary lowering. The independent word-exit controls still see 40
and 16. The construction may keep the existing private home; it adds no
storage or runtime.

Keep the checked source array intact. Remain in the existing `original`
loop policy and use one optional derivative of the closed incumbent.
Validate exact source ownership, entry, held values, effective and
discarded bus accesses, ordered stores and exit in final layout. Retain
the screen-fill check and close both ordinary and existing suffix placement
through the same cost and failure rules. Compare complete PRGs. A
construction refusal leaves the incumbent; a terminal failure publishes
no generation. If the bounded seam cannot express the proof, record the
two matched blockers and stop before adding a broader scheduling or proof
mechanism.

The byte target is for `size`. Preserve the existing `balanced` and `speed`
baselines unless their ordinary cost policy selects the derivative on
proved terms; unknown timing is neither a win nor a tie.

## Tasks

- [x] T-306.1 Pin independent host cost RED and unchanged serial behavioral controls; finish the bounded seam challenge. ✅ (completed: 2026-12-08 10:36; Frozen independent edb628e1… builds successfully and fails only 1,589 < 1,589. Three existing serial row/Room controls passed. Challenger confirmed bounded screen-fill seam; AR-P1 exact oracle authority approved.)
- [x] T-306.2 Close the optional register-held row candidate through the existing lowering, SFA and final physical observers. ✅ (completed: 2026-12-08 10:52; Exact public winner reclosed after review. Foreign evidence is terminal; wrong reference reset rejected; both optimized debug counters are typed but not materialized. Five implementation regressions passed.)
- [x] T-306.3 Independently reconcile the exact public winner, all modes, startup and ordered effects, and serial VICE cadence. ✅ (completed: 2026-12-08 10:42; Exact public size 1,525 B byte-identical to independently assembled stock/latch VICE probe. Ordinary closure 1,537 B; none 2,335 B and balanced/speed 1,589 B unchanged.)
- [x] T-306.4 Rerun isolated frozen ST-10 and reconcile the complete-file gap. ✅ (completed: 2026-12-08 10:42; Frozen isolated ST-10 fails only at 1,525 B vs 1,106 B. Remaining 419 B reconciled.)
- [x] T-306.5 Complete affected verification and independent correctness, semantics, machine, ABI and platform review before a local checkpoint. ✅ (completed: 2026-12-08 10:55; Scoped gates green: 3,048 compiler tests (two existing skips), 72 integration tests and 33 additional fast boundary tests, 52 serial root VICE with three affected witnesses repeated after review, independent ACME and all reviews dispositioned.)

**Verify**: `yarn build`, `yarn typecheck`, targeted Prettier, and the affected
`yarn test:changed` compiler/integration/serial VICE checkpoint; use the direct
impact partition if the selector cannot produce it. Include the new row cost
spec, the existing ordered screen fill output and VICE suites (live word
exits and exact Room stores), original raw-loop observers, all-mode Room
and expert replays, and comparison-tail/placement selection controls.

## Matched measurement

Against `ff5b3470`, ACME 0.97 reproduced the 1,589 B public file. A disposable
assembly replaced only the two row bodies, repaired their subsequent
placements and rebound the moved storage and sprite reference. Both rows
use independent X setup in 24 B, down from 82 B. The 58 B code saving and
six fewer fill bytes allow art to move from `$0CC0` to `$0C80`, producing
**1,525 B** (SHA-256
`a9073e0dc52aad0dd4064a8e5c7913c9d904757cddd5f867db3e569bd2dc9c69`).
This is an assembly measurement, not a closed public compiler candidate.

The 20 B variant that carries X and A between rows also assembles to
**1,525 B** (SHA-256
`844895caae2026f3364ee2430501dd06d3691f95bd3784156b293123312e9c39`).
Its four extra local bytes saved become four additional fill bytes at
the same `$0C80` alignment. The independent-X variant therefore needs
no inter-row register-lifetime proof to reach the measured PRG target.

| Row code | Bytes | Nominal CPU cycles for 45 writes | Taken branches (instruction → target) |
|---|---:|---:|---|
| Materialized word incumbent | 82 | 1,627 | `$0A74→$0ABD`, `$0AC8→$0A6A`, `$0A8A→$0AD0`, `$0ADB→$0A80` |
| Independent X setup | 24 | 546 | `$0A6A→$0A64`, `$0A76→$0A70` |
| Carry A and X into the second row | 20 | 542 | `$0A6A→$0A64`, `$0A72→$0A6C` |

ACME places all taken branches within the same page. The counts include
setup, every iteration and the exit tests. They exclude VIC bus stalls
and IRQs and say nothing about whole-program timing. The 4 B / 4-cycle
local difference remains under DEF-21; the carry variant does not recover
any PRG bytes at the current alignment.

Matched-input stock and latch-444 PAL VICE replay compared 122 timed
startup captures, nine initializer stores, 2,164 ordered application
effects including the 45 row stores, and eight groups of four accepted
waits. Both probe replays matched the incumbent; frame 160 was the sole
miss, covered by the same traced stock IRQ at the same poll.
**VICE-verified / hardware-unverified** for the measured probe.

| Replay | 1,589 B incumbent trace SHA-256 | 1,525 B independent-X probe trace SHA-256 |
|---|---|---|
| Stock | `43cb8b66bdfeda2cb7e0d8a0d29c7b4f1d54b608ad02d9a6221e5512d6ec928c` | `61dcb3621c60565b685e50baa6639aa26da30d982cdedf67368900a928d81b0e` |
| Latch 444 | `a4d6ec7665e2d2100797e92e2ae464e6cbd18f63b1c50dbefdf808fcf26fd95c` | `a670e5c8f73fdfe2540b84ac04f45c127e425ea9dd1583b142b7c80c650c2be8` |

## Public candidate

| Mode or recipe | Complete PRG | ZP / resident RAM / stack / scratch |
|---|---:|---|
| `size`, register rows with the existing suffix placement | **1,525 B** | 10 / 1,606 / 6 / 0 B |
| Register rows with ordinary placement | 1,537 B | 10 / 1,618 / 6 / 0 B |
| Retained incumbent; selected by `balanced` and `speed` | 1,589 B | 10 / 1,670 / 6 / 0 B |
| `none` | 2,335 B | 2 / 2,424 / 6 / 0 B |

ACME independently reproduced `size` and confirmed byte equality to the
1,525 B independent-X probe above. Its paired stock and latch-444 evidence
therefore applies to the exact public file. `drawRoom` is 166 B (was 224 B);
the two loops together use 24 B. The 64-byte saving is 58 bytes of code
and six bytes of fill. The load interval is `[$0801,$0DF4)`, with art at
`[$0C80,$0D80)`, globals at `[$0DF4,$0DFD)` and the private snapshot at
`[$0DFD,$0E37)`. The existing counter home is retained. The entry stays
410 B and the nine borrowed ZP captures stay the same. Whole-program
timing remains unknown.

The independent output spec SHA-256
`edb628e16a59862f24e83c11e8d9fff6b4998bb1f5de72d4d4ca759c29210f56`
failed on the baseline only at `1589 < 1589` and passed on the candidate.
The approved five-contender ACME test also passed. The two implementation
tests distinguish a reused dead counter from either live word exit,
cross-page stores and a terminal count of 256.

Frozen isolated ST-10 (SHA-256
`a48c18737ccfe1594beed70215c9eaa03f2d8ab3a15f20e72949b42cd2fc9c4c`)
failed only on `1525 <= 1106`. The remaining **419 B** comprises 356 B
of other application code and tables, 21 B of drawing, 39 B of entry
accounting and 3 B of fill. The differences are measured category costs,
not independent savings.

The largest remaining generated routine is `movePlayer` at 241 B
(`$0AA9–$0B99`). Its left and right guards each consume materialized
Boolean values from the same unchanged joystick sample. They are a
matched pair for measuring direct predicate delivery next. The fire
value also feeds an assignment to `previousFire`; that value consumer
must remain separate from any branch-only proof. A change before the
sprite sheet must save at least 58 B in the current prefix to reach the
previous 64-byte alignment. In a disposable source copy, replacing
just those guards with equivalent masked tests (checked for all 256
sample bytes) reduced `movePlayer` to 213 B. ACME reproduced the public
output at **1,601 B**: this spelling picked a different recipe without
the comparison-tail, held-row, and suffix selections. That is a 28 B
local measurement and no complete-PRG win. Keep the public source
unchanged and measure composition before opening another slice.

## Independent challenge and publication decision

The challenger confirmed the existing ordered screen-fill seam as the
smallest bounded route. `rawOrdinalRows` proves the store range, not a
register-held counter. The new proof must bind each row's exact reset,
held register, store and exit without relaxing the reference's word
proof. Extending the generic held-counter policies is not a guard-only
change: they limit the bound and exclude external uses, share one counter
state per binding, and are not accepted by the screen-fill observer.

**AR-P1 (runtime, resolved):** The user approved the exact two-file update
below. The existing
[`vic-sprite-cost-reversal.impl.test.ts`](../../../../../test/rd05/vic-sprite-cost-reversal.impl.test.ts)
requires the unchanged Room's public `size` bytes and selected ID to be
the exact 1,589 B T-305 contender. Its earlier authority does not cover
the drawing-row successor. To select a qualified row winner publicly,
authorize a fifth independently assembled recipe in
`packages/compiler/test-support/sprite-suffix-cost-fixture.ts` and change
only that test's public-winner assertions and entrant list: require a
strict saving over 1,589 B, exact new bytes and ID, and retain every
original cost, placement, reversal and feasibility assertion. The
1,106 B ceiling and all other oracles remain frozen.

## Review and verification

| Review boundary | Disposition |
|---|---|
| Correctness and oracle authority | Authenticate source and reset identity before optional refusal. A sealed foreign row is a terminal error. Check shared-counter ownership once per binding group. Re-review found both fixed and confirmed the exact two-file oracle authority. |
| Storage and ABI | Independently check both bytes of the original reset. Changing 11 to 12 at the same home is rejected. The selected debug sidecar preserves the two word symbols and reports `notMaterialized`; their RAM reservations stay in the memory ledger. Re-review found both fixed. |
| Semantics and source experience | No source restrictions or changed effects found. A disposable public Room with added word observations preserved `40,0,16,0` in VICE and did not select held rows; its fill-only suffix alternatives remained feasible, but its winning layout changed. The implementation control isolates the shared counter's live-exit refusal. |
| Machine code | Exact placed costs are in the row table above. The four-byte local opportunity is tracked under DEF-21; taking it alone leaves the complete PRG unchanged. |
| Target platform | No changed bus or placement effects found for the declared profile. Stock KERNAL saves and restores A/X/Y and returns through RTI; the new recipe does not install or change an interrupt route. Both physical layouts check row writes against all occupied intervals. |

Build, typecheck, and 72 directed integration tests passed across the
original and review follow-up runs (including the five-contender cost
test and RD-09 debug records). The import-boundary gates passed 45
checks, of which 12 are included in those integration tests. The five
existing serial VICE files passed 52 cases; the final review follow-up
rechecked the unchanged public Room and both live-exit modes. The
27-case package frontier file, which also launches VICE, passed in a
separate serial run without a competing emulator suite. The remaining
machine, semantic, and services compiler suites passed 3,021 tests with
two existing skips. ACME reproduced the historical 769 B twin
(`35f0aed0e36420137e407d68ddd501895fd81b34359a7a6085df0c33708e86ed`).

Authority: active qualified expert `2.0.4`, content
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, frozen Specification 4.0
(`BLEND65-SPEC-4-038b70e9`), *Loops and induction*, *Final Storage Closure*,
*Bus-visible accesses*, and *Interrupt entry and exit contracts*
(`MOS-HW-1976`, `CBM-C64-KERNAL-03`, `ACME-097-R266`, `VICE-310-SOURCE`).
