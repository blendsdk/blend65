# Task T-305: Comparison-tailed Boolean returns

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Implements**: blend65-v4/T-305
> **Progress**: 5/5 tasks (100%)
> **Reasoning**: xhigh — source short circuit, returned bytes and closed size

## Objective

Carry the measured [T-304 predicate repair](../ledge-room-expert-parity/14-phase-7-parity-boundary.md#matched-predicate-measurements)
into an unchanged public Ledge Room build below 1,626 bytes. The user authorized
proceeding with this packet. The 1,106-byte parity target remains T-304's gate.

## Smallest viable design

Use the existing checked short-circuit blocks and branch lowering for a direct
mainline Boolean return whose selected `&&` tail is a comparison. The guard is
used only for truth; a selected raw Boolean tail must retain its exact byte.
Match the actual incoming edges and uses before bypassing a merge. Preserve
source operand order, number of evaluations, observable memory and device
effects, and the existing A return convention. Keep ordinary lowering for
unsupported or asynchronously observable shapes.

Keep the checked source and canonical reference identical. Reuse the existing
per-function scheduling/branch and storage closure path for one optional
optimized competitor after the ordinary recipes. Keep the separately
selectable optimized incumbent, refuse unsupported proof/capacity without
hiding terminal failures, and use existing four-mode cost policies. If the
bounded candidate cannot qualify a complete public win, record the blocker
before adding a wider mechanism. Keep the unchanged example, frozen spec and
existing oracles, and canonical `none` bytes.

## Tasks

- [x] T-305.1 Freeze independent expert-byte and native exact-result/effect oracles; establish the positive output RED and the present behavior controls. ✅ (completed: 2026-12-08 00:33; Frozen independent specs dacc2401… and be6a624d…: both successful size builds fail only 62 B versus expert 25 B. Native runs all 12 exact behavior rows, including raw tail, stack, ordered reads and I/D.)
- [x] T-305.2 Close the bounded comparison-return candidate before SFA and final layout. Retain the incumbent, prove the exact return values and effects, and publish only a validated winner. ✅ (completed: 2026-12-08 00:59; Ordinary and packed comparison-tail recipes close against the unchanged checked source. Final operand/routing and startup proofs, exact-byte VICE cases, classified refusals and terminal stale-authority mutation pass; specialist major findings cleared.)
- [x] T-305.3 Verify the exact selected public Room identity, resource/layout costs, all four modes, ordered effects, captures, cadence and serial native paths. Recheck raw-tail and classified-refusal controls. ✅ (completed: 2026-12-08 00:53; Exact public 1,589 B in size/balanced/speed; none 2,335 B and 1,626 B optimized entrant retained. ACME and serial stock/latch VICE match startup, ordered effects and cadence; raw tail, source-status fallback and device refusal checked.)
- [x] T-305.4 Run the unchanged isolated ST-10, reconcile the remaining gap and record any measured stop. ✅ (completed: 2026-12-08 00:45; Frozen isolated ST-10 fails only 1,589 B vs 1,106 B. Remaining 483 B reconciled; exact old cost-reversal oracle still blocks the checkpoint.)
- [x] T-305.5 Complete affected verification and independent correctness, semantics, machine, ABI and platform review before a local checkpoint. ✅ (completed: 2026-12-08 08:41; AR-P1 exact oracle and independent review clear. Build/typecheck, 2496 compiler (2 existing skips), 72 integration, 45 import-boundary, and 80 serial VICE tests passed.)

**Verify**: `yarn build`, `yarn typecheck`, targeted Prettier, and the affected
`yarn test:changed` compiler/integration/serial VICE checkpoint. Include the
new public output and VICE specs, existing returned predicate, Boolean return
and raw-boundary controls, the all-mode Room and expert replay, and the
placement/ordered-fill controls from T-304. Use the approved direct partition
if the selector cannot produce that bounded slice. Re-run the unchanged
ST-10 only in the isolated proof tree while the ceiling is not met.

## Candidate measurements

| Mode | Complete PRG | SHA-256 |
|---|---:|---|
| `size`, `balanced`, `speed` | 1,589 B | `cc599d2cab102975d92eb79613131a08ad98b28e47e7c3db210a40967f2c5ccc` |
| `none` | 2,335 B | `c89bd57c89eb43cb30837f80af589b4455280ed42ebb546b0903742ef7f32327` |

ACME 0.97 independently reproduced the selected public image. The ordinary
comparison-tail placement is 1,601 B; reusing the existing suffix placement
closes at 1,589 B. The 1,626 B optimized incumbent remains feasible in the
public decision. `playFrame` is 116 B, down from 153 B, and all 37 bytes carry
through to the complete file. The 12 loaded fill bytes, other functions, and
sprite sheet at `[$0CC0,$0DC0)` retain their sizes. The load interval is
`[$0801,$0E34)`, with nine globals at `[$0E34,$0E3D)`, the 58 B snapshot at
`[$0E3D,$0E77)`, and function RAM at `[$0E77,$0E7D)`. The two merge homes no
longer exist. Selected ZP / resident RAM / stack / scratch are
**10 / 1,670 / 6 / 0 B**. Whole-program timing remains unknown.

The exact entry retains 149 instructions (410 B) and the same PCs. The only
changed operands are 58 snapshot and nine global-store relocations. In paired
PAL VICE 3.10 runs with identical incoming sprite-pointer bytes, stock and
latch-444 each match 122 timed captures, nine initializer stores, 2,164
ordered effects, and eight groups of four accepted waits. The joystick read
is in each fourth accepted frame. Only frame 160 is missed in each replay:
one stock IRQ covers the full window (cycles 3,160,773–3,160,836), with the
same `$09DA` polling site active before and after. The initial unseeded
latch-444 runs differed in the incoming byte at `$07F9` before the program
captured it; both captured and saved their actual incoming value at the
same clocks. The matched captures use equal entry inputs. Runtime evidence is
**VICE-verified / hardware-unverified**.

| Seed | 1,626 B trace SHA-256 | 1,589 B trace SHA-256 |
|---|---|---|
| Stock | `166580aa257390fe50cc4c476524930868a06c45fa7cfa5e5d56d9e996ac9fa7` | `ff4e548c40938ade5f27daafaec30684d64f5c380c08d64d6b32de565c8eb6ec` |
| Latch 444 | `ce8965962ad4cbf68a006de1d43e353915b6bcfe74a951cc30f7e73240ee1951` | `a7625ab1b552bde1682b03efd676f6eb7fdd204190a89db7debeb4d2e147e89e` |

Isolated ST-10 retains SHA-256
`a48c18737ccfe1594beed70215c9eaa03f2d8ab3a15f20e72949b42cd2fc9c4c`.
The only failure is `expected 1589 to be less than or equal to 1106`. The
**483 B** remaining comprise 356 B of other application code and tables,
79 B of drawing, 39 B of entry accounting, and 9 B of loaded fill. These
category differences are not individually removable byte budgets.

## Verification and review

- Both independent comparison-return specs pass. The native run covers 12
  paths for the guard, ordered comparison loads, raw `$80`/`$FF` forwards,
  stack and I/D. The host oracle SHA-256 remains
  `dacc240140fcc11adbaa545dd8d8672fae4a1c1c06926ab5f7c78bd8b3892122`.
  The native oracle SHA-256 is
  `bafddb572bf056fc16aaed4db409361f8e34e9538d83951404237533f8712885`
  after its independent author changed only the mode dispatch to a named load.
- The final observer binds the placed guard and comparison loads to their
  exact source operands, checks their branch polarity, and verifies both
  literal return arms. Inverting the guard, loading the wrong guard address,
  or loading X in place of A each leaves the canonical-exit certificate
  intact but fails the new proof. A stale-source mutation is terminal.
  Wider or differently shaped comparisons keep ordinary lowering unless
  the final proof can establish their form.
- The derivative inherits the dead-restore choice only when both layouts
  prove normal restoration unreachable and preserve the closed startup entry,
  borrowed ZP and initializer stores. A called initializer refuses that
  composition. Both placement trials must strictly beat the same incumbent
  before their costs reach the usual mode selector.
- After AR-P1, build, typecheck and targeted formatting passed. The selector
  treated the changed test-support fixture as an unknown shared path. Its
  only importer is the cost-reversal test, so the plan's direct partition ran
  the two affected compiler directories and named public, boundary and VICE
  files. Machine/services passed 2,496 tests with two existing skips;
  integration passed 72 (including the revised cost reversal); package and
  editor import boundaries passed 45. All 80 serial VICE cases passed,
  including the four-mode Room playthrough, independent expert replay,
  ordered screen fill and the new exact return/effect witness.
- Machine review identified an equal-byte timing opportunity: the false guard
  could enter at the final `RTS` with A already zero, saving two nominal cycles
  on that path. The current task is gated on complete PRG bytes; that timing
  alternative would need its own route and placed-branch check.

## Oracle decision

**AR-P1 (runtime, resolved):** The user approved proceeding in response to
the exact test-change recommendation. Authority covers the public-winner
assertions and one additional independently assembled contender in
`packages/compiler/test-support/sprite-suffix-cost-fixture.ts`.

[`vic-sprite-cost-reversal.impl.test.ts`](../../../../../test/rd05/vic-sprite-cost-reversal.impl.test.ts)
previously required the public file and selected candidate to be the 1,626 B
incumbent. The revised test passes with the fourth recipe independently closed
and assembled by ACME. It checks exact bytes and selected ID, requires a strict
saving against the incumbent, and retains the original three closure recipes,
six reversal inequalities and three cost-entrant checks. Independent scope
review found no changes outside that authority.

## Next parity measurement

The two unchanged drawing loops write `$0720–$0747` (ground) and
`$06B3–$06B7` (ledge), both with tile 160. The checked body ranges are
0–39 and 11–15, with word exit values 40 and 16. The existing final shape
uses 82 B for the pair; the qualified expert uses 20 B. The room's closed
1,589 B image keeps 12 B of fill before art at `$0CC0`. With the same suffix
boundary, the protected prefix would need to shrink by 52 B to fit before
the previous 64-byte alignment at `$0C80`.

ACME assembled the two row loops with independent X setup at 24 B, four
bytes above the expert's shared counter and tile load. This is a local
58 B target with the same 45 stores; it does not establish a compiler
or complete-PRG win. The source fixtures with observed word exits still
require 40 and 16.

The unchanged source has two admitted raw row address facts, but neither
qualifies for the default held-counter inventory. Its selector caps the
bound at eight and excludes outside accesses. Disposable `x-first` and
`mixed` composition trials were also refused by the screen-fill observer's
`original` policy guard. A disposable byte-typed counter selected the
2,375 B canonical image, so it did not reach a smaller whole image.
The existing recipes establish no new win. The next packet would have to
prove register-held row induction separately from the screen fill and show
a smaller complete PRG while retaining both word-exit controls.
