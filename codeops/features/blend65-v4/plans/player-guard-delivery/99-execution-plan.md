# Task T-307: Deliver player guards from the saved input and call result

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Implements**: blend65-v4/T-307
> **Progress**: 5/5 tasks (100%)
> **Reasoning**: xhigh — protected startup, caller snapshots, exact branches and physical placement

## Objective

Reduce the unchanged public Ledge Room `size` PRG below 1,525 B. The
[matched assembly measurement](../ledge-room-expert-parity/15-player-guard-measurement.md)
reached 1,461 B and provides a target, not a required exact compiler
encoding. T-304 owns the frozen 1,106 B ceiling.

## Smallest viable design

Offer one optional `size` derivative of the actual held-row winner.
Lower the mutually exclusive branch-only direction tests from the
same saved by-value byte and preserve the original left/right limits
and effects. The capability input is pure; do not repeat or move the
hardware sample. Preserve the fire value and later fall comparison.

Keep the original pre-movement capture, exact evaluated arguments,
storage, and call. Deliver the returned byte in A directly to the
equality with the caller's captured byte, and materialize the ordinary
canonical 0/1 support result. Use existing scoped emission, scalar ABI,
SFA lifetime closure and final branch/effect checking. The new proof
binds both guards and the exact comparison to the checked source and
placed machine code. A value consumer of a direction result, unknown
alias or status observation, an unproved continuation, or an
incomparable layout keeps the incumbent; genuine terminal errors
publish no generation.

Close ordinary placement and the existing sprite suffix alternative.
The 60 B local probe saving clears the 58 B protected-prefix threshold
with only 2 B of margin. Select only on a strict complete-file win;
preserve the exact 1,525 B entrant, byte-identical `none`, and existing
`balanced`/`speed` selections. If closure needs a new cross-call or
global scheduling mechanism, stop under the existing redesign gate.

## Oracle authority

**AR-P1 (resolved):** The user approved appending one independently
assembled contender to
`packages/compiler/test-support/sprite-suffix-cost-fixture.ts`, and
changing only the public-winner assertions and entrant list in
`test/rd05/vic-sprite-cost-reversal.impl.test.ts`. Require a strict
saving over 1,525 B and exact new bytes and ID. Retain the five existing
contenders, all reversal and feasibility assertions, and all other
oracles, including ST-10.

## Tasks

- [x] T-307.1 Measure complete-file composition and independently challenge the smallest seam.
- [x] T-307.2 Independently author the output and behavioral oracles; confirm meaningful RED before implementation. Cover both directions, neither/both, held fire, and support captured before movement and before an effectful call. ✅ (completed: 2026-12-08 21:15; Implementation-blind size spec (6c125898…) built and failed only at 1,525 < 1,525. Two independent behavioral VICE tests passed on the unchanged checkpoint.)
- [x] T-307.3 Close the bounded compiler trial, prove both physical layouts and preserve refusals and terminal behavior. ✅ (completed: 2026-12-08 21:24; Ordinary 1473 B and suffix 1461 B close with same source, incumbent, startup, SFA and final physical observers. Caller-only local ownership, stale evidence, wrong mask and wrong snapshot are distinguished.)
- [x] T-307.4 Independently reproduce the winner with ACME; verify matched serial VICE startup, cadence, effects and controls; rerun frozen ST-10. ✅ (completed: 2026-12-08 21:24; Exact public 2f6cd0f4… independently assembled and matched stock/latch startup, effects and cadence. Controls and other modes verified. Frozen ST-10 fails only 1461 <= 1106.)
- [x] T-307.5 Complete affected verification and independent correctness, semantics, machine, ABI and platform review before a local checkpoint. ✅ (completed: 2026-12-08 21:29; Affected build, typecheck, compiler, ACME and serial VICE passed. Independent findings resolved or tracked; final debug follow-up clear and all public PRGs byte-identical to their verified images.)

**Verify**: `yarn build`, `yarn typecheck`, targeted Prettier, affected
compiler and integration checks, and serial VICE. Run the new guard
oracles, row and word-exit witnesses, input and comparison-tail
controls, published cost reversal, and matched public and expert Room
journeys. Keep the frozen parity test isolated.

## Compiled result

| Construction or public mode | Complete PRG | ZP / resident RAM / stack / scratch |
|---|---:|---|
| `size`, saved guards with the existing sprite suffix placement | **1,461 B** | 10 / 1,542 / 6 / 0 B |
| Saved guards, ordinary placement | 1,473 B | 10 / 1,554 / 6 / 0 B |
| Retained held-row entrant | 1,525 B | 10 / 1,606 / 6 / 0 B |
| `balanced`, `speed` | 1,589 B | 10 / 1,670 / 6 / 0 B |
| `none` | 2,335 B | 2 / 2,424 / 6 / 0 B |

ACME reproduced the public `size` SHA-256
`2f6cd0f4951c06ab25233d1843c7262a27c2629f38563135976b0b0b7abeec69`
for `:held-raw-rows:saved-input-guards:sprite-before-suffix`. This is
a different encoding from the hand probe: the emitted Boolean store
stays at the original join, after any call. The other modes retained
their exact bytes. `movePlayer` occupies `[$0AA9,$0B5E)`, 181 B.
`CMP` at `$0AC1` reads the caller snapshot at `$0DF8`, stored before
the original parameter stores to `$02`/`$03` and `JSR $09EB`. The
left-guard rejection branch at `$0AE2` crosses into page `$0B` when
taken, so it costs four nominal cycles on that edge.

The 60 B code saving and four fewer fill bytes move art from `$0C80`
to `$0C40`. The loaded interval is `[$0801,$0DB4)`, the 116 B suffix
starts at `$0D40`, globals occupy `[$0DB4,$0DBD)`, and private startup
state occupies `[$0DBD,$0DF7)`. The 256 B art and separate 769 B
historical twin are unchanged. Whole-program timing is unknown.

Exact public serial VICE ran against the incumbent in stock and
latch-444 seeds. Both matched 122 timed captures, nine initializer
stores, 2,164 effects including all 45 row stores, and eight groups
of four accepted waits. The single missed frame (160) had full line-251
coverage by the traced stock IRQ with the same poll on both sides.
The public image's trace SHA-256 values were:

- Stock: `5e88760196f3a67484040b6038991a6ecd89df885235f9187e9821454b5dee12`
- Latch 444: `069372399117afd253c2c22af7f36e9e05d229d5174e8d5d41fd8060439b7959`

A second stock pair enabled VICE's dummy-access tracing. Both images
showed the same 90 row bus events: one indexed dummy read followed by
one `$A0` store at each of the 40 ground and five ledge addresses.
The store instructions at `$0A64` and `$0A70` are byte-identical.
The compiler trace SHA-256 was
`efc827c17c1df30bbf90e257c202e29178605d9e0ba606532afc7fc8dc94384e`.
The separate live-word controls still observe the exits 40 and 16.

The independent Room journey checks support before leaving the
ledge, simultaneous direction inputs, and held fire. A separate public
implementation witness requires selection of the new recipe and makes
the helper set `feet` to 18 while returning the passed-in 20. The
fresh-fire step reaches 17, distinguishing the caller snapshot from
reloading the modified global after the call. **VICE-verified /
hardware-unverified** on the exact artifact.

## Review dispositions and remaining parity

- Correctness, semantics, storage and platform reviewers identified the
  same missing local-ownership guard. The selector now verifies each
  erased binding's declaration belongs to this function, rejects formals,
  and independently requires two certified private byte homes. The
  cross-function module Boolean regression keeps ordinary lowering.
- The final observer rejects a wrong captured address, the wrong mask,
  an unproved incoming edge or machine state, and foreign source
  evidence. The debug output identifies the removed direction homes as
  unavailable. It advertises the caller capture, support and fire byte
  homes only after their stores.
- Machine review found a local one-byte fire-materialization opportunity.
  The current zero-page form is 14 B and 16 nominal cycles; a short
  branch with `CLV` can preserve the exact byte and cost 13 B at this
  site. That byte would become fill at the current alignment. The
  local debt remains with DEF-21.
- Exact AR-P1 review confirmed the sixth independently assembled
  contender and preserved all five incumbents and their checks.

Frozen isolated ST-10 (SHA-256
`a48c18737ccfe1594beed70215c9eaa03f2d8ab3a15f20e72949b42cd2fc9c4c`)
failed only on `1461 <= 1106`. The remaining **355 B** are 296 B of
other application code and tables, 21 B of drawing, 39 B of entry
accounting, and a one-byte advantage in loaded fill. These are
reconciled costs, not independent saving estimates. T-304 stays open.

The next measured comparison should start at `publishActors`.
ACME places its generated body at `[$0BAA,$0C39)` (143 B), versus
64 B for the reference's `publish_actors` (`[$0C11,$0C51)`), which
starts with player column and patrol phase in registers. Those are
different input contracts. Price the two coordinate deliveries against
matched byte sources and the same ninth-bit read/write order before
turning the difference into a compiler candidate. The existing prefix
now needs a 62 B reduction to reach the next earlier art alignment.

The affected integration gate ran 57 cases, including all six
independently assembled cost entrants. The import-boundary gate ran
45 checks, including 12 in the integration tier. The serial root
VICE gate ran 38 cases, followed by the selected effectful-call
witness. After the debug-only change, the four directed public
integration tests and all five guard implementation tests passed;
every PRG built to the identical pre-debug digest in its mode.
The affected compiler run passed 3,025 cases with two existing skips;
the separately run four-profile size frontier passed 27 cases.
Targeted formatting passed for the implementation and roadmap. Prettier
would wrap one line in the independent size oracle; the verified RED/GREEN
file was preserved byte-for-byte (`6c125898…`).
