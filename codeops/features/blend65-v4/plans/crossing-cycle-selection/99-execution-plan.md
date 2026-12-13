# Task T-327: Make selection independent of candidate discovery order

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Progress**: 3/3 tasks (100%)
> **Reasoning**: high — partial comparisons and published selection evidence
> **Baseline**: `0197f07c` (verified T-328 checkpoint)

## Objective

Resolve [the three-way reversal](../cycle-accounting-correctness/99-execution-plan.md#selection-replay)
under [R8.6, R8.8–10 and R8.12](../../requirements/RD-08-optimization-and-expert-output.md#L85).
With equal bytes and resources, baseline 15 clocks and challengers 9–10 and
8–11, both challengers beat the baseline but neither proves it beats the other.
Changing discovery order currently changes the selected program.

**Auto-design decision:** keep the existing pairwise cost ordering, eligibility
and tie rules. A `size` or `speed` candidate wins only if no competing candidate
beats it or remains incomparable with it under that mode's ordering. If the
closed comparisons do not prove a winner, return the incomparable dimensions
for the caller's existing fallback. Use stable IDs only among proved exact
co-winners. Sorting by ID before the existing scan would make the output
repeatable by turning unresolved cost into a hidden preference; ranking only
the upper end of a crossing interval would change what counts as comparable.
Like C and Rust optimization levels, explicit modes select a goal; Blend65's
documented evidence and tie rules govern this partial comparison.

Scope: final selector, independent tests and the approved DEF-26 final
`size` admission correction below. No change to cycle producers,
pairwise mode precedence, `balanced`, `speed` admission or `none`. Stop for
scope if a real affected frontier requires a different linked result or a
protected oracle edit. Do not equate synthetic permutation evidence with a
demonstrated public order reversal.

## Tasks

- [x] T-327.1 Independently specify and demonstrate RED for crossing-range permutations, with decisive winner and exact-tie controls.
- [x] T-327.2 Implement order-independent proof at the final selector, verify controls and review comparison cost.
- [x] T-327.3 Resolve DEF-26, verify public linked selection and serial VICE controls, then run the approved fresh combined full gate once and commit locally. ✅ (completed: 2026-12-13 12:00)

**Task verify:** `yarn build`, `yarn typecheck`, targeted compiler cost/path and
selection tests, host `test/rd08/{optimizer-selection,entry-path-cycles,balanced-publication}.spec.test.ts`,
and serial `test/rd08/{entry-path-cycles-vice,optimizer-saved-output,input-acquisition-nmi}.spec.test.ts`
using the applicable tier. Check discovered cases, stable IDs, linked output,
and protected startup rejection. At the final checkpoint run the authorized
`yarn test:full` once for T-327 on top of T-328. No push.

## Evidence

The independent specification had six intended failures on `0197f07c`:
both orders of the crossing pair and an exact tie with a third incomparable
candidate, each under `size` and `speed`. Ten controls passed. The formatted
oracle SHA-256 is `e0fda84dfd5f4f2c7a7f5f79a1df3d62ca72cebe2d79b86cc9e81b12fa681cd4`.
The candidate passed all 120 directed compiler cases: `yarn workspace
@blend65/compiler vitest run src/machine/{crossing-cycle-selection.spec.test.ts,optimization-cost.spec.test.ts,balanced-frontier.spec.test.ts,balanced-paths.spec.test.ts}
src/services/{entry-path-cycles.spec.test.ts,canonical-fallback.impl.test.ts,held-drawing-tile.impl.test.ts}`.

Before changing the selector, six PAL/6581 public frontiers were replayed
from published vectors: saved, acquisition, and another counted fill, each
in `size` and `speed`. The published choice, old scan in both orders, and
independently computed all-peer winner agreed in all six. This replay does
not cover every public frontier or the late publication comparisons.

An independent enumeration exercised 78,732 candidate permutations across
both explicit modes, including exact, crossing, unknown, and reordered
two-path costs. Selection and conflict evidence were invariant. The
performance review identified 1,378 unordered comparisons at 53 feasible
rows, with reverse comparisons only where terms are incomparable. In a
local 200-run stress sample, the all-peer pass averaged 0.16 ms for distinct
sizes, 2.44 ms for exact ties and 5.59 ms for all-unknown ties. No pruning
optimization was added on this evidence.

Both correctness and machine-code reviews found a pre-existing ranked-comparison limit:
two-path tuples `(10–12, 1–3)`, `(8–14, 2–4)`, and `(9–12, 3–5)` can
form a strict preference cycle because the comparator advances past a
crossing first rank. The new selector declines in every order, but has no
incomparable component to report. Whole-program publication supplies one
entry-to-return path today. Resolve the higher-rank comparison before
qualifying multiple paths; this task leaves the pairwise order intact.

The public host checkpoint passed 80 tests across seven files. It exercised
the CLI modes, direct baseline and rejected-direct publication, exact counted,
saved and acquisition images, the late predicate-return decision, and the
Boing Ball branch and layout pins. Those pins saw no changed linked result.
The serial VICE checkpoint passed all 29 cases across four files, including
measured counted writes, saved-input and acquisition interrupt controls, and
predicate-return behavior. VICE-verified / hardware-unverified. The frozen
dependency install, build and typecheck passed.

The separate Room size witness passed in 78 seconds, confirming the least
loaded bytes and repeatable PRG and cost evidence. The six other cases in
that file were outside the directed name filter. The scoped checks found
no changed public winner and no new oracle exception.

The single combined gate ran `yarn test:full` on `0197f07c` plus selector
blob `3879fe55be378317bc6657aa5bb00c1fc7b4cdcc` and independent specification
blob `f5e543bac82bebb9aac8e0ae6385bf0f98d8ec17`. Node 22.23.1, Yarn
1.22.22, ACME 0.97, VICE 3.10.

## Full-gate failure: real duplicate startup recipes (DEF-26)

The workspace checks passed (5,210 tests and two skips); the host gate
reported 7,099 passed and one failed across 389 files. The runner stopped
before the full VICE tier. The one authorized full run is spent.

The failing assertion is the `size` counted-loop/borrowed-leaf witness in
`test/rd08/register-index-access.impl.test.ts:121–149`. Three isolated public
builds kept actual placement and publication. Only the selector module was
replayed from `0197f07c`, with normal and reversed challenger order:

| Selection | Recipe | Loaded bytes | Resident / ZP / stack / scratch | Entry time | PRG |
|---|---|---:|---|---|---|
| Old, normal | `closed:original:compact-unrolled` | 189 | 226 / 0 / 3 / 0 | Unknown | 191 B, `6982671aafcd…` |
| Old, reversed | `closed:original:compact-looped` | 189 | 226 / 0 / 3 / 0 | Unknown | 191 B, `6982671aafcd…` |
| Current | `closed:original:full` | 727 | 810 / 0 / 2 / 0 | Unknown | 729 B, `1d8fc3aba3be…` |

Both compact recipes emit the same assembly, labels, debug evidence, memory
evidence, and full PRG. The published executable did not depend on order in
the old fixture, but the selected recipe ID did. The new selector honestly
reports `T:program.entry-to-return` rather than a tie. Its existing
fallback selects the full recipe, increasing the image by 538 bytes. All
three still use the borrowed leaf's `LDA abs,Y`. This is a real selection
regression, not a flaky timing test or an obsolete exact-mode expectation.

**Approved scope:** canonicalize an inactive
`compact-looped` variant to `compact-unrolled` before final `size` ranking,
only for the same recipe with no final borrowed BASIC bytes and equivalent
placed code, data, storage, stack and observer facts. The final borrowed
set includes both allocated homes and declared zero-page data, filtered
by [`borrowedBasicBytes`](../../../../../packages/compiler/src/layout/startup.ts#L110).
The capture loop is present only for a nonempty borrowed set. Compare the
same distinct entrants that the decision records. Preserve the two
startup attempts for construction and successor trials. The 189-byte
construction then wins on bytes; time stays unknown, and there is no
stable-ID tie or false rejection. Keep the existing 191-byte/absolute-Y
assertion. Verify reversed order, a real borrowed loop that remains
distinct, and distinct unknown-time candidates that remain incomparable.

The independent challenge agreed with this boundary. It rejected merging
by PRG hash or equal cost alone because that would hide differences in
resident state, storage or effects. The measured duplicate also shares
assembly, label, debug and memory digests, but the code must prove the
same facts from the closed tuple before merging. The user authorized final
`size` admission and one fresh full gate after scoped verification.

**Auto-design, strict scope:** restrict normalization to unresolved timing.
Known, equal ranges already have a valid exact-cost decision. Both
`sole-continuation-selection` cases and the compact interrupt-mask VICE case
select `compact-looped` that way. Keep that evidence. In the failing case,
the final program records the policy in startup and storage source facts;
the in-memory replay matched the complete layout and machine after excluding
only those policy labels, with identical certificates. Removing the looped
entrant at final ranking restored the original SHA in both plan orders.

Expected changes beyond the selector and its specification: final admission
in `services.ts` and a focused services helper, the existing startup borrow
query, new independent public `inactive-startup-selection.spec.test.ts` and
focused internal controls, these plans and both roadmaps. No existing oracle
edits. Include register indexing, both continuation cases, active BASIC
capture, reversed order, distinct unknown alternatives and compact IRQ-mask
VICE in the scoped checks before the fresh run.

## DEF-26 verification

The independent public specification (`8501ccfd9e292f403236263aef3197bbf5f3f481`)
failed on the duplicate feasible evidence. The unchanged register-index test
failed on `full` instead of `compact-unrolled`; 12 controls passed. Both
failed before the admission change. No existing oracle changed.

The corrected compiler retains the original closed candidates for all
construction trials. Immediately before final `size` ranking it verifies the
two observer associations and final BASIC borrow sets, and compares recipe
facts, machine and placed programs, certificates, diagnostics and cost.
Comparison excludes the requested startup policy labels. Only the original
validated straight-line candidate can be published. The fallback identity
is remapped if needed and the same duplicate is removed from the evidence.

- Frozen install, build and typecheck passed. The scoped compiler checkpoint
  covered 126 distinct tests (125 initially and a fourth admission control
  in the four-test rerun). It covered stale observer association, hardware
  stack drift, different placed startup with identical unknown costs, real
  BASIC capture at `$03`, fallback remapping and both orders.
- 82 public integration tests passed across the six selected files:
  `optimizer-selection`, `entry-path-cycles`, `balanced-publication`,
  `inactive-startup-selection`, `register-index-access` and
  `sole-continuation-selection`.
- Reversing actual recipe discovery in memory, without replacing the selector
  or admission check, yielded `closed:original:compact-unrolled` twice.
  Both builds retained `LDA abs,Y`, 189 loaded bytes, 226 resident, zero
  ZP and scratch, stack 3, unknown entry cycles and no tie. The 191-byte
  PRG SHA-256 was `6982671aafcd12e297c2129b2e22806742cdb0a78671960b4e5275ef80a224b3`.
  Assembly, labels, debug and memory digests matched the old compact image.
  The complete `.costs.json` also matched across the two orders
  (`f1e98c146c87c3adb530014b9be0805a59ad9ee6c7edd4fc165c5dc2bf455f58`).
- A local 200-iteration sample including frontier copies averaged 1.44 ms
  per admission check on this three-entrant fixture, not a general bound.

Independent correctness, machine-code, SFA/ABI, target-platform and host
performance reviews reported no findings in the DEF-26 change. The structure
comparison is restricted to matched inactive unknown-time pairs, at most
14 base pairs in the 42-plan frontier. The review did not measure a large
storage-interference graph. The selected candidate retains its own original
observer and storage certificate; the comparison view is never emitted.
Expert `2.0.4`, content `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`,
`il-and-optimization` § Optimization Modes and Finite Frontier,
`sfa-and-abi` § Final Storage Closure and `c64-memory-and-runtime` § Startup
contracts (`BLEND65-SPEC-4-038b70e9`, `MOS-PGM-1976`, `CBM-C64-PRG-1982`).

All 30 serial VICE checks passed across the five directed files, including
the compact status control with both incoming interrupt masks. A separate
PAL/6581 VICE 3.10 run of the exact 191-byte PRG loaded rows
`[0,255,1,128,64,17,42,99]` at main. The 16 ordered store tracepoints each
fired once. Output was `[128,64,17,42,99,0,255,1]` twice, matching
`rows[(3+i)&7]`. Input was intact at the live SYS return `$E147`, SP
`$F6` to `$F8`, decimal and interrupt-disable flags restored.
VICE-verified / hardware-unverified.

## Combined verification

The approved fresh `yarn test:full` passed on `0197f07c` with the original
T-327 selector and specification and the corrected admission helper
`265f613ce137eb6b5783a36d3c26a69dafe8039a`, service
`eea7c0a4f59dc51f0ce6fc7397d159505c7fadfa`, startup
`eb35de1f5b813823794663f8f35c625d5c69f6d6`, internal controls
`8156a395659058dc1e3687905c58003c7fdbda7c` and public specification above.

| Tier | Passed | Skipped | Failed |
|---|---:|---:|---:|
| Workspaces | 5,214 | 2 | 0 |
| Host | 7,101 | 0 | 0 |
| Serial VICE | 2,677 | 4 | 0 |
| Total | 14,992 | 6 | 0 |

Elapsed: 7,653.86 seconds. Both Windows-only VICE profile checks and the
four opt-in `RD07_VICE` D64 cases were skipped, not qualified. The new
selector and admission tests, original register-index assertion and compact
interrupt-mask check all ran and passed. DEF-26 is resolved. T-327 and T-328
passed together. VICE-verified / hardware-unverified.
