# Actor publication reads

The unchanged public Ledge Room `size` build is **1,280 B**, down **12 B**
from the 1,292 B S4a incumbent (`5a98579c`). The independently qualified
expert PRG is **1,106 B**. T-304 stays at **36/37**; the frozen ST-10 fails
only at `1280 <= 1106`. DEF-21 remains open at **174 B**.

## What changed

The fixed actor-publication body gains a second form. The source-order form
holds `playerColumn` in X, parks `enemyColumn` in its private home before the
first VIC store and reads `animationFrame` again for the second pointer. The
direct-read form reads each plain input where it is used and forms the second
pointer from the first (AR-13, AR-18, AR-21):

| Form | Before | After | Bytes |
|---|---|---|---:|
| Read `enemyColumn` where the enemy X is formed | `LDA enemyColumn; STA home; …; LDA home` | `LDA enemyColumn` | −6 |
| Read `playerColumn` where the player X is formed | `LDX playerColumn; …; TXA` | `LDA playerColumn` after the height | −1 |
| Second pointer from the first | `LDX #block; TXA; ADC frame; STA $07F8; TXA; CLC; ADC #2; ADC frame; STA $07F9` | `LDA #block; ADC frame; STA $07F8; CLC; ADC #2; STA $07F9` | −5 |

`publishActors` falls from 90 to 78 B. Byte addition wraps, so
`(block + frame) + 2` equals `block + 2 + frame` for every frame; the `CLC`
stays because the first sum can carry out. The eight VIC accesses and both
pointer stores keep their order, count and width. Only ordinary RAM reads
move: `feet` before `playerColumn`, `enemyColumn` after the first VIC store,
and one `animationFrame` read instead of two. Nothing writes these globals
inside the body, and the program has no asynchronous writer.

The link runs after the call-first comparisons, in lowering and in the
mirrored candidate chain. It replaces a body only while it still has exactly
the source-order instructions. The held-value forms are then proved again on
the replaced program: the new body no longer writes X, and the token pickup's
`LDX #1` was proved partly through the old body's `LDX`. Both held-value sites
survive the re-proof. The observer rebuilds the form the plan selects and
requires the enemy home only for the source-order form.

New candidate:
`…:call-first-comparisons:actor-publication-reads:held-value-forms:sprite-between-bodies`.
The 1,292 B S4a winner stays feasible and pinned as an incumbent.

## Selected artifact

ACME 0.97 reproduces the public image byte for byte: SHA-256
`03457ecbaa56ba1b82d42de49143bbccf29c3397bc12e52a19e8634941a5e4a9`. The cost
fixture regenerates the S4a incumbent at its committed SHA `21c917e8…`, so the
source-order recipe is byte-identical after the refactor, and the new entrant
equals the public image. Fill stays 0 B. `none` 2,335 B `c89bd57c…`,
`balanced` and `speed` 1,589 B `cc599d2c…` are byte-identical; no other
example produces the new entrant. Zero page, resident RAM, generated stack and
scratch are **10 / 1,359 / 6 / 0 B**; resident RAM falls by the 12 B the
image lost.

## Timing

The platform audit compared every conditional branch with S4a. Publication
falls from 127/128 to 109/110 nominal cycles (−18 on both carry paths). Only
`playFrame` and `finishRoom` move as whole routines; nine `playFrame` branches
change address, and the two final-test branches that crossed a page in S4a
(MC-005) no longer do, so those exits save one more cycle. No nominal path is
slower than in S4a; this is still a `size` build and makes no speed claim.

## Storage

The enemy home stays allocated but unwritten. It shares an overlay interval
with a `drawRoom` local, so it costs no RAM, and the other three publication
locals were already allocated and unwritten in the incumbent. All four report
`notMaterialized`.

## Exact runtime

Serial VICE 3.10 suites on the exact image: 41/41 across the seven Room
files, including the fixed win replay, the equivalent replay, actor
publication at byte-coordinate boundaries, the pointer-wrap control (frame
`256 − block` gives pointers 0 and 2), the ordered screen fill, and the player
guard delivery and changing-helper snapshot controls. Publication moves no
store and no device access, so the in-repo suites are the decisive runtime
evidence. The status is **VICE-verified / hardware-unverified**.

## Verification and approvals

An implementation-blind specification witness,
[`actor-publication-reads-size.spec.test.ts`](../../../../../test/rd06/actor-publication-reads-size.spec.test.ts)
(SHA-256 `f8679c796db91c6f85c693d15739a08f4489cd1d1e2857758a67f62382fa66f6`),
was RED on the committed compiler only at `1292 < 1292` and passes now; its
author later applied a layout-only Prettier change. Implementation tests cover
the replacement (one body changed, same labels, the ten accesses in order,
each plain input read once, 12 B saved) and its refusals: a body an earlier
rewrite changed, no publication source, two matching bodies, and an observer
given a source-order body under a direct-read plan. Removing each guard fails
exactly its test. The Room observer setup moved to a shared test fixture.

Oracle edits stayed within their authority. Under AR-10 the cost fixture
gains one entrant, the cost reversal pins the 1,292 B S4a winner as a strict
incumbent, and the actor-wrap and both frame-evidence selectors accept the new
winner. Under AR-18 and AR-21 the actor-wrap test now expects the 78 B body
and its pointer tail, the read order `feet`, `playerColumn`, first VIC store,
`enemyColumn`, `animationFrame`, and both pointers equal to `block + frame`
and `block + 2 + frame` in place of the modeled writer. The wrap control and
device order are unchanged.

Independent reviews: the correctness review found one minor issue, a JSDoc
example using an undeclared binding (RV-001, fixed), and confirmed the oracle
edits match AR-10, AR-18 and AR-21. The SFA/ABI audit found no issue: the
held-value re-proof enters the new body, the token `LDX #1` reaches only dead
uses, and the retained enemy home is a valid overlaid reservation. The
platform audit found no issue and supplied the timing above. The emitted-code
audit found the body equivalent to the source for every input byte and equal
to the expert idiom for these homes, corrected the access count (MC-002,
fixed) and re-attributed the remaining 174 B (now in the
[design](22-size-levers-design.md)).

**Task verify:** `yarn build`, `yarn typecheck`, targeted Prettier; the
compiler package suite (299 files, 4,817 passed); the 18-file Room
integration set (80) and the witness; serial VICE 41/41 on the exact image;
the complete host checkpoint `yarn test` once on the final tree (7/7 workspace
tasks, compiler 299 files, 4,817 passed; root host tier 368 files, 6,827
tests); every other example produces no new entrant; frozen ST-10 once in isolation, failing only at `1280 <= 1106`.

Authority: frozen Specification 4.0; AR-10, AR-11, AR-13, AR-18, AR-21,
AR-22; expert 2.0.4 `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`; PAL
6510/6569/6581, VIC bank 0, CIA model 0, KERNAL 901227-03, ACME 0.97,
VICE 3.10.

## Next

S3 under AR-17: first make a source `zeropage` global work in the `size`
pipeline (#249), then promote the hottest eligible globals into proved-dead
borrowed zero page. AR-22 lets the actor-wrap length pin follow the shorter
body (about 75 B). Then the private `floorAt` specialization (AR-19) and
guarded `supported` (AR-20).
