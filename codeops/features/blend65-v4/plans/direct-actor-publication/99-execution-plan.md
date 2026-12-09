# Task T-308: Deliver sprite coordinates directly to the VIC

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Implements**: blend65-v4/T-308
> **Progress**: 5/5 tasks (100%)
> **Reasoning**: xhigh — source load ordering, shared device writes, and caller machine state

## Objective

Reduce the unchanged public Ledge Room `size` PRG below 1,461 B.
The [independently challenged and replayed measurement](../ledge-room-expert-parity/16-actor-publication-measurement.md)
reached 1,397 B using early coordinate capture. T-304 owns the frozen
1,106 B ceiling.

## Smallest viable design

Offer a bounded `size` derivative of the independently feasible packed
saved-guard winner. Select only a fixed, ordinary publication body with
two matched coordinate producers. Capture player column, height and enemy
column in their original order before the first VIC write. Reuse the
enemy coordinate's existing private home for its input. Evaluate the
animation byte independently at both original pointer sites. Keep
both `$D010` load/store pairs, their sibling bits, the two distinct
position writes per slot, and exact ordered frame publication.

Use the existing checked effects, machine lowering, read/write facts,
storage closure, and final placement and visibility observers. Require
the selected PAL KERNAL route and resolved ordinary RAM, unobservable
removed homes, binary-mode carry proof, and dead or redefined X, Y and
affected flags at every actual caller. Decline an unproved shape or
layout; terminal errors publish no generation. Close ordinary and
packed layouts; compare complete PRG costs. Preserve the 1,461 B
incumbent and the other public modes exactly.

## Oracle authority

The user explicitly approved both limited changes on 2026-12-09.

- **AR-P1:** Append one independently closed contender to
  `packages/compiler/test-support/sprite-suffix-cost-fixture.ts`.
  In `test/rd05/vic-sprite-cost-reversal.impl.test.ts`, change only the
  public-winner assertions and entrant list: require exact winning
  bytes and ID and a strict complete-file win over the 1,461 B incumbent.
  Keep all six existing contenders, their feasibility and cost checks,
  and every reversal assertion.
- **AR-P2:** In `test/rd05/sprite-coordinate-demand.spec.test.ts`, retarget
  only the two Room-coordinate instruction-shape cases to that separately
  closed 1,461 B incumbent. Keep their original source-load windows, order,
  stores and high-byte projection checks. Keep every other case, including
  the isolated volatile-order and public Room checks, on its existing path.

Specification 4.0, example source and manifest, reference and historical
twin, native status witnesses, and frozen ST-10 remain unchanged.

## Tasks

- [x] T-308.1 Measure equal-work alternatives, challenge the early capture design, and record exact oracle approval.
- [x] T-308.2 Independently author size and behavior specifications; run on the committed compiler and confirm meaningful RED. ✅ (completed: 2026-12-09 09:03; Implementation-blind cost spec failed only at 1461 < 1461; independent serial behavior cases passed 2/2 on the committed compiler.)
- [x] T-308.3 Close the compiler placement trial from the actual incumbent, with precise source, machine, storage, and refusal proof. The exact-read 1,409 B layout beats the independently feasible 1,461 B incumbent; the existing suffix placement saves no fill on this body.
- [x] T-308.4 Independently reproduce the exact compiler winner with ACME and serially verify runtime, controls, and frozen ST-10. ✅ (completed: 2026-12-09 09:16; Exact public 959aa65e… independently assembled; stock/latch startup and cadence, all actor and row effects, controls and 38 serial VICE cases passed. Frozen ST-10 fails only 1409 <= 1106.)
- [x] T-308.5 Complete affected verification, independent reviews and the green local checkpoint. ✅ (completed: 2026-12-09 09:16; Build, typecheck, affected host tests and final directed wrap/read-order VICE passed. Independent findings resolved or measured as residuals. Green local checkpoint.)

**Verify**: `yarn build`, `yarn typecheck`, targeted Prettier, affected
compiler and integration checks, and serial VICE. Run actor publication,
sprite coordinate and pointer, guarded input, row/word-exit, startup,
cost-reversal and unchanged Room/reference witnesses. Match stock and
latch-444 startup captures, ordered effects and four-wait cadence on
the exact selected compiler image. Run frozen ST-10 in isolation.

## Compiled result

| Construction or public mode | Complete PRG | ZP / resident RAM / stack / scratch |
|---|---:|---|
| `size`, direct actor publication, ordinary placement | **1,409 B** | 10 / 1,488 / 6 / 0 B |
| Separately feasible saved-guard incumbent | 1,461 B | 10 / 1,542 / 6 / 0 B |
| `balanced`, `speed` | 1,589 B | 10 / 1,670 / 6 / 0 B |
| `none` | 2,335 B | 2 / 2,424 / 6 / 0 B |

ACME assembled the public `size` output, SHA-256
`959aa65ee3ccf36268d0861b6be61ca1a6f017858b510cd7bf371ed25cc07d36`,
for `:held-raw-rows:saved-input-guards:direct-actor-publication`.
The 1,461 B incumbent separately reproduced its existing digest, and the
other three modes and the historical assembly twin retained their
exact bytes.

The 90 B publication body occupies `[$0BAA,$0C04)`. It loads column
at `$0D80`, feet at `$0D81`, and enemy column at `$0D82` before
the first VIC write. The enemy input uses the low byte of its original
private coordinate home. Phase at `$0D88` is read before each pointer
write. `BCC` at `$0BE9` targets `$0BED` on the same page:
127 nominal clocks with enemy high X clear, 128 with it set, through
`RTS`. Runtime includes VIC and interrupt costs beyond these counts.

Art occupies `[$0C80,$0D80)`, the 116 B frame update starts at
`$0C04`, globals occupy `[$0D80,$0D89)`, and the 58 B startup state
starts at `$0D89`. The body saves 53 B, and ordinary placement adds
one fill byte versus the incumbent. Final debug evidence links the
rule to all 45 placed body ranges and reports the original local values
unavailable, including the home now used for the enemy input.

Frozen isolated ST-10 (`a48c187…`) failed only at `1409 <= 1106`.
The remaining **303 B** reconcile
as 243 B of other application code and data, 21 B of drawing, 39 B of
entry accounting, and equal loaded fill. These differences are costs, not independent
saving estimates. T-304 stays open.

## Exact runtime and affected verification

The compiler image and the independently assembled saved-guard
incumbent matched stock and latch-444 startup: 122 timed captures and
nine initializer stores. Each replay matched 2,164 ordered effects,
including all 45 row stores; dummy-access mode also matched the 45
preceding NMOS reads. Eight groups of four accepted waits matched,
with the joystick read in the fourth accepted frame. Only frame 160
was missed in each replay; the same poll stayed active on both sides
of one traced stock IRQ spanning the entire line-251 read window.
The latch seed additionally entered the retained NMI at cycle 466
relative to SYS entry; the matching effect is evidence for that
specific seeded path. Exact public image trace SHA-256:

| Replay | SHA-256 |
|---|---|
| Stock | `8a5d684ff6ff45d5d7ce7f1446bdb2e9e7df6310bdbc9c99938edb6146913d71` |
| Latch 444 | `33089c11a52db2181be35f90f9e2b208e4c028b2561c4f82d28b9c5255d35ea6` |
| Row bus | `7e7fa15951a8c6d2c6dd2bcb47a1bab796e15d64b7a8024f73cc934ab69870b8` |

Build and typecheck passed. The compiler tests passed except for the
deliberate interior-transfer witness, which demonstrated the original
proof gap; all four proof cases and five saved-guard cases passed on the
corrected construction. The four-profile size frontier passed 27 cases.
The 55 affected integration and 33 fast import checks passed, and the
13 final directed integration cases include the seven independently
assembled entrants and public debugger evidence. The final serial
VICE gate passed 38 cases, including actor publication, intervening
phase changes, native row and live word-exit behavior, and equivalent
Room/reference journeys. The exact read-order witness also passed on
its final directed rerun. **VICE-verified / hardware-unverified**.

## Review dispositions

- The caller walk now refuses an inter-body transfer with live
  differences unless it is a counted `JSR`. The original walk could
  mistake an interior-block transfer for a call into its owning body.
  The synthetic bridge witness failed before the fix and passes after.
- Both placed carry paths and the exact device instruction sequence
  are checked. The public byte oracle also checks the independent
  pointer tail. A VICE stimulus outside the game's animation range
  forces first-pointer wrap: the two stores must contain `0,2`.
- The original 1,397 B build would swap the column and feet reads
  and reuse the animation value after the first pointer write. The
  semantic review found those premises unproved: no-hook cooperative
  programs do not require a stock NMINV predecessor. A retained
  handler may change a module byte between the source reads. The
  shipped candidate preserves every read in order and has no new
  vector, startup contract or storage request. Its regression changes
  phase between pointer writes and verifies the second read sees it.
  Nine additional prefix bytes would have to be removed to reach the
  prior `$0C00` art alignment while retaining these effects.
- Using two separate symbolic block operands would remove two local
  bytes and four nominal clocks from the pointer tail. A disposable
  ACME probe at the same locations stayed at 1,409 B. The later
  opportunity is to certify both placed selectors from the same
  immutable sheet; no read reuse is needed.
- Exact oracle review confirmed the seventh entrant and retained the
  six older assemblies and all reversal assertions. Only the two
  Room-coordinate shape cases now read the separately closed incumbent.

## Next measured opportunity

A disposable probe uses `LDX; INX/DEX; STX` for the two patrol updates
and three vertical player updates. Each preserves the original
ordinary byte read and write and saves two code bytes. Together they
reduce the prefix by ten bytes, enough to move art to `$0C00` with
one fill byte. ACME assembled **1,397 B**, SHA-256
`5c3cca9402de9e3c1775bd3d4c9ef0dd47fc1075a5a23e68ceece1f5baf65e7b`;
the fixed 28-update win passed in serial VICE. This is a separate
assembly result. The potential compiler change still needs to prove
the changed register and flag state at each continuation and close
both layouts. It does not depend on reordering any module reads.
