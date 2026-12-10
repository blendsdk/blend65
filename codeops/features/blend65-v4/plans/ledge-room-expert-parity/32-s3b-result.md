# Zero-page residents (S3b)

The unchanged public Ledge Room `size` build is **1,247 B**, down **33 B**
from the 1,280 B publication-reads incumbent (`35d928d8`). The independently
qualified expert PRG is **1,106 B**. DEF-21 remains open at **141 B**; the
frozen ST-10 fails only at `1247 <= 1106`.

## What changed

The size chain gains one entrant after the publication-reads trial,
`…:held-value-forms:zero-page-residents`. It moves the four hottest module
bytes into borrowed zero-page bytes whose function homes the lowering no
longer uses, and addresses them there (AR-17, plan [31](31-s3b-plan.md)).

| Byte | Resident | Released home |
|---|---|---|
| `$06` | `playerColumn` | `movePlayer` local `right` (the saved-guard rewrite tests it directly) |
| `$07` | `feet` | `movePlayer` local `fire` (held in a register) |
| `$09` | `enemyColumn` | `playFrame` stage `sample` (delivered directly) |
| `$0B` | `jumpSteps` | `main` local `remaining` (held in Y) |

The startup borrowed set and capture sequence are unchanged: `$02–$0B`
borrowed, `$03…$0B` captured before the initializer stores. Zero page stays
at 10 B. Startup initializer stores stay `STA abs`; that gap is #251.

| Part | Owner |
|---|---|
| Release predicate: one-byte private main-line local, never accessed, removal recorded (`unmaterializedHomes`, or a guard flag of a selected saved-input rewrite) | `storage/released-homes.ts` |
| Projection releases only a resident's admitted homes | `storage/selection.ts` |
| Residents leave the SFA window at reservation | `services/zero-page-globals.ts` |
| Resident data objects become zero-page data at a fixed address | `machine/lower.ts` |
| Last lowering link: whole-byte absolute accesses to residents become zero-page | `machine/zero-page-residents.ts` |
| Choice: released borrowed bytes in the lent window; plain zero-filled BSS globals ranked by access count; only when restore is unreachable and no asynchronous writer exists | `services/size-zero-page-residents.ts` |
| Residents observer, and acceptance of released homes in the saved-input and frame-delivery observers | `services/size-observer-zero-page-residents.ts` and the two observers |
| Frame mirror and publication rebuild apply the same link | `services/size-frame-delivery.ts`, `services/size-observer-actor-publication.ts` |
| Borrowed-byte comparison by sorted copy (D2) | `services/size-selection.ts` |
| Released homes keep `notMaterialized` debug symbols with no location | `services/evidence-records.ts` |

## Selected artifact

SHA-256 `5aba119d58c38efea4c6c981b2871bdbc5b18d333129e88a692ac22a6f5d7904`.
The cost-reversal test assembles the new entrant independently with ACME and
it equals the public PRG. The 1,280 B winner stays feasible as a strict
incumbent (AR-10). Of the 32 example/mode artifacts, only Room `size` changed.

## Timing

A static comparison of the two closed final layouts shows:

- **Same shape.** Every function keeps its blocks, opcodes and terminators. Exactly 33 operands change from absolute to zero-page (−1 B, −1 cycle each).
- **One new branch crossing.** The incumbent has no page-crossing branch. The winner has one: `moveEnemy`'s first `BNE` (`$BF6 → $C18`), +1 cycle when taken. Its target block runs `INC`/`LDA enemyColumn` in zero page, so that path still saves 2 cycles.

No nominal path is slower than in the incumbent. The frame loop and its four
counted waits are unchanged. A stock-IRQ-covered miss may move to another
frame (AR-7 permits it), but a non-IRQ miss would need a slower path. This is a
`size` build and makes no speed claim.

## Verification

| Check | Result |
|---|---|
| Implementation-blind witness `test/rd06/zero-page-residents-size.spec.test.ts` (SHA `e6ea8349…`) | RED at 1,280 B with the residents step disabled; GREEN at 1,247 B. Written after the implementation, by the independent spec author, from the requirement only |
| Impl tests | 23: release predicate 7, link and pairing 5, chooser and observer 11 (refusal controls: still-certified home, covering home, misplaced resident, reachable restore, unrecorded release, constant alias, a released home the lowered program still names) |
| Mutations | 28/28 caught by behavior: 19 package-level, 9 through the witness or evidence tests |
| Serial VICE, Room | 8 files, 42/42: expert-equivalent reference, `ledge-room-vice`, actor publication and wrap, ordered screen fill, player guard delivery and snapshot, zero-page Room. VICE-verified / hardware-unverified |
| Frozen ST-10 | fails only at `1247 <= 1106` |
| Pins moved | winner selectors in the cost-reversal, frame-evidence and actor-wrap tests, plus one cost-fixture entrant (AR-10); actor-wrap body length 78 → 75 (AR-22) |
| Host gate (`yarn test`) | 7/7 workspace tasks (compiler 305 files, 4,871 tests); root 369 files, 6,828 tests |

## Reviews

| Reviewer | Verdict | Findings and disposition |
|---|---|---|
| Correctness | changes requested | RV-001 (minor): the chooser and the observer scanned bound instructions, where storage operands no longer name their request. Fixed: both read the symbolic lowering, and a control with a released home still named was added (its mutation is caught). RV-002 (minor): the test helper returned an untyped object. Fixed: typed, and the casts became annotations. RV-003 (minor): docs added. Spec-first order was not met; recorded above. |
| SFA/ABI | bounded safety passes | SFA-1 is the same issue as RV-001, fixed. Overlays, ABI backing, final closure, lifetimes, domains and borrowing are closed. |
| Target platform | verified partial | TP-001: exact-artifact AR-7 cadence. The static comparison above meets the standard T-316 was accepted on, so no path regresses, but exact cadence stays **Unknown**. The auditor gave a counterexample: an IRQ that releases the CPU just before line 251 ends can cause a miss AR-7 does not excuse, without any slower path. That is phase-dependent and not observed. Moved to the T-304 closeout as an obligation: a bounded native-monitor cadence replay of the final artifact (unwrapped clocks and raster phase for accepting `$D012` reads, `$DC00` samples and stock IRQ entry/exit, across both enemy directions and a near-line-251 IRQ phase, calibrated against a known span). Residency in borrowed bytes, stock IRQ and returning NMI, STOP+RESTORE, startup and the D5 guards have no findings. |
| Machine code | verified partial | No selection defect. MC-001: the four `STA abs` initializer stores (4 B, 4 cycles), tracked in #251. |

## Deferrals and issues

- **#252:** programs that return to BASIC. Promotion there needs a handback observer, a returning VICE canary, and interrupt and STOP+RESTORE probes.
- **#251:** zero-page initializer stores; about −4 code bytes now that the Room has residents.
- **#249:** source `zeropage` globals stay open; see [29](29-zero-page-seams-result.md).
