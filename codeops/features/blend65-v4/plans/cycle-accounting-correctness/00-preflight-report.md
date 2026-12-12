# Preflight report: T-326 — Cycle accounting for branches and counted loops

> **Status**: ✅ PREFLIGHT PASSED — all 10 findings resolved
> **Iteration**: 2 · 2026-12-12 · strict scope · 0 new, 0 carried forward
> **Target**: The complete [single-file mini-plan](99-execution-plan.md) in `codeops/features/blend65-v4/plans/cycle-accounting-correctness/`.
> **Passed plan blob after scoped recheck**: `0c7c6126712e6fb89c0472db4a394ca6ec2c22be` · SHA-256 `7c7ef0b334852f9040294d7e89ce1396276b1d64a0a0a0b293d05a5db1b78a93`
> **Iteration 2 plan blob**: `d7c9b753176ed7ab345b3eab06c6858c99edddb2` · SHA-256 `c0c7bc333d640e0307e2eba65b181d09fbd0f98957a257485f8d4a5b1953347d`
> **Previous iteration**: Blocked on 6 major findings, with 4 minor findings open. Plan at `b62aecc84e2e90ea87a4547ce19995e57238ab44`, blob `9d988c70627e834cc405890b2114ad2f00e4b6ae`; report `f439d3b5`.
> **Compiler source tree**: `b077bc2dfccf758462144da3a13e2e17fba38f9a`
> **Independence**: Five independent read-only auditors and a separate design challenge in iteration 1. The five auditors rechecked their clusters in iteration 2. Uniform-effort fallback for reporting: provider/model and effort separation unverified.
> **⚠️ SAME-SESSION REVIEW**: The lead also created this plan. A new session can provide further independence.

## Targeted checkpoint amendment — 2026-12-12

The user requested targeted verification to avoid a routine full run.
Only T-326.6 and [verification](99-execution-plan.md#verification)
changed. The production boundary, C1–C6, selection replay and T-326.1–5
are byte-identical to iteration 2. The [baseline gate](../optimization-closure/05-findings.md#final-combined-gate)
passed before this amendment.

On `cda369d4`, `yarn test:changed --base HEAD --dry-run` with an explicit
`--include` for each existing file selected the build, 15 integration
files and six serial VICE files. All current root tests containing
`.pathCycles` or `program.entry-to-return` are in that set. This checks
discovery only. The production diff and new specs do not exist yet.
At execution, verify the actual selection against the pre-execution commit,
including compiler services, both new root files and additional impacted
cases. Check the machine comparator separately. Scope depends on the
effect on candidate decisions and outputs; the selector alone cannot
prove that scope. A required full run needs a separate go-ahead.

Independent preflight and correctness reviewers cleared the amendment
at lines 234–305 with no findings. The recheck covered test selection,
sequencing, impact limits and the original evidence requirements,
including PF-002/006/007/008/010. All 41 plan links resolve. No compiler
or oracle changes; execution remains 0/6.

## Iteration 2 — verification of corrections

The user authorized all ten plan corrections and the rescan. All five
clusters rechecked the original findings, their direct consequences and
all 13 dimensions, including the ten alignment checks. No unresolved
finding, waiver or scope expansion remains. This pass covers the plan.
Execution is **0/6**, after optimization closure 4.1.4–4.1.5.

| Resolved | Revised plan lines | Verified requirement |
|---|---|---|
| PF-001 | 81–90, 191–202 | Production fallback and R8.7 assessment use distinct baselines. |
| PF-002 | 157–162, 229–232, 258–263 | Blind assertions, internal replay and the separate monitor trace have explicit owners. |
| PF-003 | 58–62, 123–127 | Entered shift bounds depend on guards and value width, including 15 word iterations. |
| PF-004 | 164–171 | Capture return-trial decisions and downstream use; check cycles when earlier components tie. |
| PF-005 | 70–79, 132–135, 231 | The shared limits cover loops; depth and work have distinct exhaustion controls. |
| PF-006 | 173–189 | Price decisive competitors by ID before disposal and detect an inflated losing cost. |
| PF-007 | 110–118, 230–231 | Reversed successor costs distinguish lost correlation outside and inside a loop. |
| PF-008 | 108 | Successful optimized fixtures require one decision and a feasible selection; `none` requires zero. |
| PF-009 | 63–69, 128–130 | Bound physical continuations and reject a hidden unbounded wait. |
| PF-010 | 149–153 | The unproved direct control may report `unknown`; its work still needs verification. |

Verified all 39 plan links, six ordered pending tasks and the tiers of
13 existing root tests. Independent enumeration at `$1000`, `$10FD`
and `$10FE` confirms the reversed C2 arms yield 11, 11–12 and 11,
and their loop segments yield 8, 8–9 and 8 respectively. Compiler and
test inputs match the first scan. Implementation and runtime evidence
remain execution obligations.

## Iteration 1 — codebase context

Context only: the v4 roadmap, [RD-08](../../requirements/RD-08-optimization-and-expert-output.md#L85),
[AR-P10/11](../optimization-closure/00-ambiguity-register.md#L242),
[MC-001 and input controls](../optimization-closure/09-proof-unit-evidence.md#L1365),
[traversal method](../optimization-closure/08-def-16-guard-map.md#L114),
the prior workload evidence, compiler and tests. No separate T-326 ambiguity register.
The authorized deliverable is this report and its local commit. The findings
concern the plan; its production boundary is `entry-path-cycles.ts` alone.

TypeScript 7, Node 22, Yarn 1 and Vitest. At least 16 compiler and test
files examined. All 28 plan links resolve, six tasks are pending in order,
and 13 named root controls match their tiers. The single-file checklist
limitation is disclosed. The [preceding gate and reconciliation](../optimization-closure/99-execution-plan.md#L116)
are execution prerequisites.

Paths below are relative to `packages/compiler/src/` unless otherwise marked.
`machine/block-layout.ts:68–84,705–742` and `layout/c64-layout.ts:134–160`
place the final blocks. `services/entry-path-cycles.ts` (walker) supplies
`services/evidence.ts:496–549` with one nominal CPU path. `services/services.ts`
(service) constructs and ranks the candidates. Final publication recomputes
the chosen vector. An exact tie, a tradeoff and an unknown cost are distinct
(`machine/optimization-cost.ts:81–115,264–375`). The existing version-1
format stays in force. `test/build-cache.ts:66–77` identifies compiler output
once per process; replays need current builds and fresh processes.

### Independent checks and limits

- Expert 2.0.4, content `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`:
  [MOS-PGM-1976, chapters 4–6 and appendices B–C](../../../../../.agents/skills/blend65-domain-expert/references/mos-6502-family.md#L94),
  [branch timing](../../../../../.agents/skills/blend65-domain-expert/references/mos-6502-family.md#L25)
  and [ACME-097-R266 relative displacement](../../../../../.agents/skills/blend65-domain-expert/references/acme-and-artifacts.md#L165).
  NMOS `BNE`/`BPL` cost `2+t+p`; only a taken branch tests the post-operand
  PC against the destination page. Absolute `JMP` costs 3, `NOP` and `DEX`
  cost 2, `RTS` costs 6.
- In-memory TypeScript probes of the actual walker returned 2–8 for all
  three C1 placements and 3–8 for both C2 placements. On-page C4 returned
  20–26, 528–788 and `unknown` against independent 22, 12 and 1,287.
  The selector changed from the branch to the fixed 9-clock alternative
  with corrected C1 inputs in both orders in all optimized modes.
  The three-way reversal reproduced A/B order dependence for `size` and
  `speed`; `balanced` declined both. This is separate from the walker fix.
- The retained counted outputs have 121-byte optimized images, hash prefix
  `b999e231`, 223–225 clocks and one decision each. The prior linked trace
  records 246 clocks (`100 + 4 + 8 × 9 + 7 × 3 + 2 + 47`). These are prior
  receipts, not a fresh emulator run. Synthetic graphs exercise the walker
  directly; they establish neither public misselection nor hardware timing.

## Iteration 1 — summary by dimension

Each root cause is counted once. The findings below use the original plan's line numbers.

| # | Dimension | Count | Highest | Result |
|---|---|---:|---|---|
| 1 | Ambiguities | 1 | 🟡 | PF-002 |
| 2 | Implicit assumptions | 1 | 🟠 | PF-003 |
| 3 | Logical contradictions | 0 | — | The synthetic three-way case is explicitly isolated. |
| 4 | Completeness | 1 | 🟠 | PF-006 |
| 5 | Dependencies | 0 | — | Closure before execution; build before public tests. |
| 6 | Feasibility | 1 | 🟡 | PF-010 |
| 7 | Testability | 2 | 🟠 | PF-007, PF-008 |
| 8 | Security blind spots | 1 | 🟠 | PF-005: bounded host work |
| 9 | Edge cases | 1 | 🟠 | PF-009 |
| 10 | Scope creep | 0 | — | Existing production owner and disposable replay suffice. |
| 11 | Ordering and sequencing | 0 | — | Blind tests and RED precede code; reviews precede final gate. |
| 12 | Consistency | 1 | 🟠 | PF-001 |
| 13 | Codebase alignment | 1 | 🟡 | PF-004 |

Alignment: no phantom references, redundant owner, missing dependency,
convention, scope or schema migration defect. Stale assumptions, architecture,
consumer impact and test coverage are addressed by PF-003–009. The compiler
lens covers proof preservation, placement, timing and selection. The data
lens covers decision identity, version-1 publication and cache identity.

| Severity | Count | Disposition |
|---|---:|---|
| 🔴 Critical | 0 | — |
| 🟠 Major | 6 | All resolved in iteration 2 |
| 🟡 Minor | 4 | All resolved in iteration 2 |
| 🔵 Observation | 0 | — |

## Major findings

### PF-001: Two different `balanced` baselines 🟠 MAJOR

**D12 · Plan 65–73, 108–113, 146.** R8.7 (RD-08:90–96) specifies
`none`. The service at 955–968, 1224–1225 and 1263–1275 starts from the
validated size-quality recipe and retains it on incomparability. The stored
C3 `balanced` decision names `closed:x-first:compact-looped` and reports
incomparable components. In a synthetic 100 B / 9-clock versus 95 B /
12-clock tradeoff with equal resources, the selector declines both orders.
The service fallback therefore depends on which baseline was supplied.

**Decision:** Record actual baseline, admissible set, result and fallback
for each replay. Separately assess R8.7 against feasible `none`, including
unknown costs. Report any mismatch separately and stop if promotion depends
on resolving it. Preserve AR-P11's `speed` admission.
**Rejected alternative / counterargument:** Identical winners can establish
agreement on those examples, but cannot establish equivalent policies.
**Reopen:** A changed baseline contract or an affected choice that requires policy work.

### PF-003: Shift width is not proved by the loop name 🟠 MAJOR

**D2 · Plan 44–63, 89, 145.** Walker 187–221 assumes 1–7 iterations for
`.shift.`. `machine/lower-variable-shift.ts:161–176,325–359,443–486`
also emits a 16-bit value path guarded by `CPX #16`. A synthetic guarded
word shift returned 8–140; count 15 can take `12 + 15 × 14 + 14 × 3 + 2 + 6 = 272`
clocks. Changing only the loop name returned `unknown`.

**Decision:** Freeze byte and word controls at zero, 7, 8, 15 and 16,
including the bypass and saturation arms. Bound entered loops from proved
guards, counter writes and flags on all entries. Require `unknown` when
that proof fails, including misleading labels and damaged guards.
**Rejected alternative / counterargument:** Declining every shift avoids
underestimation but discards demonstrably bounded paths. The count operand's
width alone does not determine the shifted value's width.
**Reopen:** A new guard form, intervening write or different value width.

### PF-005: Loop traversal bypasses the walk limits 🟠 MAJOR

**D8 · Plan 58–63, 145.** Walker 35–36 and 259–269 guard ordinary
uncached blocks. At 399–407 and 427–477, loop recursion can bypass both
checks. A synthetic one-trip body with 220 nonempty blocks returned an
exact 453 despite the depth limit of 192. Reconverging branches can also
multiply host work at shallow depth.

**Decision:** Share the existing depth and 200,000-state limits across
uncached loop, body and ordinary traversal. Exercise deep bodies and
shallow branching exhaustion separately. Require bounded termination with
whole-measurement `unknown` on exhaustion, and a finite within-budget control.
**Rejected alternative / counterargument:** A generic exhaustion test would
suffice only if every recursive path crossed the same guard. A small trip
count does not limit the work to explore one body.
**Reopen:** A new recursive path, memoization boundary or changed budget.

### PF-006: An overpriced loser can hide the right winner 🟠 MAJOR

**D4 · Plan 90–91, 108–116, 146.** `services/size-selection.ts:1845`
prices each layout. The service ranks at 1263–1269 and releases losers at
1313–1315. `services/evidence.ts:1223–1235` replaces only the selected
vector. Ranking the same faulty inputs twice and decoding just the winner
can confirm an incorrect decision.

**Decision:** In the existing isolated replay, capture by candidate ID the
placed paths and vectors needed to independently price every competitor
whose cycles can affect the decision or a tie, before disposal. Include
both nine-byte Direct/Closed entrants, compare pre-selection costs with
the independent prices, then reconcile ranking, late entrants and published
records. Prove a wrong losing cost is detected even if the winner stays put.
**Rejected alternative / counterargument:** Full decoding of every discarded
recipe is unnecessary when an earlier component decides. Reuse a decode
only after proving identical placed paths and timing premises.
**Reopen:** Different competitors, physical paths or deciding components.

### PF-007: C2 cannot detect lost branch correlation 🟠 MAJOR

**D7 · Plan 32–43, 86–89, 144–145.** `machine/block-layout.ts:714–731`
emits the inverse skip and `JMP`. Adding an independently joined transfer
range to a joined successor range still gives C2's 9–13 or 10–13. The
walker has separate ordinary and body logic at 343–350 and 467–482.

**Decision:** Keep C2 and add the reverse pairing: skip to `NOP; RTS`,
jump to `RTS`. On-page both arms cost 11 (`3 + 8`, `5 + 6`); across
the skip page they cost 12 and 11. Require exact 11 and 11–12. Repeat
the distinguishing pairing inside a proved body with independently
priced continuations and loop overhead.
**Rejected alternative / counterargument:** C1 rejects independent sums
for short branches, but neither C1 nor acyclic C2 exercises both repaired
paths. A repair that just sums ranges must fail.
**Reopen:** A different repair encoding or physical continuation.

### PF-009: A source loop can hide extra machine blocks 🟠 MAJOR

**D9 · Plan 49–63, 89, 145.** `semantic/fixed-loop-facts.ts:284–301`
collects source IDs. `machine/lower-function.ts:820–837,1164–1205`
can split a body into several physical blocks. Walker 434 and 455 can
stop at the first new label. In a synthetic two-trip loop, a prefix
followed by an unbounded retry returned exact 16 with source-only
membership and `unknown` when all split blocks were visible.

**Decision:** Add a nonempty prefix followed by an unbounded wait
(`unknown`) and a bounded split with a nonzero continuation counted
exactly once per execution. Validate physical edges and membership,
using `machine/machine-types.ts:733–734` associations where trustworthy.
Decline incomplete coverage. A source trip proof cannot bound a wait.
**Rejected alternative / counterargument:** A generic unknown-arm case
works only if the walker visits that arm. A nonmember is not necessarily
an exit; treating every nonmember as internal would also swallow real exits.
**Reopen:** Changed splitting, remapping, sharing or missing provenance.

## Minor findings

### PF-002: Separate blind assertions from replay instrumentation 🟡 MINOR

**D1 · Plan 91, 108–113, 143–146, 170–176.** The previous replay used a
disposable hook at the service's enumeration loop (730). The normal
`test/m1/vice-monitor.ts:65–114` interface exposes checkpoint hits, not
an instruction clock stream.

**Decision:** T-326.1 owns independent graphs, public assertions and
runtime behavior. T-326.4 owns implementation-aware reversal, pre-selection
capture and a separate same-hash clock trace using the prior VICE monitor
method. Check actual reversed visits; retain serial execution.
**Rejected alternative / counterargument:** One author could coordinate all
evidence, but inspecting the service hook would break the blind boundary.
**Reopen:** A new public observation interface or unavailable trace method.

### PF-004: Capture the earlier return-trial decision 🟡 MINOR

**D13 · Plan 108–139, 146.** Service 992–1038 compares admitted return
placements before constructing later candidates and setting the baseline
at 1224. [Room's selected ID](../optimization-closure/10-workload-candidate-evidence.md#L680)
contains that stage. This does not prove a cycle-deciding pair.

**Decision:** When reached, capture admission, incumbent, comparison,
resulting ID and downstream use. Independently check cycles if admitted
peers tie on bytes and resources. Record when earlier components decide;
surface an incomparable ID fallback separately from an exact tie.
**Rejected alternative / counterargument:** The first trial must save
bytes; `services/shared-storage.ts:305–329` also requires a smaller padding
proposal. Neither guarantees how two final placements compare. Requiring
a real tie regardless of reachability would overstate the evidence.
**Reopen:** An actual cycle-dependent or incomparable intermediate choice.

### PF-008: Explicitly require optimized decisions 🟡 MINOR

**D7 · Plan 91, 143.** `artifacts/costs-evidence-validator.ts:454–465,621–649`
checks individual decisions and forbids them for `none`; it permits an
empty optimized array. “Where present” can omit the selected-vector check.

**Decision:** For these successful optimized fixtures require exactly one
whole-program decision for the mode and a selected ID resolving to a
feasible vector. Require zero for `none`. Reconcile that vector with cycle
entry and totals (R8.12).
**Rejected alternative / counterargument:** Validation is necessary but
cannot check a missing record. Changing the general schema is unnecessary.
**Reopen:** Different public decision cardinality or scope.

### PF-010: Specify the direct counted control's proof limit 🟡 MINOR

**D6 · Plan 91, 101–106, 143.** The retained 200-byte `none` image
(`8ea30defbde5eb…`) reports `unknown` and no decisions. Canonical lowering
can lack source-loop facts (`services/size-selection.ts:403–422`,
`machine/fixed-loop-selection.ts:117–135`); walker 187–203 recognizes
decrement loops, not an arbitrary word increment.

**Decision:** Verify direct bytes, executed work and independent timing.
Permit `unknown` without a proved bound. Any finite report must enclose
the decoded work. Keep the 121-byte optimized positive requirement intact.
**Rejected alternative / counterargument:** Decoding a finite control
externally does not supply the compiler with a proof. Requiring a new
recognizer would exceed this repair.
**Reopen:** The direct image or available proof changes.

## Resolution ledger

The following provenance applies to every decision above. Each finding
records its own evidence, remedy, counterargument and reopen condition.

- **Authority: AI — delegated by --auto-design**
- **Policy version:** 1 · **Root invocation ID:** `preflight-T326-b62aecc8`
- **Eligibility:** Technical acceptance and verification details of the
  existing six tasks. No new product behavior, policy, machinery, oracle
  edit, waiver or expanded production ownership.
- **Objective:** Sound nominal entry-to-return measurements and independent
  verification of what determined the selected image and its published costs.
- **Confidence:** High except PF-004 (medium: no demonstrated cycle-deciding
  packed pair). Reopen on the listed evidence changes.
- **Hardening:** Five read-only clusters covered all 13 dimensions. The
  independent challenger agreed on the six major remedies. PF-005 is major
  given the reproduced depth bypass, despite initial minor assessments.
  PF-004 is minor after checking strict byte admission and the packing guard.
  The remaining minor decisions were checked against existing APIs, retained
  outputs and the smallest scope that can distinguish a faulty result.
- **Status:** PF-001–010 resolved and independently rechecked in iteration 2.
  No deferred repository finding. Recheck the affected sections if the
  passed plan identity changes before execution.
