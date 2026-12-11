# Preflight report: Blend65 v4 optimization closure

> **Status**: ✅ PREFLIGHT PASSED — all 18 findings resolved
> **Iteration**: 3 (bounded fix recheck after the full iteration 2 rescan)
> **Date**: 2026-12-11
> **Target**: The eight plan input documents in `codeops/features/blend65-v4/plans/optimization-closure/`
> **Passed SHA-256**: `d7bf40fed5e6aaebf53b2b9d46cd2f5f6e611bf9e9e85f921f4d526f946632a9` (SHA-256 of their `sha256sum` output in filename order, run inside the plan directory; excludes this report)
> **Iteration 1 baseline**: `04381aa7`, plan Git tree `bcd5c37e915d998ed5ae3fd8907f7e42ad9ae172`; prior report commit `13e44b19`
> **Scope**: Strict; the eight tasks and two deferrals in [AR-01](00-ambiguity-register.md).
> **Independence**: Fresh read-only reviewers covered all five clusters in iteration 2. A separate challenger and a fix reviewer covered the bounded iteration 3 changes. Model and provider effort were not independently verified.

## Codebase context

The compiler is TypeScript 7.0.2 on Node 22, with Vitest 2.1.9. The checked
program enters machine lowering and static frame allocation. The service builds
finite whole-program candidates, validates the final bound storage and placed
effects, then ranks feasible candidates. The chosen recipe and the final PRG are
distinct: a late layout pass can change the published bytes without changing the
recipe ID. The final listing goes through ACME, evidence validation and atomic
publication. Relevant implementation anchors: `packages/compiler/src/services/services.ts:623–644,1113–1158,1212–1219,1337–1404`.

Context only: the active v4 roadmap, the original task and deferral owners in
[the closure map](01-requirements.md#closure-map), the frozen specification, the
public and compiler test paths, and the active Blend65 expert authority. Reviewed
compiler semantics and emitted costs, the static frame and interrupt boundary,
the target/platform paths, and compatibility of persisted debug/cost evidence
and publication. Distributed service and data migration work are outside this
plan; compatibility with existing artifact readers is in scope.

The language authority requires observable left-to-right evaluation and effect
order (`spec/04-expressions-operators.md:44–56`). Static frame allocation must
close over concurrent activations; bounded generated stack costs and unproved
external aggregate behavior remain separate (`spec/06-functions.md:523–535,735–770`).
Explicit PHP and PLP preserve and observe the specified status bits
(`spec/12-intrinsics.md:45–46`). Partial mutable arrays leave the unused tail
indeterminate (`spec/08-arrays-strings.md:275,841`). The qualified expert
authority is `2.0.4` at `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`,
`evidence-parity-and-recovery.md#transformation-proof` and
`#equivalent-work-accounting` (`BLEND65-SPEC-4-038b70e9`, `MOS-PGM-1976`,
`ACME-097-R266`, `VICE-310-MANUAL`). Each optimization needs independent
behavior and final assembly/resource expectations.

## Iteration 1 baseline verification

| Check | Observed result |
|---|---|
| Target inventory | 8 documents, 40 local Markdown links and headings resolved, 33 unique tasks, 0 verified. All 29 checked existing test/source path references resolved; 5 new test paths are explicitly planned. |
| Scope and freshness | `git diff --name-only e122b78e..04381aa7 -- packages test spec` was empty. Compiler-owned inputs are unchanged since the planning scan. AR-01–12 carry forward the agreed baseline and explicitly withhold production and exact-oracle authority. |
| Integration controls | `yarn vitest run --config vitest.integration.config.ts test/rd08/finite-loop-invariant-load.spec.test.ts test/rd06/drawing-bias-fill-size.spec.test.ts`: **15 passed**. The Room tests exercised the current 1,189 B upper bound and the 1,196 B fallback; they did not check the 1,106 B parity ceiling. |
| Actual serial VICE controls | `yarn vitest run --config vitest.vice.config.ts test/rd08/finite-loop-invariant-load-vice.spec.test.ts test/rd08/nmi-residual-forms-vice.spec.test.ts`: **3 passed**; one eight-trip fill and two PAL/6581 Timer A journeys. None is a new one-trip or four-profile, both-arm `CROSS_JOIN` result. |
| Active exact input pin | `yarn vitest run --config vitest.integration.config.ts test/rd08/optimizer-exact-output.impl.test.ts -t 'pins the acquisition size artifact byte-for-byte'`: **1 passed**; two other cases excluded by the filter. |
| Selector | `yarn test:changed --dry-run` with the finite-loop, Boing Ball, Room and saved/acquisition anchors selected build, host integration and serialized VICE; the mixed saved-output file was classified as VICE. This proves selection, not execution of each listed case. |
| Plan formatting and frozen Room assertion | All eight input Markdown files pass Prettier; the parent assertion computes SHA-256 `a48c18737ccfe1594beed70215c9eaa03f2d8ab3a15f20e72949b42cd2fc9c4c`, matching the recorded pin. |

Tools observed: Node 22.23.1, Yarn 1.22.22, ACME 0.97, and VICE `x64sc` 3.10.
The control runs are baseline evidence. Feasibility and complete costs of the
future winners remain unknown. No new code, hardware qualification, or
phase-close evidence is inferred from these checks.

## Iteration 1 findings

Plan file paths below are relative to the audited directory. Paths beginning
with `test/`, `packages/`, or `spec/` are relative to the repository root.

### PF-001 — Existing protected output pins are missing from the admission matrix

`03-02-workload-closure.md:73–92` lists two sets of pins. The general oracle
guard preserves authority, but it does not identify known conflicts before a
qualified successor reaches a green-checkpoint gate:

| Unit | Contract and affected existing evidence |
|---|---|
| T-145, T-135, DEF-16 | `test/rd08/optimizer-exact-output.impl.test.ts:18–58` pins PAL/6581 `size` at 914 B and a specific acquisition PRG SHA-256. A public result at the 877 B payload target necessarily conflicts. The saved `size` payload and digest and `balanced`/`speed` lengths are separately pinned; those conflicts depend on the actual candidate. A different pre-`PHP` store sequence can also hit `test/rd05/input-acquisition-construction.spec.test.ts:68–105`. |
| T-168 | In addition to the recorded production pin, `test/rd05/boing-ball-branch-output.spec.test.ts:102–145` pins the same startup slice and application entry in all optimized modes for that fixture. |
| T-304 / DEF-21 | `test/rd05/vic-sprite-cost-reversal.impl.test.ts:153–155,203–212` checks exact winner bytes and recipe suffix. `test/rd06/actor-publication-wrap-vice.impl.test.ts:29–41` can fail before VICE starts on a new winner. The [B2 packet](../ledge-room-parity-batch/08-batch-measurement.md#measured-production-decision) also names the fixture, frame-delivery, frame-register, and held-drawing selectors. B2 approval does not grant the same edits here. |

### PF-002 — Room's frozen size test and cadence replay share one label

`07-testing-strategy.md:26–27,47,69–70` and `99-execution-plan.md:44,83,104`
use `ST-10` for two different obligations. The frozen parent test
(`../ledge-room-expert-parity/ledge-room-size-parity.spec.test.ts.txt:43–89`)
proves complete PRG size against 1,106 B and runs no emulator. Parent tasks
7.3.1 and 7.3.3 require independent reviews and a separate calibrated replay.
The local cadence row also omits a condition from the
[parent measurement contract](../ledge-room-expert-parity/03-01-reference-and-measurement.md#measurement-and-pin):
a stock IRQ covering line 251 excuses a missed frame only when that same wait was
already active and resumes after the IRQ. An IRQ covering the line before the
wait started cannot explain the miss. The source `$DC00` sample must occur in the
fourth accepted frame.

### PF-003 — Final evidence lacks an explicit invalidation rule

`99-execution-plan.md:21–27,101–107` allows ready tasks to overlap in sequence
and lets 4.1.1 qualify new composition work, but does not state what to reopen
if it changes a previously reviewed artifact. Recipe IDs encode input, profile
and choice names (`packages/compiler/src/services/size-selection.ts:908–917`).
They can stay constant while emitted bytes change. Boing Ball's late layout
pass can even keep the chosen ID and published cost vector while changing the
PRG (`packages/compiler/src/services/services.ts:365–390,1113–1158,1212–1219`).
An early size or cadence receipt cannot establish a changed final artifact.

### PF-004 — DEF-16 defers a known frontier-bound reconciliation

`03-02-workload-closure.md:58–71` describes a guard map, but
`99-execution-plan.md:42–45,101–103` only requires the complete map in 4.1.1.
The original ST-23 covers a 36-recipe plus one reference cap, traversal-order
independence and growth with source sites
(`../whole-input-cost-closure/07-testing-strategy.md:52`). The live enumerator
has seven loop choices and up to 42 recipes
(`packages/compiler/src/services/size-selection.ts:869–925`), recorded as a
bounded frontier by the later RD-08 review (`../rd-08-optimizer/10-phase-5-review.md:121`).
The existing test counts reported candidates on loop-free witnesses
(`packages/compiler/src/services/input-size-frontier.spec.test.ts:249–269,328–380`);
it cannot discriminate the two inventories. This establishes a reconciliation
gap, not an unauthorized change to the live compiler's frontier.

### PF-005 — Room's terminal experiment lacks a direct production-authority dependency

`03-02-workload-closure.md:43–54` calls `main → finishRoom` proof-only.
`99-execution-plan.md:83,89` relies on generic tuple admission rather than
making the parent pre-code gate explicit. Parent AR-12 and AR-29 allow design
and pricing; AR-30 approves a different tuple. The existing producer selects a
caller restoring startup and a callee with a structured return
(`packages/compiler/src/machine/sole-continuation.ts:123–152`). A genuinely
nonreturning edge is new to that producer. Final adjacency and proof of no
observer of the removed return frame are necessary evidence, not permission
to implement the producer change.

### PF-006 — T-155 conflates source-indexed debug and interval cost evidence

`07-testing-strategy.md:22` asks a combined public debug/cost lookup to find
the exact startup store by source. Present debug generation assumes a real
`init.*` body, with startup recorded as a generated platform block
(`packages/compiler/src/services/evidence-records.ts:263–323`). The loaded byte
cost writer reports intervals with empty `sourceSites`
(`packages/compiler/src/services/evidence.ts:1082–1101`). The existing validator
allows non-function range owners without a function context
(`packages/compiler/src/artifacts/debug-evidence-records.ts:486–553`).
That establishes a compatible representation to investigate, not proof that
the writer, debugger and cost consumers already support it. Evidence failure
after selection is terminal (`packages/compiler/src/services/services.ts:1337–1393`).

### PF-007 — Frozen REDs can leak into independent green checkpoints

`07-testing-strategy.md:33–47` gives planned paths under `test/`, and
`99-execution-plan.md:18–34,51–57,79–83` permits continuation when one unit
blocks. Only Room's inherited size case has a defined isolated discovery
policy. Root tier discovery includes untracked `.test.ts` under `test/`
(`test/test-tiers.ts:36–54`); a scoped run cannot keep such a RED out of a
later complete gate. This is a risk for any candidate awaiting proof or exact
oracle approval after its new test is frozen.

### PF-008 — T-133's named source is a known refusal, not an established positive witness

`07-testing-strategy.md:19,41` and `99-execution-plan.md:54` require a positive
placed-edge RED. The current evidence for the original #133 witness is a
zero-byte fallthrough and a rejected 261 → 264 B substitution
(`../predicate-proved-return/08-closeout.md:17–23`). The layout erases jumps to
the next unplaced target (`packages/compiler/src/machine/block-layout.ts:364–397`).
The named Boing Ball integration test checks a different tick-dispatch edge
(`test/rd05/boing-ball-branch-output.spec.test.ts:135–169`). Neither establishes
that a qualified placed `JMP` reaches the intended transform today.

### PF-009 — T-135's specified RED can pass on ordinary delivery

`07-testing-strategy.md:20,42` defines returned values, ordering, flags and
fallback, but it does not tie the requested RED in `99-execution-plan.md:55`
to a reached call, exact linked shape and independently priced win. Staging
can satisfy all of the behavior expectations. The producer moves the store
and removes the reload/store pair
(`packages/compiler/src/machine/optimization-argument-delivery.ts:114–134`);
the saved output journey checks results and effects, not that occurrence
(`test/rd08/optimizer-saved-output.spec.test.ts:424–450,479–501`). Some async
or alias controls can also reject before reaching the call-occurrence observer
(`packages/compiler/src/services/size-observer-low-byte-composition.ts:593–605,637–665`).

### PF-010 — Existing VICE anchors are controls for unchanged routes

`07-testing-strategy.md:33–47,58–70` correctly requires active witnesses.
It lists an eight-trip `balanced` fill for ST-01
(`test/rd08/finite-loop-invariant-load-vice.spec.test.ts:27–35,53–74`), a
partial-array suite that checks the supplied element in `none` for ST-05
(`test/rd04/partial-array-construction.spec.test.ts:9–44,64–75`), and a
Boing Ball contract replay of the twin or `none` for ST-08
(`test/rd05/boing-ball-contract-vice.spec.test.ts:64–106`). The execution
checklist already requires the winning Boing Ball hash. The anchors do not
provide that replay, a candidate-active single-trip trace, or an optimized
initializer test with seeded omitted bytes.

### PF-011 — T-155 lacks a check for observers of the omitted startup call frame

`03-01-proof-units.md:60–70` and `07-testing-strategy.md:22` preserve the
initializer store and effects but do not distinguish removal of the startup
frame from a final-SP check. Cooperative startup selects between inline
instructions and `JSR` (`packages/compiler/src/layout/startup.ts:474–492`).
The call places two live bytes on page one when the store executes
(`spec/11-memory-model.md:264–271`). A retained NMI may enter during that
interval. Programs without generated NMINV installation do not acquire a
stock-predecessor condition (`spec/15-platform-profile.md:284–289`). A change
in in-flight SP is not by itself a semantic failure. What is missing is a
proof that no covered handler, stack access, or timing obligation can
distinguish the changed frame or a new canary result.

### PF-012 — Boing Ball's capture replays cannot prove startup admission

`03-02-workload-closure.md:29–39` and `99-execution-plan.md:82,88` name the two
known writable retained-NMI replays. The
[parent capture result](../boing-ball-parity/99-execution-plan.md#captured-value-proof-outcome)
shows why the difference is observable: the public image records `$19` and
`$A7`, while the shorter contrast records `$5A` and `$87`, even though each
handler returns with CPU state restored. Passing those two schedules does
not prove that a new sequence cannot move an effective capture past a
different legal arrival. The no-hook program has no stock-only entry condition
(`spec/appendix-c64.md:263–269`).

### PF-013 — M1 replay and acquisition RESTORE controls are conflated

`07-testing-strategy.md:24,45` and `99-execution-plan.md:93` imply an existing
M1 `RESTORE`-key journey. `test/m1/vice.spec.test.ts:105–131` runs a fixed
joystick trace and checks return to BASIC using the manifest's `none`
setting (`examples/m1/blend65.json:5–10`). The parent recorded an explicit
M1 `size` replay and separate acquisition PHP/PLP and returning `RESTORE`
scenarios (`../acquisition-size-gap/99-execution-plan.md:78–105`).

### PF-014 — Checklist task state and owner closure are easy to conflate

`99-execution-plan.md:18–26` marks `[~]` when implemented but resumes the
first in-progress ready unit. This leaves started baseline, test-authoring
and review tasks without a clear marker. “Close T-…” in 2.2 can also be
misread as owner completion before the 2.3 and 4.1 checks. The closure map
requires the original owner acceptance criteria.

### PF-015 — T-152's cross-join cost gate does not distinguish arm cycles or mode

`07-testing-strategy.md:21` and `99-execution-plan.md:56,64,72` require both-arm
behavior and cite 27 B / 5 stack bytes. The parent
[cross-join gate](../cross-join-nmi-consumption/08-closeout.md#what-closes-it)
also requires cycle evidence on all four cooperative profiles. The current
`none` case pins a 61-clock path maximum; the `balanced` matrix pins stack on
all four profiles and body bytes on PAL/6581
(`test/rd08/nmi-residual-forms.spec.test.ts:677–692,727–767`).
A 27 B candidate can still regress an arm through a taken-page or wrapper
change. Without a mode-bound linked cost oracle, the test can count a trace of
a different generated route. Scope the stack number to the bounded entry,
since unrestricted external aggregate stack use remains unproved
(`spec/15-platform-profile.md:267–279`).

## Resolution ledger

**Authority: AI — delegated by `--auto-design`.** Policy version 1; root
invocation `optimization-closure-preflight-2026-12-11-04381aa7`. Eligible
choices below refine verification, sequencing and documentation inside AR-01–12.
The objective is a verifiable path to the ten existing closure obligations
with independent, green checkpoints. This ledger records the selected
corrections before the user authorized applying them. Exact oracle changes, changed product contracts, and the
proof-only Room producer's production authority remain reserved.

Five independent review clusters covered the thirteen dimensions. The
platform reviewer covered the interrupt and platform lens; the grounding and
fit reviews and lead checks covered compiler semantics, evidence compatibility
and test selection. A separate blind challenger reviewed the major batch and
identified PF-015. The strongest common counterargument was that the plan
already includes broad evidence and admission rules. Those rules prevent
waivers but do not identify the concrete failing witness or supply a
discriminating candidate test. The challenger classified PF-002 and PF-010 as
minor because the parent cadence and active-witness requirements already bind.

### Major findings

<!-- prettier-ignore -->
| Finding | Selected correction and rejected shortcut | Condition to recheck |
|---|---|---|
| PF-001 | List mandatory input and candidate-dependent input, Boing Ball and Room pins in the protected matrix and target gates. Qualify the exact successor with independent witnesses before requesting the smallest affected diff; retain old entrants, `none`, and all unaffected controls. Waiting for generic Phase 1 inventory can miss a known unavoidable conflict or discover the VICE test abort too late. | Independently qualified replacement and exact permission for each assertion that must change; unchanged conditional pins need no exception. |
| PF-003 | Place a final mutation barrier before final receipts. Keep preliminary runs as checkpoint evidence and bind closure to compiler checkpoint, mode, profile, relevant proof inputs, actual selected PRG SHA-256, and candidate ID. Replay affected admissions, reviews and runtime receipts after invalidation; run the complete gate on the resulting final checkpoint. Recipe IDs alone cannot detect a late change. A separate receipt tracking system is unnecessary. | A subsequent compiler, proof-input, oracle, or selected-artifact change invalidates the dependent final evidence. |
| PF-004 | Map the original DEF-16 guards before shared changes and reconcile the same map at close. Separate recipe enumeration, reference reuse, reported candidates and internal loops; require a loop-bearing witness or exact recorded authority for a superseding rule. A green byte budget or loop-free count cannot close the attempt-bound question. | Documented superseding authority plus a discriminating count, or leave the original obligation open. |
| PF-005 | Require the parent decision on the exact Room terminal production tuple before task 3.2.3 can implement it. Proof-only measurement and other ready Room units continue. Keep final adjacency, sole entry, truthful evidence and the full contract-visible observer check; generic approval of work in an existing file cannot replace the parent decision. | A specific pre-code approval for the priced terminal design and its proof boundary; no decision implied by a successful probe. |
| PF-006 | Separate public source-to-store debug lookup and unchanged reader/validator compatibility from linked interval byte and nominal cycle accounting. Use an existing truthful owner if the end-to-end probe supports it. A fabricated entry, empty range or duplicate per-source charge cannot supply the evidence. | Demonstrate a compatible public writer-to-reader path, or record the proven need for reserved schema or consumer authority. |
| PF-007 | Reuse Room's isolation pattern for frozen REDs that can outlive a unit: retain exact bytes and hash, run the exact case in an isolated proof tree, and activate it unchanged in normal discovery once green. A scoped shared-tree run is viable for uninterrupted RED → GREEN work but cannot protect other full checkpoints from a stranded RED. No test skip or discovery change. | Verify an intentionally failing test is absent from shared discovery, and the identical test becomes discovered and passes when activated. |
| PF-008 | Use the #133 fallthrough as a refusal control. Before freezing the positive, prove that its public baseline really emits the three-byte `JMP` for the specified predicate. Assert observable results, alternate entries and no complete-PRG growth. If Phase 1 finds no qualifying positive, keep the unit blocked. | Linked positive witness reaching the placed bridge; an unrelated branch or a passing fallback cannot substitute. |
| PF-009 | Freeze separate behavior and assembly/cost expectations on the named public call: earlier binding to the same formal home, no redundant staging reload/store, and a linked win against the fresh incumbent. Require a negative that reaches the delivery guard; keep upstream refusal controls separately. The historical six-byte delta and endpoint-only tests do not discriminate today's candidate. | A baseline RED that reaches the exact call and fails on shape/cost, plus a reached interim-home or flag veto. |
| PF-011 | Require an initializer frame/interrupt observation proof and a reached contrast for any permitted observer sensitive to the omitted frame. Retain the call when external observation cannot be excluded within the governing contract. Identical final SP and accurate debug ranges cannot settle interim observability; different in-flight SP alone also cannot prove a defect. | Selected-route proof that omissions cannot cause a contract-visible state or timing change, or a more specific governing contract that excludes the observation. |
| PF-012 | Establish equivalence at every affected observable startup capture boundary for Boing Ball. Keep both legal `$0B` and `$DD02` replays as vetoes; hold qualified startup fixed for application-only work. Passing those schedules alone leaves other allowed arrivals uncovered. | Retain the existing startup unless the changed windows cannot produce different completed captures under the existing entry contract. |
| PF-015 | Specify the targeted and excluded modes before RED. Independently price the linked then/else paths including branch/page and wrapper terms, and execute genuine NMI on both arms across the four profiles. Keep the existing 61-clock `none` control and the `balanced` pins in force unless exactly approved. A byte/peak-only target cannot establish cycle parity. | Mode- and profile-bound paired behavior and linked arm-cost receipts; no claim about unrestricted external stack or physical timing. |

### Minor findings

<!-- prettier-ignore -->
| Finding | Selected correction | Condition to recheck |
|---|---|---|
| PF-002 | Use **Room byte gate — parent ST-10** and **Room cadence — parent 7.3.3/AR-7** consistently. Keep separate receipts on the same final hash, including the four independent sign-offs and same-active-wait rule. Fully qualifying every `ST-10` use could also work but is easier to misread. | Independent size and cadence receipts, including a late-wait rejection, with only the byte test subject to normal-discovery activation. |
| PF-010 | Label inherited VICE anchors as controls. Name candidate-active single-trip, seeded inline startup, and bounds-off Boing Ball `size` replays before implementation. For Boing Ball, record whether late publication ran or refused, and execute the bytes actually published. The generic active-path rule remains binding, and absence of an active witness blocks qualification. | Reached runtime paths and PRG digests in the scoped verification packets. |
| PF-013 | Name acquisition C/P/`RESTORE` on the actual acquisition image separately from the M1 source-oracle replay of explicit `size`. Keep the existing `none` M1 journey as a control. BASIC state restoration does not establish a `RESTORE` interrupt. | Separate recorded scenarios, correct selected modes and candidate hashes. |
| PF-014 | Define `[~]` as work started and `[x]` as that checklist deliverable verified. Use “implement” in 2.2 and distinguish verified measurement/residual tasks from closure of an unmet roadmap owner. Existing owner gates still decide closure. | Start/resume of a non-implementation task and a verified residual without marking the corresponding owner done. |

**Confidence:** High for the current pin, the Room authority, discovery,
receipt and route gaps. Medium for future candidate-dependent pins and startup
observers, which depend on the exact emitted candidate and entry contract.
**Hardening:** The challenger favored a final mutation barrier over a separate
invalidation system, narrowed two issues to minor, and added the per-arm,
mode-bound T-152 cost gate. Reviewer and challenger feasibility claims remain
bounded by the baseline evidence above.

## Dimension coverage

| # | Dimension | Surviving findings |
|---|---|---|
| 1 | Ambiguities | PF-002, PF-005, PF-014, PF-015 |
| 2 | Implicit assumptions | PF-004, PF-006, PF-008, PF-011, PF-012 |
| 3 | Logical contradictions | PF-001, PF-002, PF-013 |
| 4 | Completeness gaps | PF-001, PF-004, PF-006, PF-011, PF-012, PF-015 |
| 5 | Dependency issues | PF-001, PF-003, PF-004, PF-005 |
| 6 | Feasibility concerns | PF-004, PF-005, PF-006, PF-008, PF-011, PF-012 |
| 7 | Testability | PF-002, PF-007, PF-008, PF-009, PF-010, PF-013, PF-015 |
| 8 | Security blind spots | None in the audited scope; ST-12 is planned, not a result of this audit. |
| 9 | Edge cases | PF-002, PF-007, PF-009, PF-011, PF-012, PF-015 |
| 10 | Scope creep | PF-005: proof-only Room work needs the inherited production stop made explicit. No optional scope added. |
| 11 | Ordering and sequencing | PF-003, PF-004, PF-005, PF-007. The formal specification-before-production order is present. |
| 12 | Consistency | PF-001, PF-002, PF-013, PF-014 |
| 13 | Codebase alignment | PF-001, PF-003, PF-004, PF-006–PF-012, PF-015 |

## Iteration 2 verification

The user authorized applying the documented corrections and rerunning
preflight. The 19 baseline controls above are reused: the compiler, test
corpus, example inputs and frozen authorities are unchanged. No execution
task or new candidate was qualified during the rescan.

| Check | Result |
|---|---|
| Plan structure and references | All eight input documents present, 46 local links resolved, 34 existing file references resolved and five test paths explicitly planned. Room byte and cadence labels are distinct. |
| Task integrity | 33 unique tasks, phase counts 4/15/9/5, and 0 verified. Independent specification sessions still precede production sessions. |
| Directed selector dry run | All 14 named affected root paths selected: nine integration and five serial VICE, including saved output and the Room actor replay. This checks discovery, not execution. |
| Exact frozen-test isolation | The real root classifier found no case with the frozen Room test outside shared discovery in an isolated proof tree. It classified an exact copy under `test/` as integration with its unchanged SHA-256 `a48c18737ccfe1594beed70215c9eaa03f2d8ab3a15f20e72949b42cd2fc9c4c`. This exercised discovery without activating the test in the repository. |
| Expert authority | The immutable content ID resolves to a commit. The live router SHA-256 is `0760ec9d73fc7ed0e8575eb22d3fa9e5bdd2388d27b3989233239342c0b35ad8`, matching the active 2.0.4 release record. |

### Iteration 2 follow-up findings

| Finding | Evidence and correction applied |
|---|---|
| PF-004 (reopened) | The first rewrite could refresh the map before a new composition changed the attempt count. Task 4.1.1 now requires the final loop-bearing replay and map refresh after composition; later attempt-affecting fixes invalidate both. The map counts applicable post-frontier attempts even when they do not produce a reported contender, or cites authority to exclude them (`packages/compiler/src/services/services.ts:623–644,678–696,881–902`). |
| PF-007 (reopened) | The first rewrite isolated new RED files but could still strand a compiler candidate that fails an old pin or a provisional Room activation after a full-gate failure. The candidate and provisional activation now stay in the isolated proof tree until the gate passes. A failed gate returns independent work to the last green shared tree, with requalification before reactivation. Committed tests stay in force. |
| PF-008 (reopened) | The first correction could establish a linked baseline `JMP` without requiring the candidate to remove it. ST-02 now requires the same reached edge to return the constant directly (the parent example is `LDA #$02; RTS`), with separately checked behavior and no PRG growth. |
| PF-009 (sequencing refinement) | The first correction put new-guard reach evidence in the pre-implementation specification task. That task now freezes observable fallback only; verification of the implemented guard and mutation evidence occurs in 2.3.3. Earlier refusals cannot satisfy it. |
| PF-016 — Minor: T-135 eligible shape | The original owner allows an early store or register-held late delivery, but the first ST-03 correction specified only an early store. Phase 1 now selects the viable shape before authoring RED. Both routes require the same bound formal, linked savings and a reached guard (`../early-raw-argument-delivery/08-closeout.md:37–45`). This keeps the original alternatives and does not qualify either by assumption. |
| PF-017 — Minor: T-145 mode authority | The first pin table grouped T-145 with shared work that could affect other modes. The T-145-only path now explicitly protects other acquisition PRGs byte-for-byte; shared T-135/DEF-16 work must have its own admitted mode scope. Neither an exact test change nor `size` evidence authorizes a mode change (`../acquisition-size-gap/99-execution-plan.md:10–16`; `packages/compiler/src/services/services.ts:1113–1135`). |

The user authorized the documented plan fixes and a rescan with `--auto-design`.
**Authority:** AI — delegated by `--auto-design`, policy version 1, invocation
`optimization-closure-preflight-rescan-2026-12-11-13e44b19`. The follow-up
decisions preserve the original ten-owner objective and repair dependent
sequencing and testability within it. Refreshing only the reported winner
inventory would still miss unreported work. Moving just the RED test would
still leave a failing old pin in the shared tree. The corrections keep
existing records and proof-tree tooling. Reopen if a change can bypass
the final attempt census, enter shared discovery without passing qualification,
or change a protected route or mode without its required evidence and authority.

## Revised plan traceability

| Finding | Revised plan evidence |
|---|---|
| PF-001 | The [pin inventory](03-02-workload-closure.md#candidate-packet-and-known-protected-pins) names mandatory acquisition and conditional input, Boing Ball and Room conflicts. Independent proof precedes exact permission and the affected protected checks. |
| PF-002 | The [test specification](07-testing-strategy.md) separates parent ST-10 from parent 7.3.3/AR-7 and makes the same active wait and fourth-frame sample observable. Task 4.1.2 binds them to the same hash. |
| PF-003 | The [final evidence gate](03-02-workload-closure.md#final-candidate-evidence) invalidates dependent receipts after mutation; tasks 4.1.1–4.1.5 order the combined closeout. |
| PF-004 | The [DEF-16 gate](03-02-workload-closure.md#def-16--current-whole-input-closure) requires the Phase 1 map, final attempt census and a refresh after any relevant change. The historical numerical bound is neither assumed nor waived. |
| PF-005 | [Room admission](03-02-workload-closure.md#ledge-room--t-304--def-21) and task 3.2.3 preserve proof-only work pending exact parent pre-code authority. |
| PF-006 | The [initializer proof](03-01-proof-units.md#t-155--partial-initializer-startup-inlining) separates debug lookup and unchanged reader/validator compatibility from linked interval costs. |
| PF-007 | The [isolation rules](07-testing-strategy.md#frozen-red-isolation) and tasks 4.1.2–4.1.4 preserve a green shared tree through blocked diffs and provisional byte-test activation. |
| PF-008 | The [predicate proof](03-01-proof-units.md#t-133--predicate-proved-return), ST-02 and task 2.1.2 require the actual placed baseline `JMP` and an independent direct-return assertion on that same reached edge. |
| PF-009 | The [delivery proof](03-01-proof-units.md#t-135--early-argument-delivery) and tasks 2.1.3 and 2.3.3 separate the blind fallback oracle from the reached implementation guard and mutation evidence. |
| PF-010 | The [test matrix](07-testing-strategy.md#test-slices-and-commands) distinguishes existing controls from the required candidate-active serial witnesses and verifies the actual Boing Ball publication route and bytes. |
| PF-011 | The initializer proof requires an omitted-frame observer check, a reached contrast and incumbent fallback when contract-visible state or timing cannot be proved unchanged. |
| PF-012 | The [Boing Ball gate](03-02-workload-closure.md#boing-ball--t-168) requires proof across affected capture boundaries; the two retained-NMI schedules only veto non-equivalent results. |
| PF-013 | ST-07 and task 3.3.1 separate acquisition carry/status/`RESTORE`, M1 `size` and the existing M1 `none` control. |
| PF-014 | The execution checklist defines the started/verified state and separates measured task completion from original owner closure. |
| PF-015 | The [cross-join proof](03-01-proof-units.md#t-152--cross-join-nmi) and ST-04 require declared modes, genuine both-arm witnesses and linked per-arm cycles across all four cooperative profiles, with separate CPU, ROM and emitted-route costs. |
| PF-016 | Phase 1 selects early retargeting or proved late delivery before the public shape oracle is frozen. |
| PF-017 | The pin inventory preserves every non-`size` acquisition artifact for T-145-only work and requires separate mode authority for shared candidates. |
| PF-018 | The cross-join packet keeps coherent capture and live storage for all applicable predecessor uses, but requires NMOS page-safe pointer placement only for a link used by an indirect chain jump. The exclusive route ends in `RTI`; vector restoration accesses the saved bytes directly (`spec/15-platform-profile.md:252–258`; `packages/compiler/src/machine/lower-c64-interrupt.ts:355–393`). |

## Final verdict

The full rescan covered all thirteen dimensions. The bounded follow-up rechecked
the DEF-16 attempt census and isolation recovery (PF-004/PF-007), the
discriminating linked RED and guard sequencing (PF-008/PF-009), and the
target-mode and interrupt proof clarifications. The specialist's final minor
finding, PF-018, was corrected and checked against the exclusive restore
and indirect-chain contracts. The stronger alternative of imposing the same
page constraint on every saved pair would reject legal direct restoration.
No remaining finding, waiver, new owner, or scope exception was identified.

**Disposition:** 11 major and 7 minor findings resolved in the plan.
Independent challenge confirmed that the final census counts actual relevant
attempts, that blocked candidates and provisional discovery stay isolated,
and that ST-02 and ST-03 discriminate the intended paths. Confidence is high
for plan readiness. The public placed-JMP witness, actual attempt counts,
candidate bytes and cost, interrupt equivalence, and final Room cadence
remain execution evidence. Exact oracle edits and the reserved terminal
production decision still require their own proofs and authority.

The feature roadmap records **Plan Preflighted**. Execution admission is
pending; **0/33** execution tasks are verified.
