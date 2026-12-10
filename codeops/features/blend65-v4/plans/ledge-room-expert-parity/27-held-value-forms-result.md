# S4a: held-value forms

The unchanged public Ledge Room `size` build is **1,292 B**, down **5 B**
from the 1,297 B `bbc99e0c` incumbent. The independently qualified expert PRG
is **1,106 B**. T-304 stays at **36/37**; the frozen ST-10 fails only at
`1292 <= 1106`. DEF-21 remains open at **186 B**.

## What changed

One recipe link after the call-first comparisons uses values the machine
already holds. Each form is proved per block, and a site whose proof fails is
left as it was:

| Form | Site | Before | After | Bytes |
|---|---|---|---|---:|
| Compare against the held operand | `floorAt` upper bound | `LDA #$0F; CMP column; BCC ground` | `CMP #$10; BCS ground` | −2 |
| Repeated store constant in a free index register | `playFrame` token pickup | `LDA #1; STA hasToken; … LDA #1; STA notePlaying` | `LDX #1; STX hasToken; … STX notePlaying` | −2 |

The comparison's block has exactly one predecessor, which loads the same
parameter home into A and then runs only instructions that cannot change A or
write memory. `CMP #k+1` sets carry exactly when `CMP` against `k` clears it,
so the branch flips; A, N, Z and C may differ at both successors, which is
proved through `floorAt`'s return into both callers. For the constant, X is
untouched from the first store to the end of the block, `LDX` sets N and Z as
`LDA` did, and the differences in A, N and Z after the dropped load and in X
after the block are proved unread. Code falls by 4 B and the minimum fill from
1 B to 0.

New candidate:
`…:call-first-comparisons:held-value-forms:sprite-between-bodies`. The 1,297 B
S2 winner stays feasible and pinned as an incumbent.

## Selected artifact

The cost fixture reassembles every incumbent from the current compiler, and
ACME 0.97 reproduces the public image byte for byte: SHA-256
`21c917e8e486c0e7cf1593d9724371aa3b1d40d9f6c4edce5ea6e5712be8989d`. Against
the S2 listing from the same fixture, the startup stream is identical with
operands normalized (155 lines), so the matched-entry and latch-444 NMI
behavior, which run only startup code, are unchanged. The rest of the diff is
the two sites, the bodies re-placed around the sheet (now at `$0A80`, sprite
block `$2A`) and the removed 1 B fill. `none` 2,335 B `c89bd57c…`,
`balanced` and `speed` 1,589 B `cc599d2c…` are byte-identical, as is every
other example's `size` build. Zero page, resident RAM, generated stack and
scratch are **10 / 1,371 / 6 / 0 B**; resident RAM falls by the 5 B the
image lost.

## Timing

The platform audit compared every conditional branch with S2. Raster polling
is unchanged (9 cycles taken, 8 on exit) and the four-wait loop keeps its
cost. `drawRoom` saves 996 cycles because its row back-edges no longer cross
a page, `floorAt` saves 3 cycles per call at column 11 or more, the token
pickup 2 and the enemy's rightward paths 1–2. Two branches of `playFrame`'s
final completion test now cross a page, so some frames cost one nominal cycle
more (no token, or column not 29). This is a `size` build; no universal speed
improvement is claimed.

## Exact runtime

Serial VICE 3.10 public suites on the exact image: 41/41, including the
fixed win replay (largest raster span 10 lines), actor publication and its
pointer-wrap control, the ordered screen fill and the changing-helper
snapshot control. The ordered device, capture and screen differential and
the frame-boundary value check passed on the [S4a hand probe](26-s4-probes.md),
which contains both forms. The status is **VICE-verified /
hardware-unverified**.

## Verification and approvals

An implementation-blind specification witness,
[`held-value-forms-size.spec.test.ts`](../../../../../test/rd06/held-value-forms-size.spec.test.ts)
(SHA-256 `5ba6517f9fb26821261711dd291bb2e9c82dd9cfbdc32a08b497b3ae882146b3`),
was RED at 1,297 B and passes now. Implementation tests cover both forms, the
branch for every held byte against seven constants, and refusals: no next
constant, A replaced or memory written after the load, a different home, a
second way into the block, a caller reading the flipped carry, no free index
register, a later read of A, a call between or after the stores, and a
successor reading the register. Each proof was mutation-checked.

Under the standing authority (AR-10) the cost fixture gains one entrant; the
cost reversal keeps the 1,297 B winner as a strict incumbent and moves its
selected ID; the actor wrap and both frame evidence selectors accept the new
winner.

The correctness review found that the shared-constant scan could not see a
callee's register use, because a call lists only stack effects. No Room site
had a call there, but the form now refuses any call or transfer between its
first load and the block end, with two refusal tests (RV-003).

Independent reviews: the correctness review and the SFA/ABI audit closed
RV-003/SF-002 on recheck and found no other issue; the SFA/ABI audit confirmed
the changed carry at `floorAt`'s return is killed by both callers and that the
proof covers every counted caller. The platform audit found no issue. The
emitted-code audit found no issue in either form, confirmed 1,292 B with
minimum fill, re-ranked the 186 B gap (now in the design) and noted that an
equivalent body order removes the two new page crossings at the same size
(MC-005, tracked on #247).

**Task verify:** `yarn build`, `yarn typecheck`, targeted Prettier; 19
directed compiler files (180 cases); the 18-file Room integration set (80);
serial public VICE suites 41/41 on the exact image; the complete host
checkpoint `yarn test` once on the final tree (7/7 workspace tasks, compiler
298 files, 4,812 passed; root host tier 367 files, 6,826 tests); every other
example's `size` bytes unchanged; frozen ST-10 once in isolation, failing only
at `1292 <= 1106`.

Authority: frozen Specification 4.0; AR-10, AR-11, AR-13, AR-14; expert 2.0.4
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`; PAL 6510/6569/6581, VIC bank 0,
CIA model 0, KERNAL 901227-03, ACME 0.97, VICE 3.10.

## Not in this cut

The [S4 spike](26-s4-probes.md) found that the remaining local forms each need
their own observer acceptance. The fallthrough of `main` into `finishRoom`
needs two: the caller-state walk must follow a continuation into a body that
never returns, and block layout emits `main`'s dead call continuation after
the jump, so layout does not see the jump as the body's last transfer. These,
the two proved-flag jumps (saved-input observer), the raster poll and the
drawing reload are recorded on #248.
