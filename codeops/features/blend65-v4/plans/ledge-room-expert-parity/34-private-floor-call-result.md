# Private `floorAt` call (AR-19): result

The unchanged public Ledge Room `size` build is **1,231 B**, down **16 B**
from the independently feasible **1,247 B** incumbent (`5e8a9a15`). The
qualified expert PRG is **1,106 B**; DEF-21 remains open at **125 B**.

## What changed

Both `movePlayer` callers passed `playerColumn` and `feet` to the same
private leaf through static parameter slots. They now call it directly;
`floorAt` reads those zero-page globals itself. The first call observes the
pre-movement column; the gravity call observes it after movement. This is
the as-if specialization an expert would use in assembly, C or Rust for
private, non-volatile values stable across the call.

The lowering requires a complete direct-call census, an ordinary private
leaf with no external effects, the same two resident globals in matching
argument windows, and no other references to either parameter slot. The
entry `LDA` replaces A, N and Z before any code can observe the difference
from skipping the loads. Both `JSR`s, the result in A and `RTS` remain.
The frame observer checks the symbolic replacement and remaps existing
proof positions before checking the final layout. The saved-input observer
still verifies the exact support call, comparison and branches.

Both old slots (`$02/$03`) stay reserved; their debug locations are
`notMaterialized`. The borrowed-byte multiset and the executed startup
capture sequence are unchanged. The change creates no new function
storage.

## Artifact and timing

Independent ACME 0.97 matches the public PRG exactly:
`a63a79ab24d91a921a8e80a24106e6ff399e3a804c60a4309a33e60c5d4ce207`.

| Cost | Incumbent → successor |
|---|---:|
| Complete PRG | 1,247 → 1,231 B |
| Code | 977 → 961 B |
| Load header, BASIC stub, sprite sheet, fill | 2 / 12 / 256 / 0 B each |
| Resident RAM | 1,322 → 1,306 B |
| Reserved zero page, generated stack, scratch | 10 / 6 / 0 B each |

`floorAt` stays at `$09DC` and 19 B. Each executed call saves 12 nominal
cycles; the module reads have the same addressing cost as the replaced
parameter reads. The sheet stays at `$0A80`. Two taken `moveEnemy` branches
now cross a page (`$0BF9 → $0C07` and `$0C0E → $0BF5`), one cycle each.
An airborne update can skip both floor calls, so those penalties are real
local regressions (MC-001, tracked by [#247](https://github.com/blendsdk/blend65/issues/247)).
An equal-size ACME probe (`841835a27c79…`) swaps adjacent `moveEnemy` and
`publishActors` bodies. It removes all three taken crossings in `moveEnemy`
and introduces none in `publishActors`; both orders keep zero fill. The
probe is recorded on #247 for the placement tie-break.
The frame poll is unchanged. The exact physical-frame cadence for this hash
is **Unknown**; TP-001 remains an obligation at final parity closeout.

## Evidence

| Check | Result |
|---|---|
| Independent public spec witness `test/rd06/private-floor-call-size.spec.test.ts` (`74e7aafc…`) | RED before any implementation at `1247 < 1247`, GREEN at 1,231 B |
| Build and typecheck | `yarn -s build`, `yarn -s typecheck` pass |
| Directed compiler | 31/31 across private arguments, call-first and resident observer; 11/11 private-argument controls after tightening the callee read shape |
| Mutations | 6/6 before tightening in a disposable copy: different arguments, escaped startup address, effectful callee, observable entry status, extra home read and async root |
| Directed host | 6/6: independent ACME cost reversal, both frame-evidence files, new size witness and resident witness |
| Example matrix | 31/32 primary artifacts byte-identical across eight examples and four modes; only Ledge Room `size` differs |
| Serial VICE 3.10 | 42/42 across the fixed playthrough, expert-equivalent replay, sprite publication/wrap, ordered fill, guard delivery/snapshot and zero-page Room. After tightening, build, typecheck, ACME and the directed 28-update size win pass again with the same hash. VICE-verified / hardware-unverified |
| Unchanged ST-10 | Fails solely at `1231 <= 1106` in isolation; witness, expert assembly, source and manifest pins pass |
| Standing oracle authority (AR-10) | One cost-fixture entrant; cost reversal keeps the 1,247 B entrant and selects the new winner; only the winner IDs change in actor wrap and both frame-evidence tests |

These are impact-based gates for the resident-dependent `size` branch. The
complete host and VICE suites were not rerun for this bounded change.

## Reviews

| Lens | Disposition |
|---|---|
| Design challenge | Retain both reservations and mark them `notMaterialized`; compare both final homes and check them for surviving symbolic references. |
| Correctness | RV-001: the first version could rewrite a duplicate parameter read. Tightened to exactly one entry `LDA` of the first parameter and one `CMP` of the second; the duplicate-read control passes and the auditor's recheck has no findings. Oracle edits checked separately against AR-10. |
| SFA/ABI | No findings. Direct entry, aliasing, stack and flag equivalence, unchanged borrowing and debug locations verified within the selected scope. |
| Platform | No new findings. Layout and ordered device duties hold; TP-001 remains open for measured cadence. |
| Machine code | Local argument delivery matches expert practice. MC-001 records both new taken page penalties and the adjacent-body trial for #247. |

Spec 4.0; active expert 2.0.4, immutable content
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`.
Context: PAL `c64-pal-prg-kernal-6581`, NMOS 6510, stock KERNAL
901227-03, ACME 0.97 and VICE 3.10.
