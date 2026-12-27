# Execution Plan: Slither expert-cost recovery (DEF-7)

> **CodeOps Artifact Schema**: 1
> **Feature**: blend65-v4 · **Created**: 2026-12-15 01:19
> **Progress**: 52/77 tasks (68%)
> **Reasoning**: high — selection, storage and proof changes touch every optimized program.

## Overview

Seven phases; after Phase 1 the tasks run in the AR-29 order below, not in phase order. Each task cites its design (`03-xx`) and its ST-cases
(`07-testing-strategy.md`); spec tasks precede implementation tasks.

## Implementation Phases

| Phase | Owns | Exit |
|---|---|---|
| 1 Optimizer foundation | 03-01 | ST-1..ST-6; full gate |
| 2 Storage sharing | 03-02 | ST-7, ST-8, ST-23, ST-25; full gate |
| 3 Values and layout | 03-03 | ST-9..ST-12 |
| 4 Structs and loops | 03-04 | ST-13..ST-16 |
| 5 Arithmetic | 03-05 | ST-17..ST-20 |
| 6 Size transforms | 03-06 §1 | measured gap closed or filed |
| 7 Requalification | 03-06 §2–3 | ST-21, ST-22; full gate |

## Work order after Phase 1 (AR-29)

Task numbers and phase ownership stay as they are; only the order changes.

1. 2.3b, build speed (closed 2026-12-22 with measurements, no compiler change).
2. The code that dominates `main` and `resetBoard`: 3.1, 3.2 and 3.4, then 4.1–4.4 (record results,
   fixed borrowed addresses, induction, fill loops), each behind its spec witness.
3. Draft the Slither input contract from 7.1 (valid screen positions) and bring it to the user before
   the checkpoint: without it `balanced` keeps `none` and cannot meet the gate.
4. **Checkpoint:** Slither `size` below about 1,600 code bytes by the frozen gate's accounting (2,077 at
   `718e3bca`, limit 790). If not, stop and rethink with the user before any further task.
5. 2.1, 2.2 and 2.4: required for the 18-byte home limit (`08-gap-attribution.md`, function storage), and
   earlier if 3.3 needs their homes. Then 3.3 and the remaining tasks in phase order. The 2026-12-22 audit accounts for all 1,287 excess
   code bytes (`08-gap-attribution.md`) and forecasts 1,230–1,450 at the checkpoint.

## Scope freeze (2026-12-25)

Between 2026-12-17 and 2026-12-25 the checklist grew from 44 to 72 numbered tasks while the finished ones went from 10 to 38, and none closed after 2026-12-23. From now on:

- No new tasks enter this plan. New findings get one line in `notes/after-slither.md`. Only a wrong result, or a valid program that stops building because of our own change, goes ahead of the planned work.
- A task closes when its main goal is committed and verified. Leftovers move to the notes and do not keep it open.
- The joint run contains only the comparison repair, the two small repairs, memory sharing and the layout repair (A-30). The fallback for layout errors and the price of borrowed zero page wait.
- After the start-up patches are in, the open tasks are ordered by what they bring for Slither, and tasks that bring little are proposed to the user for removal.

**Approved additions to the scope (user, 2026-12-26, AR-52 and AR-53):**

- The pointer form of walking loops (4.3) may be built although only Slither gains so far; it counts as the same technique as the index form.
- Three working rules from #281: findings, reviews and approvals of a unit go into one documentation commit, and questions to the user are bundled per unit; random programs run against every new optimization before its commit; a small script prints the gap per routine and program from real builds and replaces hand-kept tables.
- **Order changed (AR-54):** after the known-values unit and the walking-loop slices, ordinary games become optimizable first (A-2, A-14, A-44: raw hardware access in the frame loop, the address of a placed constant). Second program: the lunar lander of #282. The remaining Slither work follows after that.
- **Sealed program (#284, delivered 2026-12-26; hand-written version in #285):** the folder `blend65-sealed/` beside the checkout is closed to everyone who works on or reviews the compiler, also for searches. Only the numbers printed by its `check.sh` may be used. Start at `683c53e4` (loaded / code / zero-page bytes, compile time): `none` 7,887 / 7,464 / 4, 7.1 s; `size` 7,375 / 7,012 / 13, 33.8 s; `speed` 7,439 / 7,042 / 16, 30.4 s; `balanced` as `none`, 29.6 s. All four passed its replay. SHA-256 of the packed folder before #285: `14424c22a3f672f9d72018d1a73f2abb28f4122720170eb8417b8a0e5eca83b5`.
- **Hand-written version of the sealed game (#285, 2026-12-26):** 1,471 loaded, 1,081 code, 4 zero-page bytes, and it passes the same replay. Against that `size` needs 6.5 times the code (7,012 B) and 5 times the file (7,375 B); Slither stands at 1.7 times (1,335 against 790 B). Cycles are not part of the table. Slither therefore understates the gap of an ordinary game. New SHA-256 of the packed folder: `b0267b38ed53888468ddd095497fdb13225becc64e4c38e39b63beba2579b659`.
- **Ranked by comparison from now on (AR-55).** The lunar lander rewritten by hand goes from 4,923 to 1,268 B (`codeops/techniques/trials/lunar-lander.md`); 74% of our listing is avoidable. Largest rules: array addresses split into base, variable and constant (1,175 B), arguments in registers or left out (466 B), shifts and multiplications by constants (425 B), equal work joined (326 B), value ranges for width and sign (318 B), constants finished after placement (202 B). The walking-loop slices take none of its loops as they stand, because every walk starts at a run-time address.
- **First rules from the comparison (2026-12-26): simplify the IL before code generation.** Prototype on `683c53e4`: constants finished in advance, equal values worked out once within a block, constant index parts moved into the place path. Own code of the lander 4,923 → 4,205 B (`speed`) and 5,583 → 4,833 B (`size`), about 20% of the gap; the fourteen units 4,427 → 4,063 B over 28 builds, about 12% of the gap; Slither 1,416 → 1,356 B; Ledge Room, Boing Ball and `m1` unchanged; no program grew. Reuse across blocks brought nothing and is left out. Being made real in two patches: first leave out code after an endless loop (about 584 file bytes in most units with fixed data), then the IL step. Next candidates: 8-bit calculation when the high byte is known to be zero, functions called once joined into their caller, values kept in registers.
- **Walking loops move to the IL (AR-56, 2026-12-26).** The pass over placed machine code works in two of its four witnesses (`records` 122 → 34 B of own code, `two-stores` 61 → 22 B) but changes no game except Slither. The existing `machine/lower-induction.ts` takes 4 of the 25 functions with a loop in the five games; most others are refused because a function has more than one jump back, and the lander's `tile` and `glyph` because their index is `base + i`. Next: compare our loops with the hand-written ones over units, games and witnesses, then a prototype. `none` stays byte-identical.
- Not adopted from #281: comparing code bytes in `size` (R8.9 puts resources directly after loaded bytes), a separate fallback per region, and counting microbenchmarks as a real program. Sorting the open issues follows after Slither.
- Independent programs are requested in #282 (open example) and #283 (sealed final check; compiler authors do not read its source).

**Order from 2026-12-26** (count in `08-gap-attribution.md`): finish 6.1d step A; then 3.3 with 4.2, 4.2b and 4.2c; 3.4 with 4.3; 5.3 with the truth part of 5.3b; 3.4c, 3.4d and 6.1b; 2.4; the last routine limits (6.1, 6.2); 6.1d step B (NTSC); phase 7.

**First step, design reviewed 2026-12-26** (`known-values/design-step1.md` in the runtime folder; independent second opinion followed). The listing accounts for 267 B, not 314. Built in units, each committed on its own: **A** facts about A, X and Y inside one function, with one general check on the final code instead of a check per pattern (second program: Boing Ball `speed`); **B** constant records built directly in their destination, if A does not already cover it; **C** facts across calls. The border address chains (62 B) and the loop counter (12 B) move to 4.3, which rewrites those loops. Fixed result destinations (48 B) and the returned pixel address with its mask (30 B) wait until a second real program gains; none exists in `examples/`. The user decides about an exception if none turns up. **Unit A witnesses, frozen before the implementation is final:** `test/rd08/repeated-constant-loads.spec.test.ts` (`7d15ba6dd212…`, 6 RED and 50 green on `683c53e4`; also holds the raster ceilings for all 63 phases) and `test/rd08/repeated-loads-raster-vice.spec.test.ts` (`7c51b2d32291…`, 4 of 4 in VICE on `683c53e4`). Interim result, not committed: Slither 1,402 B, Boing Ball `speed` code 624 to 582 B. Reviews found three timing and firmware gaps (TP-4811 to TP-4813) and five code points (RV-4861 to RV-4865), in repair. All reviews done 2026-12-26: code and platform findings closed, no wrong output. The machine-code review (MC-4811 to MC-4814) leaves work for the next unit, together with B: apply the function order to the final candidate as well (232 cycles in `resetBoard`; the unit is still 418 cycles faster there than before), 28 B of stores to compiler temporaries that nobody reads any more, 13 B of values still held, and 18 B for facts across calls. `incrementScore` (47 B) is now within its limit.

**Unit A done 2026-12-27 (known values in A, X and Y; PAL profiles only).** `machine/known-values*.ts` removes loads, stores to compiler temporaries and tests whose result is already known; `known-values-check.ts` proves every changed function again independently. A build with the change may only replace the build that wins without it when the mode's own rule finds it better, in every mode; a refused one is recorded with its reason. Result on `23b5998a`: 218 of 569 optimized builds smaller, 351 equal, none larger; one component rise (`ordered-screen-fill` in `size`: zero page 6 to 7 for 850 to 848 B); no known time worse or lost; `none` identical. Slither 1,416 to 1,335 B of own code (file 1,483 to 1,402 B), Boing Ball `speed` 371 to 335 cycles on its measured path, Ledge Room 1 B, the fourteen units 46 B over 28 builds, the lunar lander nothing. Gate: 588 compiler files (264 of them again after the last repair), 455 host files, the CLI and editor packages, and 78 VICE files including the Slither replay in four modes. Reviews closed: RV-4906 to RV-4910 (selection when a memory-sharing build and a rewrite have overlapping times; the reasons in the record). The twelve fixed-test edits of AR-57 are applied as approved. VICE showed three more fixed tests that needed an edit (AR-58), and two internal ones with the exact build name; no wrong program. New permanent test: `test/rd08/random-programs.impl.test.ts` compares generated programs in all four modes with an interpreter of the language rules; no wrong result in 172 builds of the final version. It covers no signed types, multiplication, division, `while`, interrupts or timing, and the change was never selected in `balanced` there. Not in this unit: NTSC (step B), builds that needed a second attempt (A-51).

**Moved to later (user, 2026-12-26):** 2.2b, 2.3, 3.2, 3.4b, 4.4, 4.4b, 5.2 and the table half of 5.3b. They bring no measured saving for Slither. Their full text is in `notes/after-slither.md`; their witnesses stay uncommitted.

## Phase 1: Optimizer foundation

- [x] 1.1 Spec author: ST-1..ST-6 witnesses; record RED. ✅ (completed: 2026-12-15 15:05)
- [x] 1.2 Burn down whole-program refusals: unknown-address reads with the protected-state proof, constant element addresses of globals, then Slither's next refusals (03-01 §Implementation Details, AR-8, AR-17, AR-18). ✅ (completed: 2026-12-15 14:57)
- [x] 1.3 Group search with recorded timings and memory (03-01 §3, AR-7, AR-15), built only if 1.2 ends on a correct refusal that still discards unrelated functions; it then gets its own failing witness. Otherwise close it with that evidence; either way it adds ST-2 as an implementation test with an injected fault. ✅ (completed: 2026-12-15 15:10)
- [x] 1.4 Region cycle cover for non-returning programs (03-01 §4, AR-9), with a pure witness (ST-4a); fixed-address reads of placed objects through the protected-write comparison (AR-22); Boing Ball's whole-program refusal in `main` (see 1.3 result). ST-4 itself goes GREEN with 4.3. ✅ (completed: 2026-12-16 06:40) Note 2026-12-21: the tick covers the region cover and AR-22 work only; Boing Ball `main`'s refusal ("Raw indirect calls, control flow, platform or asynchronous observations remain unproved") is unchanged at `718e3bca`; its three causes are A-2 in `notes/after-slither.md`.
- [x] 1.5 Known-register propagation; MC-001 (03-01 §5). ✅ (completed: 2026-12-16 12:40)
- [x] 1.5b The borrowed-field observer accepts a Y proved on entry to the read's block (03-01 §5, MC-702):
  a failing observer-level witness first (a borrowed read in a non-entry block whose predecessor
  selects Y; a disagreeing-join negative), then the block-entry proof over every predecessor, external
  entry, call and clobber. ✅ (completed: 2026-12-16 12:40)
- [x] 1.5c Raw writes under loop-free branches no longer force the fallback (`branch-raw-write-selection` + VICE). ✅ (completed: 2026-12-16 12:40)
- [x] 1.5d A routine shared by several records keeps its pointer parameter under the named-borrow proof (two-record ST-5). ✅ (completed: 2026-12-16 12:40)
- [x] 1.6 Qualify existing time-shared candidate homes (AR-10; ST-6). Keep the optimized proof reference unchanged. Implementation pair on independently lowered and closed constructions: distinct requests access shared bytes with disjoint proved occupancy and the observers accept them; an access where the other request lives is refused by the ownership proof. Repair only a demonstrated current-path defect; general reference narrowing needs a measured consumer and belongs to 2.2. Record the exact supported boundary, not blanket AR-10 completion (re-scoped 2026-12-16, design-challenger) ✅ (completed: 2026-12-16 16:30)
- [x] 1.4b Known cycles for real counted loops, so `balanced`/`speed` can price programs such as Slither's harness (MC-1701). Diagnosis (2026-12-16, instrumented walker on Slither): five independent blockers, each a general defect with its own non-Slither witness, spec first; unknown stays unknown wherever a step is unproved. Closed 2026-12-21 (Phase 1 exit measurement): every subtask done; borrowed fills now price (ST-4f 8/8 at `718e3bca`, 1.4b.5's "parameter/borrowed pointers remain" is out of date). Slither's harness is still unpriced, by 1.4w (sound refusal) and 1.4t (proof budget), not by a 1.4b blocker.
  - [x] 1.4b.1 Full-range loop facts for cycle accounting: `byte` and `word` counters, constant start and bound, constant step `k`, trips `ceil((bound - start) / k)`, no counter wrap (`start + trips * k <= max`); a separate query so existing fact consumers are unchanged; attached to every build including `none` (witness ST-4b).
  - [x] 1.4b.2 Exact pricing of the emitted test and update shapes, including the `INC lo; BNE; INC hi` carry (design: independent challenge, then ST-4b).
  - [x] 1.4b.3 A `SED` closed by `CLD` before any branch, call or loop disables only what it can reach, not every loop in the program (witness: a BCD counter beside a priced loop).
  - [x] 1.4b.4 A program whose `main` ends in a call to a routine that provably never returns is measured on steady-state regions, like a `while (true)` in `main` (witness: game loop inside a called routine).
  - [x] 1.4b.5 (placed-object word pointers done with 1.4b.2; parameter/borrowed pointers remain) Stores through a pointer formed from a parameter or placed object inside a counted loop are proved disjoint from the counter by an existing object proof (witness: borrowed-buffer fill).
- [x] 1.4c Apply the amended `balanced` rule (AR-23, RD-08 R8.7): only candidates with no regression against `none` compete. Spec witness first (a program whose no-regression winner loses one resource to a candidate that regresses against `none`); list every frozen oracle that encodes the old competitor set with exact old/new values for user approval before changing it.
- [x] 1.4d Emulator result reuse, step 1 (user, 2026-12-17, after design challenge): a report-only fingerprint of each emulator journey's inputs (artifacts and sidecars the test reads, test and helper code, external data, emulator/ROM/profile configuration, permitted environment), recorded without skipping anything; measure over the next full run how many journeys had identical inputs and how much emulator time that represents. Real reuse is a separate later decision (it would need a policy exception for development gates; the release gate always runs live). Batching rule: one full gate per group of related units, directed and affected checks in between.
- [x] 1.4e Changed-files-only emulator gate for development commits (user, 2026-12-18): a build-only pass fingerprints every VICE journey without starting the emulator; a file runs unless every journey of its last recorded full pass is rebuilt identical; the report separates freshly executed from relied-on passes. Releases (`test:full`) always run every file. Gates also fail fast (emulator only after a clean host tier) and executors run the whole package suite before every handoff. Record the policy exception in `AGENTS.md` after review.
- [x] 1.4f (measured, not adopted, 2026-12-18: warp saved 7% on 12 files, parallel builds gave no repeatable gain, 11 display files needed normal speed, and one takeover failure was unexplained; reverted, evidence in `notes/1.4f-emulator-speed-results.md`; compiler build time is the dominant cost, see 1.4g) Fast emulator tier without skipping tests (user, 2026-12-18). Measured on the last full run: 53 of 91 minutes were spent inside the emulator at real-time speed, because the harness passes `+warp` (fast-forward off), and most of the rest was serial compilation. Pilot `-warp` for automated runs (emulated cycles unchanged; check display capture and wall-clock timeouts), then parallel file workers with a cross-process one-emulator lock. Adopt only with identical pass results and measured before/after times on the same files. Releases still run every file.
- [x] 1.4g Compiler build speed (#261): profile the slowest builds (Ledge Room ~34 s; selection tests 100–240 s per file in the host tier) and remove the dominant cost without changing any selected output. Byte-identical artifacts across the corpus are the oracle. ✅ (completed: 2026-12-20)
  - [x] 1.4g.1 Batch provenance hash updates without changing a hashed byte (measured 2026-12-18: about 20–30% less build CPU; 336/336 artifacts byte-identical; performance review approved). A cheaper per-node walk was tried and reverted (about 4%, inside timing noise).
  - [x] 1.4g.2 Deeply immutable lowering receipts, machine programs and `WholeProgram`, so provenance checks compare identity instead of re-walking. Measured: each build hashes about 800 MB, 62% of it repeated machine-program observations per candidate and 21% `WholeProgram`. Decision 2026-12-18 after an independent design challenge: keep every provenance check (no check removal, no test-only checking: a failed check stops the build cleanly, and output depends on it); make checks cheap instead. Stage 0: measure what share of stand-alone machine walks is the shared source graph. Stage 1: one joint bound+layout walk at `shared-storage.ts:134-135,155-156` (no test change). Stages 2–4, ordered by stage 0: seal graphs where they are built (`WholeProgram`, then per-candidate source and optimization facts, then machine and binder) via a private bottom-up sealer, and let the walker stop at sealed subgraphs; immutable collections are Map/Set subclasses whose writers throw (threat model: accidental internal mutation). Stage 1 done 2026-12-19 (joint walk: 19–20% fewer hashed bytes, about 8–10% less CPU, 384/384 artifacts identical); stage-2 readiness: `WholeProgram` roots are frozen but 22–170 reachable objects and native Maps/Sets are not, so sealing needs construction changes. Byte identity across the corpus and deterministic byte/marker counts are the oracle; implementation tests that change from write-then-detect to write-throws are listed for approval.
  - [x] 1.4g.3 Seal `WholeProgram` and inventory so provenance checks reuse their observation instead of re-walking (estimated 15–25% of build CPU). Result 2026-12-19 (performance review): quick win, A, B1 and C implemented and approved as correct (every check kept; cut-off only at identity-compared sites; 408/408 artifacts identical); size-mode hash input fell 7.3% (Ledge Room) and 6.6–6.7% elsewhere, about 4.5% and 2.7–2.9% of build CPU. The estimate assumed registering existing frozen frontend data; the creation-only rule put the semantic graph out of reach. Decision: sealing for host speed stops here. B2 and D are not taken up, because their measured ceiling is small while the root stays unsealed, and further gain needs the semantic graph built through the factories. Fix round before commit: opt-in first-observation tracking (S1), test-only observation note (S3), identity-comparison contract in the related-check doc (S4), and the two file splits (`interrupt-context-publication.ts`, `interrupt-code-variants.ts`; `interrupt-ownership.ts` kept whole). Fix round closed 2026-12-19 by both reviews (308 directed, 21 + 18 editor, 45 boundary, 408/408 artifacts); verdicts recorded in `codeops/file-size-decisions.md`. Readiness 2026-12-19: roots are frozen, but 22–170 reachable objects and 10–148 native Maps/Sets per build are not, and sealing changes the detection contract (write-then-detect tests become write-throws tests, listed for approval). Re-sliced profile 2026-12-19: the provenance walk is 42% (Ledge Room) and 33% (others) of build CPU. Design challenge verdict, adopted: go for (1) an identity shortcut in the profile-compatibility check, which must never use the cut-off because it compares fingerprints alone; (A) a private sealer that follows exactly the walker's edges, with a prototype allowlist, sparse-array/accessor/typed-array rejection, cycle reporting, a test-mode assertion that nothing is registered after first observation, and a test-only integrity mode that re-walks sealed content at every check; (B1) seal `WholeProgram` except `indirectTargets`; (C) the walker cut-off, only where reference identity is also compared. (B2) converting `indirectTargets` follows the result-backing work, and its implementation-test amendments are recorded then. Inventory sealing (D) is not in this task: it first needs a late-registration rule. Threat model decided: accidental internal mutation; a deliberate `Map.prototype.set.call` bypass is out of scope and caught by the test-time integrity mode. Realistic saving about 10–13% of build CPU for Ledge Room and 4–6% elsewhere; acceptance is by deterministic byte/marker counts and corpus byte identity. Implementation starts after the 1.4h.2 commit. Originally: its own design note and review; taken up after 1.4g.2's last step (the `:660` receipt-and-capture merge) and a fresh profile confirm provenance's remaining share (estimated ~38% of build CPU after step 1, stage 1 and the shared receipt walk). ✅ (completed: 2026-12-20)
- [x] 1.4h Label-trusted execution context (decision 2026-12-18, after the Slither startup trace and an independent design challenge): code-stability, stack-safety, banking and vector separation proofs accept a typed store's own lowering label (owner, byte, span) plus the typed checker's proved index range, as the equivalence proof already does (AR-21), instead of re-deriving pointers from machine code. Carry the proved range onto the label; supply caller-owned result destinations from SFA provenance (labels with no `place`). Clears Slither blocker classes B (45 sites), A (8) and S (4) together. Spec witnesses outside Slither: struct-borrow and returned-record destination, affine borrowed offset, scaled word-array store.
  - [x] 1.4h.1 Proved index ranges on store labels (classes A and S; ST-4g (b) and (c)). Decision 2026-12-18: extend the existing per-use semantic-bound producer (`machine/lower-bounds.ts`, `semantic/fixed-loop-facts.ts`, `semantic/guarded-place-proof.ts`) with multiplication and stored/reloaded bases, and carry its conditional premises onto the label; no second range-analysis framework.
  - [x] 1.4h.2 Caller-owned result destinations (class B; ST-4g (a)). Decision 2026-12-18: SFA closure retains each call's actual result backing (direct object or subobject, anonymous caller-owned temporary, or forwarded caller destination) in its handoff with extent and stale-certificate checks, and the cycle query consumes that relation instead of decoding pointer instructions. SFA/ABI audit required.
- [x] 1.4i Apply AR-25: unchecked typed stores with a genuinely unbounded index take the AR-24 cost-proof assumption; record each assumed site as a costs entry of kind `assumption` (its own id, owner and source sites) and list that id in every relying cycles entry's `dependencyIds`, which already holds cost-entry ids. The same applies to AR-24 raw run-time-address writes, which today publish exact bounds with no visible assumption. Update the RD-03 costs schema text and validators to match. Spec witness outside Slither (ST-4h). Exit check: with the ST-4h bounds known, `speed` must not select a build slower than `none` (measured 2026-12-18 while unknown: `speed`/`size` 1,159 clocks against `none` 1,147 on the in-range input run); if it still does, that is a selection defect owned here. Approved oracle amendment (user, 2026-12-20, exact text): `test/rd04/stack-startup-stored-status-output.spec.test.ts:181` `/:(?:full|compact-unrolled|compact-looped)$/u` → `/:(?:none|full|compact-unrolled|compact-looped)$/u`, because `speed` now compares the published direct build; the selected-build and no-stored-status checks are unchanged (new SHA-256 `e9825b4e…`). Review fixes closed: RV-007..009, TP-2701 (including caller guards), plus the costs-element diagnostic found by the host gate. ✅ (completed: 2026-12-20)
- [x] 1.4j Route-matched `balanced` comparison: price each source region (decision edge, call summary, loop iteration) in every build and compare in place; a region passes when both are exact and no larger, or the candidate's maximum is at most the baseline's minimum; transforms that move code across regions merge into the enclosing region. Steady-state regions may then be non-exact. Keeps the adopted rule that distinct source routes are never merged into one range. Design challenge before implementation; spec witnesses with input-dependent routes. Done 2026-12-21: live host gate (all packages; root 442/444 files, only the Phase 3 RED witnesses failing); serial VICE route-safe-balanced, route-trade-balanced, unconditional-raw-read (approved amendment applied) and known-y-field-selection (182 tests); ST-4i green; `route-startup` `balanced` selects the 746 B build with a published route proof (startup −21, iteration −1088 clocks). Follow-ups filed: #271, #273, #274.
  - [x] 1.4j.1 Route-safe `balanced` comparator (decision 2026-12-19 after an independent design challenge). Defect found: today's comparison counts equal non-exact ranges as a tie and an endpoint-dominant range as a win, so a build can be ranked better while one route got slower (baseline routes {10, 20} vs candidate {15, 9}; `entry-path-cycles.ts:86–99,449–456`, `optimization-cost.ts:115–121,269`). New rule, for `balanced` only: a path passes when both sides are exact and the candidate is no larger, or the candidate's maximum is at most the baseline's minimum; touching non-exact endpoints are a fourth state (weakly no worse, not better, never a stable-id tie). `speed`/`size` keep their minimax comparison (R8.8). Steady-state paths may then publish ranges (`entry-path-cycles.ts:508`). No schema change. Measure first whether `rd08/entry-path-cycles.spec.test.ts:149–196` competitors become incomparable; any moved frozen value goes to the user as an exact edit. Spec witness ST-4i; re-measure Slither after 1.4h.2 and 1.4i. Clarified 2026-12-19 after a pre-measurement: the strict rule applies only to admission against the `none` baseline (AR-23's no-regression test); ranking among admitted candidates keeps the existing comparison, because every admitted candidate is already proved no slower than `none` on every route. Applying it between candidates made eight identical-range winners ([246,248] against `none`'s [874,876]) mutually incomparable and fell back to `none` (198 B instead of 119 B) in `rd08/entry-path-cycles` and `rd08/balanced-no-regression`; that is a loss, not a safety gain. Re-measure the frozen impacts under the clarified rule before implementing. Re-measured 2026-12-19: no public program changes its build (64/64 identical). Refined 2026-12-19 so no unsafe choice is admitted and no sound one refused: a path passes admission when both are exact and the candidate is no larger, or the candidate's maximum is at most the baseline's minimum, or both carry the identical symbolic formula over identical variable domains (equal on every route); the strict improvement may come from a better worst case once route safety holds (candidate exact 9 against baseline [9,10] qualifies). Expected to move no frozen value; confirm by replaying `entry-path-cycles.spec` and `balanced-paths.spec` before implementing. Slither `balanced` still keeps `none` (candidate 2,760 B against 3,260 B) only because its startup bound is unknown, which 1.4i addresses. Result 2026-12-20: implemented and reviewed (admission accepted as safe), but the combined host gate showed it refuses nine frozen root cases whose optimized builds are faster on every source route (`returned-byte-flags` ×4: 120 B [154,164] against 126 B [162,172]; `runtime-shift-result-delivery` ×4; `known-y-field-selection`: 36 B and 46–48 clocks better in all 64 route classes), because one aggregate entry-to-return interval merges different routes. Held out of the batch as a patch (`route-safe/held-1.4j.1/1.4j.1.patch`, SHA-256 `e26ed595…`) and ships together with 1.4j.2. Its range publication also makes `unconditional-raw-read-output` select a smaller, faster build (91/92 against 122/123 iteration clocks); that oracle amendment is decided when 1.4j returns, after an independent check (emulator clocks, byte identity with the `size`/`speed` builds, and the reason the test retained the direct output). Approved oracle amendment (user, 2026-12-20, exact patch `raw-read-amendment/amendment.diff`, SHA-256 `90f9610652be83e2…`, independently reviewed): `test/rd08/unconditional-raw-read-output.spec.test.ts` and `-vice.spec.test.ts` accept in `balanced` either the unchanged baseline or an optimized build byte-identical to `size` that reconciles with published totals, is no worse in bytes and every resource, has each route's worst case at most the direct best case, and is strictly better in one component. Applied with 1.4j.
  - [x] 1.4j.2 Per-region terms (source-edge leaves under loop, call and path nodes; per-anchor machine walk; merge detected by a broken anchor invariant; identical-fragment tie by instruction/placement digest; new `region` cost entry and decision `regionCycles`, in the same RD-03 schema edit as 1.4i). Built only once a spec witness shows 1.4j.1 refusing a build that is no slower on every route; otherwise closed with that evidence. Stays in this plan (AR-1). Trigger met 2026-12-20: the nine frozen root cases above are the witness. Acceptance: those nine cases pass; the ST-4i route-trade control still refuses; no costs entry moves toward unknown; the six affected root spec files join the standing regression matrix; placement-dependent branch clocks (known-Y, 46–48) are handled, not only deleted instructions. Design challenge first, because it changes the proof representation; the executor's `matched-route-proof.mjs` is a cross-check, not the oracle. Implemented 2026-12-20 (correctness review: no unsound admission; design challenge: accept after hardening). Decisions: (1) a decision whose condition depends on volatile, MMIO or interrupt-shared state is not route-correlated; the region it governs is one opaque leaf, so the promise stays per input including timing; (2) memory reads match only for a single certified home, read-only data or a store matched in the same walk; (3) the steady-state range publication changes three `route-startup_source` reports (`none`/`speed`/`size`: startup unknown → known, speed/size decisions reorder paths and list the now comparable `none` candidate) and is accepted. Coverage gap (helpers and expanded loops refuse whole programs) filed as #271. 2026-12-21: AR-28 contract (per input value); attribution showed the five frozen regressions came from an over-broad per-build dependency walk, replaced by a paired-observation fallback gated by forward taint from unpaired reads (correctness RV-301) and narrowed for indeterminate storage and placement-derived addresses (design challenge N1/N2). The 746 B startup winner drops three caller zero-page save reads (`$03-$05`) because it uses no zero page; accepted as the ABI's save-what-you-clobber rule, its entry fragment priced opaque (−21).
- [x] 1.4k Check whether `balanced` compares against the published `none` build: its baseline skips `tryBorrowedFill` (`services.ts:657–668`) while a published `none` build applies it. Fix if they differ. Result: they differed; `balanced` now compares against the direct build a published `none` uses (`services.ts`, `balanced-none-baseline.impl.test.ts`).
- [x] 1.4l Proof-budget accounting (found by the 2026-12-19 Slither startup trace). The shared whole-program execution-context recovery is charged again at every loop registration (about 243,000–292,000 work units each), so Slither's `resetBoard` loops exhaust the two-million-unit budget before their controls are walked and startup stays unknown. Charge an identical context recovery once per analysis budget and exact program/source identity, keep budgeting each per-use revalidation, every per-loop cost and the same finite cap; never assume a trip count. Witness outside Slither: a program with several counted loops after enough shared context to exhaust today's budget, whose loops then price exactly. Implemented 2026-12-19 (directed 362/362, mutations 8/8, 64/64 public PRGs unchanged; closure review pending). The earlier diagnostic startup ranges came from a pre-review compiler that still assumed `markPixel`; they are not evidence and no startup comparison is claimed. On the repaired compiler Slither startup stays unknown for two separate reasons, owned by 1.4m and 1.4n. ✅ (completed: 2026-12-20)
- [x] 1.4m Bounded values through program-written memory (found by the repaired 2026-12-19 trace). A typed store whose index is computed from program-written state, and passed through borrowed record arguments or call results, gets neither a proved range nor the genuine-unbounded assumption, so its writer keeps every protected-location obligation and the whole-program context does not close (Slither `markPixel`, `bitmap[offset] |= mask`, refused at the interrupt-vector check). Carry proved value ranges for program-written storage (every recovered writer stores a bounded value) and transfer them through borrowed aggregate arguments and call results, consumed by the existing typed-store/object-envelope proof. No new assumption, runtime check or source restriction. Spec author first: a non-Slither witness whose index comes from a record field written only with bounded values and passed to a callee, which then prices exactly; controls where one writer is unbounded or the value comes from I/O. Re-scoped 2026-12-20 after the Slither diagnosis (`stored-range-proof/slither-gaps.md`): Slither's `markPixel` can never get a proved range, correctly, because `p.x`/`p.y` come from unguarded volatile reads (`x=$8318` reaches `$0318`). Decision 2026-12-20 (platform audit, under the user's delegation): a volatile read alone does not make program-written plain RAM external input (Specification 4 `04-expressions-operators.md:501–530`, `12-intrinsics.md:180–183`: a volatile read returns memory contents and keeps its access, it does not declare an external writer). Program-written RAM qualifies for the AR-25 assumption only when the selected execution contract establishes a fresh external sample after the program's writes; Slither's `inputsReady()` is an `asm_nop` hook, so its source establishes none. Slither's `markPixel` refusal is therefore sound for public builds, `balanced` soundly keeps `none` for startup, and the recovered-writer-overlap regression from 1.4i is its non-Slither witness. A harness-level input contract would be a separate, user-owned feature. 1.4m closes on ST-4j plus its review repairs (tail-transfer returns, loaded-image initial contents and external writers, interrupt writers from the whole-program analysis, range anchor, structure). The general precision gaps the diagnosis found are owned by 1.4o–1.4r. Implemented and reviewed 2026-12-20 (correctness RV-001..006, NF-1..3; SFA SF-2405/2406; platform TP-2801..2803; all closed): stored-value ranges with loaded-image initial contents, tail-transfer return joins, whole-program interrupt writers, a profile-owned firmware-effect table under AR-27 (cited footprints, state-dependent widening, MMIO mirrors), internal helper calls, and proved non-wrapping lower bounds backed by emitted seed and update. ST-4j green; 76 public/store builds unchanged; Slither `markPixel` remains a sound refusal. Noted, not a defect: the emitted-address check seeds counter bytes with the positive floor and is not rerun after a zero-floor widening; the widened range still covers every monotone index. ✅ (completed: 2026-12-20)
- [x] 1.4o Forwarded borrows: a borrowed record passed on to another callee (actual pointer-byte copy through scratch) keeps its authenticated backing, type, lifetime and setup dependencies, and supplies it to the byte evaluator; every call site, alternative backing, intervening and interrupt writer stays checked. Spec author first: an independent witness (relay of a borrowed record whose fields are written only with bounded values) plus a mixed-backing control. Implemented 2026-12-20 with 1.4p and 1.4q; SFA/ABI audit clear, correctness review confirms soundness of forwarded borrows, origin-authenticated direct reads and caller-stored values visible to the callee (one control test outstanding). The `machine/tail-transfer.ts` edit (the replaced call's source position kept on the tail jump; metadata only) is part of this unit. Done 2026-12-21: host gate 441 files / 7,472 tests on HEAD plus this unit; serial VICE forwarded-borrow, nested-constant, constant-record, shared-home and stored-range (230 tests); ST-4n/ST-4o/ST-4p green.
- [x] 1.4p Provisional unknowns: a recursive stored-value query that stops a cycle must not cache its temporary Unknown as final; retry affected dependencies when independent facts grow, within the same finite budget. Never invent initial RAM values. Spec author first: a witness whose constant writer is reached only after a nested query. Decision 2026-12-20: the frozen witnesses are behaviour oracles. ST-4o and ST-4p turned green through a direct-read authentication and caller-stored values visible to the callee; the named mechanisms (provisional-unknown retry, construction and result-delivery coverage) are also built and covered by implementation tests with mutations. An implementation-blind author cannot target a specific internal mechanism, so no further specification witness is required for them. Done 2026-12-21: host gate 441 files / 7,472 tests on HEAD plus this unit; serial VICE forwarded-borrow, nested-constant, constant-record, shared-home and stored-range (230 tests); ST-4n/ST-4o/ST-4p green.
- [x] 1.4q Aggregate-construction coverage: carry the real aggregate-construction and result-delivery relation onto every emitted byte of a record initializer or caller-owned result, authenticated against final storage and the actual writers, so constant record fields are known. No span-containment shortcut. Spec author first: a record built from constants and read by a typed store. Done 2026-12-21: host gate 441 files / 7,472 tests on HEAD plus this unit; serial VICE forwarded-borrow, nested-constant, constant-record, shared-home and stored-range (230 tests); ST-4n/ST-4o/ST-4p green.
- [x] 1.4r Read-at-use on time-shared homes: a reload of a local from a time-shared SFA home uses the certified request, its reaching writes and activation/lifetime (with callee and interrupt interference), instead of the union of every occupant's writers. Spec author first: a witness whose bounded local shares its home with an unrelated unbounded temporary. Finding 2026-12-20: not reproducible after 1.4m. The implementation-blind witness ST-4q (shared home with an earlier unbounded occupant, in both `balanced` and `speed`) already proves the reload: 1.4m resolves the reload from the reaching block-local write rather than the physical-address union. Seven probed shapes behaved the same; the only `unknown` shape (a two-trip loop) is unknown with or without the unbounded occupant, so it does not isolate this gap. ST-4q is frozen as a guard against reintroducing the union; ST-4q's VICE run passed 37/37. ✅ (completed: 2026-12-20)
- [x] 1.4s Return-flag miscompile (#266, found 2026-12-20 by an audit of committed code): the return-flag summary skips `jsr` in its backward exit scan and ignores tail-transfer exits, so copy-forward cleanup can delete the caller's reload and branch on a helper's flags (for example a variable shift's loop counter). Refuse, or follow the callee, on calls and non-return exits; behaviour witness ST-4l in every mode with serial VICE; replace the endorsing implementation test; record every byte delta. Fixed before any further optimization work is committed. Approved oracle amendment (user, 2026-12-20, exact text, after a first version that broke the `balanced` cases was reverted uncommitted): `test/rd04/returned-byte-flags.spec.test.ts:182,190` now require one A-preserving flag setter (`tax`, `tay` or `ora #$00`) in `size` and accept the unoptimized two-instruction reload or that single instruction in `balanced` (new SHA-256 `0f032ef6…`). The restore became one instruction (#267), `speed` again selects the optimized tail-shift build (#268), and decimal-mode producers never vouch for the flags (ST-4m). ✅ (completed: 2026-12-20)
- [x] 1.4n Per-use context revalidation at its real cost. Decision 2026-12-19 (1.4l review RV-001): done inside 1.4l's fix round, because 1.4l's new per-use reservation alone fits about 2 loop registrations under the cap where about 6 fit before; a precision regression is not committed. Gate adds a published-costs exactness matrix (no costs entry may move toward unknown). Ownership (sealing review RV-005): the identity-bound reader `identityBoundMachineProgramContent` and its revalidation caller belong to this task, handed over from 1.4g.3; both sealing reviews checked that the caller captures and compares in the same mode with every reference. After 1.4l each loop registration still reserves the full structural walk (about 640,000–706,000 units), so a third counted loop in `Game.main` exhausts the same finite cap. Once 1.4g.3 lets revalidation stop at sealed, identity-equal data, reserve only the work actually done; keep every check, the certificate comparison and the cap. Witness outside Slither: several loop registrations against a large shared context that today exhaust the cap and then price exactly; mutation: an altered sealed member is still refused. ✅ (completed: 2026-12-20)
- [x] 1.4t Proof budget per loop (Phase 1 exit measurement 2026-12-21, class B): each counted-loop registration spends about 292,000 analysis units (about 30% more since `d4b17a5d`; already overrunning at `53a96acf`), so a program with more than about 6 loops leaves the rest unpriced under the 2,000,000 cap (Slither `resetBoard`: never more than 1 of 4 loops priced). Make per-loop proof cost proportional to the loop's own region, not the whole program, without raising the cap and without changing any priced result. Witness ST-4s; performance review. Scope added 2026-12-21: descending counted loops (count-down `for`, constant start, bound and step) get the same loop fact and exact pricing as ascending ones (1.4b.1 covered ascending only); ST-4s contains one and an expert's idiomatic `DEX; BNE` loop is a count-down. Fix round 2026-12-22 (`proof-budget/handoff.md`): 12/12 witness and 7/7 Slither-without-`markPixel` loops priced; a synthetic program of sequential loops prices up to 37 loops (12 at `718e3bca`). The remaining faster-than-linear terms are A-1 in `notes/after-slither.md`. Gate 2026-12-22 for 1.4t, 1.4w and 1.4x together in an isolated worktree: package suites 6,710 passed, root host 7,502/7,502, serial VICE 179/179 in 7 files (VICE-verified / hardware-unverified). ✅ (completed: 2026-12-22 01:50)
- [x] 1.4u `none` in the `speed` and `size` frontier (Phase 1 exit measurement, R8.8/R8.9/R8.51): `size` never builds the `none` construction (`services.ts:659-662`), so it can publish a larger build than `none` (707 vs 703 B, 1,175 vs 1,133 B); `speed` drops `none` whenever any `none` path is unknown (`services.ts:673-684`), so Boing Ball `speed`/`size` publish a build with no byte gain, 9-10 more zero-page bytes and a slower known startup. Decision 2026-12-21: `none` is a candidate in every optimized mode (R8.51 identical frontier); `speed` compares only comparable paths (R8.8), an unknown path on both sides is not a reason to drop a candidate. Witness ST-4t; list every changed public selection. Build cost accepted 2026-12-21: `balanced`/`speed` now run the construction chain `size` always ran, so Ledge Room goes from 7.0/7.4 s to 32.7/30.4 s (`size` 23.4 s to 25.4 s; 88 impact builds 146 s to 205 s). The profile found no work repeated between candidates; the speed-up is owned by 2.3b. Result 2026-12-22: every mode ranks all entrants once by its own rule (`whole-program-selection.ts`); unchanged rebuilds do not compete. 88 impact builds: 8 selections changed, none worse by its mode's rule, `none`/`balanced` payloads unchanged; `predicate-proved-return` improves in `balanced`/`speed` (789 to 783 clocks). Ledge Room builds 22–28 s `balanced`, 19–22 s `speed`. Frozen amendments approved by the user 2026-12-22 (`notes/1.4u-oracle-amendments.md`). Gate: package suites 6,749 passed, root host 7,533 passed with one setup-hook timeout under load (`call-register-retention-composition`, 3 tests not run; 6/6 alone in three runs), serial VICE 64/64 in 4 files (VICE-verified / hardware-unverified). Follow-up A-3 (#276). ✅ (completed: 2026-12-22 09:24)
- [x] 1.4w Slither `markPixel` refusal (class A; already ruled sound by 1.4m and the platform audit): `bitmap[offset] |= mask` takes its index from injected input, so whole-program stack/code/vector safety cannot be proved in any build. Freeze a non-Slither spec witness of this sound refusal (ST-4r). The remedy is an input contract in the Slither harness, owned by 7.1 (user-approved exact values); no compiler change. ✅ (completed: 2026-12-22 01:50)
- [x] 1.4x Optimized typed stores keep their object envelope (found 2026-12-21 by ST-4r's masked control): in `speed`/`size` the selected construction's masked store `buffer[index & 4095] |= mask` loses the proved object range that `none`/`balanced` keep, so whole-program stack/code/vector safety fails and every cycle bound turns unknown. Attribute the transformation that drops the label or range, carry it through, and keep the refusal for the unmasked program. Witness ST-4r. ✅ (completed: 2026-12-22 01:50)
- [x] 1.4y Steady-loop bounds need proved code safety (TP-2901, Phase 1 platform audit 2026-12-22; blocks the exit as a false published claim): `entry-path-analysis.ts` prices a steady-state region, such as a jump-only `while (true) {}`, without proving that its instruction bytes are unchanged and CPU-visible. Slither publishes iteration exact 3 with no assumption although `markPixel`'s store is unproved. Require the existing code-stability proof for every steady-state region, or publish unknown; attach the AR-24/AR-25 assumption where it applies. Check every other path kind for the same gap and list every changed bound and selection. Witness ST-4u. Decided 2026-12-22: the frozen `qp15` exact 9 is true (every store has a source-fixed range that misses the code) and stays; the proved range of a raw write must reach the final writer. The check runs only when a bound would otherwise be known. Reviews 2026-12-22: correctness passed (RV-901, RV-902 minor, being closed); the platform recheck found two MAJOR gaps in the repair, being fixed: TP-3001, a vector pointed at an unproved interrupt destination doesn't withdraw the bound; TP-3002, a raw write range proved under the startup mapping is reused after that mapping is withdrawn (check the 1.4x typed ranges for the same flaw). TP-3001 and TP-3002 reproduced and repaired; the 1.4x typed ranges did not have the TP-3002 flaw. Second recheck: TP-3002 closed; last two items TP-3101 (known timing although the KERNAL route is hidden or redirected) and TP-3102 (a startup range must belong to exactly one writer) are being fixed, with a recheck limited to those two. TP-3102, RV-1001 and RV-1002 done with no output change. TP-3101 open: it needs a proof that the KERNAL stays visible and its routing bytes intact, and one that takeover startup owns its vectors. The second also repairs a regression of the uncommitted TP-3001 repair: takeover loops publish unknown where `024155e5` publishes exact 107 and 3 (no takeover program is in the 88 builds). Third recheck: TP-3102 closed; TP-3101 closed for cooperative profiles; for takeover the stock route must also be intact in the startup window before HIRAM is cleared, being added with the existing check. Takeover window closed, probe 12/12 equal to `024155e5`. The new routing check was too strict for unbounded writes (`stored-index`, `stored-raw` lost true bounds): AR-32 applies the AR-24 assumption; 32 failing implementation tests are that case or synthetic programs without a target profile. Closed at source 2026-12-22: 88 builds unchanged, takeover equal to `024155e5`, all 32 tests pass (18 by AR-32, 12 synthetic programs given a real profile, 1 correctly unknown, 1 budget regression fixed in source), final correctness review without blocking findings. RV-1101 (one-loop margin in the cap test) kept: from 40 loops on no summary survives, so a wider margin can't test partial publication. Done 2026-12-22.
- [x] 1.4z Fallback when timing is unknown (issue #276, was A-3; joined under AR-31 because 1.4y makes Slither `speed` hit it, 2,746 to 2,760 bytes): an unresolved `size` or `speed` decision publishes an entrant no eligible entrant beats on the known size keys, `speed` among optimized entrants only, and still reports the decision as unresolved. The comparison rule is unchanged. Witness ST-4v. Raised 2026-12-22 to a Phase 1 regression by the full emulator run: a two-poke program with a borrowed zero-page array publishes 739 bytes in `size` where 153 is available (two 151-byte entrants tie with an unknown timing), and an NMI variant 918 where 346 is; 153 bytes up to `99cad7b5`, 739 from `53a96acf` at the latest. This is the cause of 28 failures in the frozen `test/rd08/input-startup-selection.spec.test.ts`. Known keys follow each mode's own order: `size` B then R, `speed` R then B. Also in this task (found 2026-12-22): `speed` published the unrolled startup (199 program bytes, 270 to 272 cycles) up to `99cad7b5` and has published the looped one (370 to 386 by the last known count) since `718e3bca` at the latest, because the stack-safety check cannot prove that the generated restore loop stays inside its borrowed bytes; restore that proof. Result in VICE on the combined tree: `input-startup-selection` 104/104; the seven-byte program publishes 199 bytes at 270 to 272 cycles in `speed` and 151 bytes in `size`. Done 2026-12-22.
- [x] 1.4za Wrong code in the compact looped startup (found 2026-12-22 while restoring its timing; older than Phase 1, reproduced at `37f16003`): the save and restore loops count down with `DEX`/`BPL`, so with 130 or more borrowed zero-page bytes the first `DEX` is already negative and only one byte is saved and restored; `size` and `speed` publish it, and the caller's zero page is damaged on return. Keep the form up to 129 bytes, use a count that covers every admitted length above it, and check every other generated `BPL` loop. Witness ST-4w (emulator). Fixed: X counts from n to 1 with `BNE` above 129 bytes, 1 to 129 byte-identical; ST-4w 40/40 in VICE; correctness review passed (RV-1003 answered by ST-4w; RV-1001 and RV-1002 being closed). Done 2026-12-22.

**Phase 1 exit criterion (amended 2026-12-18):** ST-1..ST-6 and the full gate, plus: Slither `balanced` selects a non-`none` build proved no slower than `none` on every matched source route, with Boing Ball and Ledge Room rechecked without regression; **or** every remaining refusal is shown sound with a non-Slither witness and owned by a numbered task in this plan (AR-1: never parked in an issue or a later plan). Since AR-31 this applies to refusals on Slither's path; other findings go to `notes/after-slither.md`.

Exit reading (2026-12-21, measurement `phase1-exit/report.md`): branch 1 is out of reach in Phase 1 because the sound refusal 1.4w fires first. Branch 2 applies to the refusals that fire once 1.4t lands: 1.4w (sound, owned by 7.1) and, behind it, the real startup slowdown of the borrowed clear loop (sound, owned by 4.2b with 4.3/4.4; non-Slither witness `witness-borrow-clear`, 82,893 vs 58,917 clocks).
- [x] 1.7 Reviews (correctness, machine-code, SFA, target-platform), full gate, Slither + Boing Ball, commit. The full VICE run is the AR-30 warp trial: record total time, in-emulator time and every warp failure with its explanation. Harness patch reviewed 2026-12-22, ready for the trial (`warp-trial/REPORT.md`): apply `warp-trial.patch` and `allowlist-hashes.patch` together, run `vice-speed`, `vice-reuse-allowlist` and `vice-gate-source-safety` implementation tests first, set `RD07_VICE=1` for D64 or report it as not run, and rerun each warp failure with `BLEND65_VICE_NORMAL_SPEED=1`. A warp pass does not prove that a program stops within the normal-speed time limit. If warp is kept, first close RV-001 to RV-004: (1) state that limit in the test guide; (2) a source check on who may omit the monitor speed; (3) the launcher refuses a takeover profile in warp; (4) leave stand-in launches out of the time summary. If it is not kept, drop the patch. Warp trial result 2026-12-22 (full VICE tier on `024155e5`): 227 of 235 files passed, 148 minutes against 91 for the last full run at normal speed, 84 emulator minutes against 53; the machine also carried other work. 28 of 37 failures are the 1.4z regression in `input-startup-selection`, one more in that file is a lost monitor connection to recheck after 1.4z, and the other 8 (lost connections and missed checkpoints in 7 files) all passed at normal speed, 174/174. Not clearly faster and with failures only under warp, so by AR-30 warp is dropped and both harness patches are discarded (RV-001..RV-004 lapse). Because 1.4y, 1.4z and the 4.2b slice change many programs, the exit runs the complete VICE tier once more at normal speed on the combined tree, with nothing else running. Build every isolated tree from scratch (remove `dist`, `*.tsbuildinfo` and `.turbo`, then `turbo run build --force`) and check a changed file in `dist`: Turbo does not see changes in ignored directories and restored an old build on 2026-12-22. The warp trial's tree was verified against a clean build. Gate tree for the closing run: `phase1-gate/` built from scratch on `024155e5` plus the working changes; host gate started 2026-12-22, complete VICE tier after it. Host gate run 1 (2026-12-22): package suite 6,712 pass / 88 fail, root host tier 7,594 pass / 5 fail. Root: `foundation` (2) is an artefact of the non-git tree and passes live 12/12; `call-register-retention-composition` hook timeout, passes alone 6/6; `residual-write-cost` balanced rows amended with the user's approval (2026-12-22, `f3fc020392cb0a2e`): `balanced` now proves and uses `sta $0c00,x`, 720 to 685 B and 1,699 to 1,405 cycles; `optimizer-exact-output` acquisition 935 to 928 B under check. Package: mostly graphs without source or target profile, which the frozen `entry-path-cycles.spec` prices exactly; the refusal of those is withdrawn, the environment proof stays for every program that carries a platform. Resolution: all 88 package failures closed (42 by pricing graphs without any platform again, 35 synthetic graphs given a real setup, 6 fixtures whose staged pointer the fixed-base index removed, 2 correctly unknown, 1 banking prefix, 1 debug check of a newly selected better build, 1 load timeout); complete compiler package run 6,812 pass, no unresolved failure; acquisition 928 B accepted (seven `LDY #n` became `INY`). Final tree rebuilt from scratch, changed files rerun green; complete VICE tier started 2026-12-22 at normal speed. Result: complete VICE tier 3,590 pass, 10 fail in 9 files, 121 minutes on a machine with other work. Nine were lost monitor connections and passed on reruns (A-6). The tenth, `vic-charset-forward`, fails about once in 25 runs on `024155e5` too: an IRQ is accepted right after the checked store (PC `$FF48`, return address behind `8D 18 D0`; A-5). Slither replay in VICE matches the expert reference in all four modes. Sizes against `024155e5`: Slither `none`/`balanced` 3,260 to 3,216 B, `size`/`speed` 2,746 to 2,545 B; Ledge Room `speed` 1,587 to 1,182 B; Boing Ball unchanged at 7,167 B. Slither's earlier exact-3 iteration is now unknown by the 1.4y correction. **Phase 1 closed 2026-12-22** (VICE-verified / hardware-unverified).

## Phase 2: Storage sharing

- [x] 2.1 Spec author: ST-7 (extend lifetime oracle to `speed`/`balanced`), ST-8, ST-25; record RED. Input from the 3.2 investigation (2026-12-23): `main`'s five record locals (21 B) and three loop counters (6 B) hold 27 separate bytes although most of their lifetimes do not overlap; the delivery rule itself saves at most 2 home bytes. The audit confirms it and sets the ceiling: these 27 bytes can share 8, so homes go from 49 to 30; another 12 must go elsewhere to reach 18. ST-25 (disjoint record locals and loop counters share memory) added 2026-12-23, because no row covered that; writing of ST-7, ST-8, ST-23 and ST-25 started the same day. **Written 2026-12-23, frozen:** ST-7 (9) and ST-8 (18) are GREEN on `94da9efd`; ST-25 is RED in all optimized modes (for example three records used in turn: 20 bytes against 5) and ST-23 in every mode; 120 emulator value cases green. The specification permits this sharing without requiring it; the limits are the project's expert bar. ST-23 and ST-25 get separate checks for named values (2.2, 2.4) and for the total with temporaries (closes with 3.x to 5.x). Investigation for 2.2 started (`storage-sharing/design.md`).
- [x] 2.2 Close the storage gaps demonstrated by 2.1. Attribute each failing witness to candidate lifetime coverage, observer rejection, fallback/selection or value lowering. Repair candidate-storage and observer gaps first against the unchanged proof reference, preserving feasible constructions and each mode's selection rules. Narrow the proof reference only if a named witness needs a benefit candidate-only repair cannot deliver; that change must also qualify startup capture/restoration and every affected observer. Record GREEN behaviour and storage/cost evidence in `size`, `speed` and `balanced` with no output regression. If the probe matrix (ST-7 shapes at 2 and 8 repetitions, ST-8 against `none`, Direct and Closed constructions, canonical fallback, all optimized modes) exposes no storage gap, close with bounded evidence. The two-intermediate value bound stays ST-9 (Phase 3). 2.3 keeps the empty-frontier rebuild unless independently proved redundant (03-02 §1–3). Also owns (found 2026-12-21 by 1.4u): Boing Ball's optimized `canonical` construction uses 9-10 more zero-page bytes and starts slower ([785,796]/[792,803] against `none` [781,795]) for equal payload bytes, so `speed`/`size` correctly publish `none`; the optimized construction must become no worse than `none` in zero page and startup so its smaller code wins again. Also weigh zero-page homes against their startup save and restore (found 2026-12-22 by the 4.2b slice): in the ST-24 program the optimized build is 744 bytes against 733 unoptimized, because three values kept in `$04`-`$06` cost 11 more bytes in startup than they save, so `size` publishes the unoptimized build. Its first failing witness exists: `test/rd08/fixed-borrow-word-index-size.spec.test.ts`, split from ST-24 with the user's approval on 2026-12-22. **Storage budget for the 18-byte limit** (machine-code audit 2026-12-23, `mc-audit-s3`; a plan, not yet proved by the storage owner), from 49 B: main records and counters 27 → 8 (2.2, 2.4); shared temporary area 6 → 2 (3.2, 3.3, 4.2); three shared words 6 → 6; scaled-index scratch 2 → 0 (4.4); two Boolean merge homes 2 → 0 (5.3); zero page 6 → 2 (2.2, 3.2, 3.3, 4.2b, 4.3, 4.4). Sharing alone gives 30. **Investigated 2026-12-23** (`storage-sharing/design.md`), four causes, four slices: 1 building a whole record overwrites it (records 15 → 5, two 20 → 10 named bytes; 88 builds unchanged); 2 address-formed locals and records lent to a callee, with ownership in the protected-write checker (Slither 49 → 45); 3 compound assignments, with the counter and selected-loop checkers and the `balanced` route comparison (Slither 45 → 23, 10 B less code; must not merge before those checkers, and `route-startup_source` may not grow from 746 to 800 B); 4 the same for temporaries (`none`/`balanced` 49 → 35). 2.2 closes on these values; slice 1 is being built, 2 to 4 are in storage review. Corrects the forecast: 23 instead of 30 bytes, so 5 more must go elsewhere (3.x, 4.4, 5.3). Storage review 2026-12-23: slice 1 may be built with conditions; slice 2 needs a proof on every continuation before a wait may end early (SF-336); slice 3 needs certified ownership in two more selected-loop checks (SF-337) and a traced repair of the `balanced` comparison (SF-338); slice 4 takes the union of all matching lifetimes. **Slice 1 approved in review 2026-12-23** (storage: no findings; correctness: no program where a live value loses its byte; RV-1602 comment and tests applied). RV-1601 closed by a new emulator witness for returned records, `test/rd08/returned-record-sharing-vice.spec.test.ts` (**frozen** at `e61e4e6e9887740e2520872a43553eddb6acc1064889531f23e9d486d7a054ff`, 66 tests, oracle review RV-021/RV-022 closed): 66/66 with the slice; without it all values correct and exactly the 15 sharing checks RED. **Commit held:** with slice 1 alone one program shape grows from 864 to 874 B; the repair (2c, certified store ownership) goes in first. Open: returned arrays do not share in `speed` (cause being traced); a byte field stored as a word keeps a record's whole lifetime (slice 3 witness). **2c reviewed 2026-12-23** (one program written for it: 874 → 864 B, 17 → 14 private bytes; 116 comparison builds identical to the committed compiler): no wrong code found, commit held for build cost that grows with the cube of the record count (RV-1801), untested wider acceptance (RV-1802), order between source blocks (SF-339) and routes other than direct calls (SF-340). Host tier (451 files) and package suite (6,900) pass for slice 1 alone and are repeated on the final patch. Value witness for 2c: `test/rd08/record-byte-reuse-vice.spec.test.ts` (**frozen** at `19b0ef8929c7d6f89c9e51cc995be882a3678f6ce8cdf742904e9d9f97a1a5e5`, 43 tests, oracle review RV-023 closed), 43/43 on the committed compiler and with slice 1 plus a first version of 2c; to be repeated on the final 2c. Its two programs also show that 2c removes a false refusal the committed compiler already has: in `speed` 1,711 → 1,701 B and resident RAM 1,956 → 1,918, and at equal size 2,649 → 2,624. **Second review of 2c 2026-12-23:** RV-1801 to RV-1804 closed; SF-339 and SF-340 hold for all forms covered, but conditional branches inside an instruction list escape both checks (SF-343), and one screen-fill form may be refused wrongly (RV-1811). Order changed: slice 3 of 3.2 with function placement is gated and committed first; slice 1 plus 2c is then rebased on it and measured once. **Third review of 2c 2026-12-24:** SF-339, SF-343, RV-1811 and RV-1812 closed; the interface with Form R of slice 3 is sound. Open: RV-1821 (dead blocks, for example after nested `switch` statements that always return, switch the rule off for the whole program) and SF-344 (an indirect jump without a source location is taken for the previous interrupt handler without proof). **2c repaired 2026-12-24:** every way into the code (startup, call, interrupt, none) is followed on its own and has its own allowed ways out; a mutant run found that a return was judged by the function it stands in instead of by how that code was entered. Handoff lists 15 remaining unproved assumptions for the reviewers. In `speed` a program with a chained NMI goes 879 → 884 B and 1,119 → 1,109 cycles; accepted, because `speed` weighs cycles first and `size` stays equal. Merge onto slice 3 conflicts in one file (`size-observer-protected-writes.ts`). **Approach under review 2026-12-24:** the final reviews found no wrongly accepted store, but two good shapes are refused (RV-2101, RV-2102) and four proof gaps for code the compiler does not produce (SF-345..348). The rule takes 1,142 production lines for about 10 bytes per affected program. Alternative B, as in the Form R repair: when the order check refuses because of a shared record byte, build reference and candidate again without the shortened record life. Executor 2 is collecting what B would lose; the repairs are paused until that decision. Two older frontend defects found on the way are A-10 and A-11 in the notes. **Decision 2026-12-24: 2c is dropped, B+ replaces it.** When the order check refuses because a private value and an object that a run-time read may find share a byte, reference and candidate are built again with those two kept apart (one conflict rule in `buildInterference`, about 100 lines instead of 1,142). The check itself stays as strict as it was. Over 303 programs: 74 smaller (−2,641 B, equal to 2c), 0 larger; 359 bytes more storage than 2c in total. Slice 1 also changes: on `ab04589b` it made two programs 36 bytes larger, because cleanup dropped values computed into a record before its construction; cleanup now keeps the old lifetime and only storage tries the shorter one. RV-2101, RV-2102 and SF-345..348 lapse with 2c. **Review 2026-12-25, not committed:** on the joined source 73 of 303 programs get smaller (2,883 B), none larger. Two reviewers independently found that a store moved ahead of its record could be left out of the record's lifetime, so another value might take its byte (RV-2901, SF-361). No test caught it. Before the commit: the repair with two programs, a search for other unreported moves, and a run of the random-program tool on this version. **Memory sharing approved by both reviewers (2026-12-25, `b61af65e…`, not committed):** 303 programs against the joined source: 73 smaller and none larger in `size` (2,883 B less), 67 and none in `speed` (2,715 B less), none slower by real cycles, 909 of 909 simulator runs equal in each of three modes, 47 of 47 deliberate mistakes caught. The check follows each private byte from store to read in the finished code; a call that returns a whole record ends the old value. It goes into the next joint run together with the comparison repair, two small repairs and the layout repair (A-30). One blind spot of the check (a call through a function value) is being closed; the emulator tests for returned records are running. **Joint run 1 started 2026-12-25** with the comparison repair `741e8f28…`, the jump repair `06000d6f…`, `hi()` of a byte `35adf0bf…`, the layout repair `bd317c2a…` with `27f75631…`, and memory sharing `f18583f3…` (final; two lines more than the reviewed `b61af65e…`, checked by the coordinator). Emulator before the run: `returned-record-sharing-vice` 66 of 66 in two runs, `record-byte-reuse-vice` 43 of 43, both on `b61af65e…`; `widened-comparison-vice` 67 of 67 on the earlier comparison repair. All three run again on the final set. **Found by joint run 1 (2026-12-25):** since the jump repair, `main` runs into the restoration, and `compactFoldedFunctions` skips a body that runs into another one. A VIC field with `+ 1` in `main` is then added at run time (`lda #$30`, `clc`, `adc #$01`) instead of in advance. Two fixed sprite tests caught it; the repair is under way and goes into this run. The other changed values are 3 bytes smaller each, from the removed jump alone (listings compared); the fixed joystick test expects that jump and needs the user's approval for its new text. **Repair `b3b30906…` reviewed and in the run (2026-12-25):** a body that runs into the next one is folded too and gets its jump back when that fits in the freed bytes; for `main` that is the code the committed compiler makes, also in loops. The first part of the run gave 445 of 453 files; 236 files run again with the repair, among them every one that uses VIC fields, addresses or the examples. Three fixed tests expect the removed jump or code at a moved address (`joystick-retained-sample`, `retained-high-address`, `predicate-proved-return`); the user approved their new texts (AR-45). **Joint run 1, 19:09:** host 452 of 453 files (the exception fails in gate copies only); package 552 of 562. All ten come from the jump repair: nine implementation tests with old values or a tie that no longer exists, and the fixed `optimization-rules` test, which rightly forbids a cleanup pass to change a program without a cleanup. The mark for layout therefore moves out of that pass; the fixed test stays as it is. The comparison of 1,213 programs is running. **Joint run 1, 21:50:** 1,213 programs, 0 larger, 154 smaller (153 by the 3-byte jump, one by 5); the 26 builds of equal size have the same instructions except one NMI program whose jump became fill. Serial VICE: 45 of 46 files pass; `predicate-proved-return-vice.spec` has two fixed addresses that move with the jump repair, so its text (`71695d016a42`, reviewed: both offsets reach the same instructions) waits for the user. Slither replay matches the reference in four modes (3,218 B `none` and `balanced`, 2,087 B `size` and `speed`). The comparison repair (0f) is committed by itself; 0b, 0g, 0e and memory sharing wait for that approval. #279 (signed counters fail to build) is fixed by the jump-repair group, not by 0f. **Run 2, 2026-12-26 00:10 (copy only):** nine patches on the final run 1 state. 1,213 programs: 22 smaller (Ledge Room 1,184 to 866 B in `size` and `speed`), 1 larger: Ledge Room with a `zeropage` block goes from 1,537 to 2,049 B, because the start-up proof refuses its optimized builds. That blocks run 2 until it is repaired. Host and package failures: that loss, one own test with an old size, and three files hit by a faulty copy script (corrected, they pass). Serial VICE: 26 of 27 files pass; `multi-helper-dead-restore-vice.spec` still expects the save area in the program that never returns. Proposed text in `fixed-tests-run2/` passes 7 of 7 and waits for review and the user. **Run 1 committed, 2026-12-26:** `c2d78fdb` (comparisons), `0ed21e67` (jump repair and fill, fixes #279), `9506ae7c` (`hi()` of a byte) and the memory sharing after it; the live tree equals the tested copy. **Run 2:** the zero-page loss is repaired (`zero-page-startup.patch`, 1,281 B instead of 2,049, reviewed); the final set of eleven patches gets one more complete run. **Closed 2026-12-26:** run 1 committed (`c2d78fdb`, `0ed21e67`, `9506ae7c`, `e45a526d`). The named limits it leaves open are 2.2b.
- [x] 2.3b Provenance re-checking cost per candidate (found 2026-12-21 by the 1.4u profile, `none-floor/handoff.md`): in a Ledge Room `balanced` build, re-checking each candidate's own lowering at capture, storage and layout takes 19.5 s, ahead of observer validation (10.9 s) and lowering (6.7 s). Reduce it without weakening the tamper evidence and with byte-identical artifacts, building on 1.4g.1-1.4g.3 and re-reading why the remaining sealing steps were dropped there. Target: Ledge Room `balanced`/`speed` back near 7 s; report what is reachable. Performance review. Profile 2026-12-22 on `2a170a46` (median of three): Ledge Room `balanced`/`speed`/`size` 19.1/19.3/19.7 s, Slither 8.2/9.8/9.0 s, input caller 27.3/25.9/27.0 s; about 40% of a Ledge Room build is the content walk, and 136 of its 240 observations repeat unchanged. The 7 s target is out of reach by this route (11.5 s with the walk removed entirely). Proposed guarded reuse within one build is forecast at 10 to 25%; an independent design challenge decides whether it is worth its complexity. Design challenge 2026-12-22, adopted: prototype exact repeats only, in a scratch copy. Pass mark set in advance: at least 50% of the exact-repeat weight saved net (hashed markers), at least 2.5 s off Ledge Room `balanced` (five alternating pairs), `none` not slower, memory at most 10% up, every write-then-detect test also passing after a reused check. If it misses, 2.3b closes with the measurements. Building fewer candidates is the larger lever but not a quick one: at most 12 of Ledge Room's 54 usable candidates share a cost vector, which is only known after building them. **Closed 2026-12-22 without a compiler change; the 7 s target is not met.** The prototype reused all 136 repeats on Ledge Room `balanced` and kept the output identical, but guarding them cost 11.7 of the 14.8 million markers saved: 21.0% net against the required 50%. It stopped at that gate, so time, memory and tamper tests were not run. Remaining lever: A-7 in `notes/after-slither.md`.
- [ ] 2.4 Spec author: ST-23; record RED. Then narrow address-formed locals whose formed address is used up before the local's last use (03-02 §4).
- [ ] 2.5 Reviews, full gate, Slither + Ledge Room, commit.

## Phase 3: Values and layout

- [x] 3.1 Spec author: ST-11, ST-12 (ST-9, ST-10 exist); record RED. Written 2026-12-22 on `2a170a46`: ST-11 host 10 RED / 9 control, ST-12 18 RED / 46 control, ST-11 values green in VICE; ST-9 4 RED, ST-10 2 RED. One same-function argument case is being added before the last file is frozen. Case added and frozen: calls that pass a result of the same function, also through a middle function and three levels deep (20/20 in VICE). ✅ (completed: 2026-12-22)
- [ ] 3.3 Allocation-aware cleanup (03-03 §2, AR-11). Also owns (found 2026-12-21 by ST-4r, `unbounded-input-index`): a read-modify-write `buffer[i] |= mask` stages the updated byte through a private temporary (`STA tmp; LDA tmp`, +6 B and +8 cycles per call) instead of keeping it in A. Moved ahead of the checkpoint 2026-12-23, together with 3.2: the 75 round trips above are its largest known saving. **Expert trials 1 and 2 (2026-12-24)** both put this first: knowing what a register holds, and not reloading or re-storing it, in ordinary code with hardware stores in between (`lda y / sta $d001 / lda y / sta $d003`), plus known constants that need no home. Shown in two small accepted programs, so no admission change is needed. A plain variable is affected as well as a temporary. See `codeops/techniques/expert-rewrite-trials.md`. **Witnesses written before any code (2026-12-24):** `known-register-values` (`b199492f…`, 32 limits RED, 12 controls green, approved, stays uncommitted) and `known-register-values-vice` (`4eaa88ff…`, 144/144 on the present compiler after the two checks of AR-42 were removed; before that `3e594768…`, 152/152 in three runs; approved, VICE-verified / hardware-unverified; eight cases where remembering a value would be wrong). Case B2, a raw write that changes the program's own placed storage, stays in: later ordinary reads must see it, as in C. This unit must also make A-15 build. **Design (2026-12-24):** slice 0 is approved as four separate small patches: (0a) A-15; (0b) no jump to the next address at the end of `main`; (0c) price the start-up bytes that a zero-page byte borrowed from BASIC costs, because an optimized build can lose to `none` over them (649 B against 646 B); (0d) A-13, code size as a tie-break in `size`. Slice 1 (known contents of registers and homes, dead stores, homes without accesses) and slice 3 (values that live in a register for their whole range) wait for an independent second opinion. Estimate, not built: slices 0 and 1 together bring 2 of the 8 witness programs fully within their limits; four more need slice 3.
- [ ] 3.4 Rotated loop layout (03-03 §3). Also covers branches that cross a page only because code moved: after the 4.2b slice Slither `nextPosition` (direction zero) and `incrementScore` (short path) each cost one cycle more (MC-2805, MC-2806; judged not to hold the Phase 1 exit). A layout without padding that avoids both exists. **Moved directly behind the current unit 2026-12-23**, because of MC-3201: slices 1 and 2 of 3.2 move `resetBoard` so that three branches cross a page, +15,993 cycles (3.6%) with unchanged instructions. The auditor wanted this to hold the 3.2 commit; decided otherwise, because any size change moves code and the repair belongs here, but the checkpoint cannot pass without it. **Design adopted 2026-12-23** (`loop-layout/design.md`), measured on the selected builds: slice 1, choose the order of movable functions by weighted page crossings, without padding (removes exactly the 15,993 cycles of MC-3201; no byte change); slice 2, general loop rotation with the first test kept (Slither 24 B: 18 in the three `main` loops, 6 in nearby branches; the initializer loops 34,622 cycles faster); slice 3, ordering of movable block chains (one crossing left inside `main`), only if needed. The old order or form stays whenever it is not worse; raw rotation would make 10 of 88 builds 3 to 6 B larger. Admission rule for slice 1 (2026-12-23): Slither's whole-program timing is unknown, so its cost vector cannot rank an order. A new order wins only on a local proof: same instructions, bytes, resources and envelope; no branch outcome and no other address-dependent cost gets worse; at least one gets better. Unknown timing stays unknown. **Slice 1 built 2026-12-23, in review, uncommitted:** 88 builds, only Slither `size` and `speed` change (same bytes and resources, `resetBoard` 465,845 → 449,852 cycles on the instruction model); frozen page test 106/106; 15 mutants fail. Slice 2 (rotation) started. Correctness review of slice 1: no wrong code; **RV-1401 (MAJOR) blocks its commit** (the strict cost validator accepts inconsistent `functionOrder` records); RV-1402 to RV-1405 are repaired in the same round. The order must be searched again on the combined output: the order found for the previous code would make slice 3 15,761 cycles slower. Platform audit of slice 1: **TP-3401 (MAJOR) also blocks its commit**: a moved function could put the cartridge signature at `$8004`; the existing firmware check must guard the choice. No other platform finding. **Repair round of slice 1 delivered 2026-12-23** (six findings; package suite 6,925 pass, page test 106/106, 26 mutants fail), in re-review; combined with 3.2 slice 3 in `gate-3.3`. On that code the search removes both `resetBoard` crossings (232 cycles). The one-cycle crossing in `incrementScore` stays and is accepted: `SED`/`CLD` pin that routine. Slice 2 (rotation) started on `gate-3.3`. Re-review: RV-1401, RV-1404, RV-1405 closed; **RV-1406 (MAJOR) blocks the commit**: for a build without source facts (canonical fallback, or a direct build with a borrowed fill) the stricter error handling could refuse a valid program. Repair: placement only runs with source facts, plus a public-build test. RV-1402 leftovers and RV-1407 (layering) go along. Slice 1 approved by the platform (TP-3401 closed) and correctness reviewers (RV-1402, 1403, 1406, 1407 closed). RV-1408 (MINOR): placement also skips builds that only change object storage, because they were checked against their own direct reference; its public-build test comes with slice 2. Gate of 3.2 slice 3 plus 3.4 slice 1 runs in `gate-3.3`. Slice 2: AR-33 settles the zero-trip question (guarded form in `speed`, jump to the test in `size`, never slower in `balanced`). The RV-1408 test is delivered. **On hold 2026-12-23:** on the repaired base all 116 builds succeed and no candidate is lost, but rotation changes only `loop-nest` in `speed` and `size` (3 B each); Slither stays at 1,599 / 49 / 6 although 24 B were forecast. Probable cause, being measured: one image per form with all loops rotated, so one loop without a proof blocks every other loop. A count of reasons per loop comes first, then a choice per loop or a smaller version; host files and reviews wait. **Cause and corrected forecast 2026-12-23:** the correspondence check refuses Slither even against its own unchanged image, so no loop there was ever judged. The 24 B were not a rotation figure: 18 B were three clear loops that the fills of 4.4 now replace, 6 B are two Boolean conversions in `main` after `isOccupied` and `canStartRound` (order of the branch arms: 3 B each, 6 cycles less on true, 3 more on false; needed for Slither's limit, so owned here as its own item). What rotation can still give Slither: the three top-tested loops of `resetBoard`, 9 B and 3 cycles per trip, only by leaving out the first test that is known to be true. Proposal with a small variant comes before any further code; a program compared with itself must be accepted, as a permanent test. **Decision 2026-12-24 after a census of 155 loops in 58 builds** (`loop-layout/tmp/rotation/repaired/census/census-report.md`): the first rotation version is not continued. Of its 56 unchanged builds, 22 stop at its own source check (20 because the program contains `SEI`), 14 have nothing to gain, 12 stop at whole-function guards; a choice per loop alone would not admit one more build. It works after selection and therefore needs its own, stricter checks. The replacement is a small candidate step through the normal closure, observers and cost comparison: first leave out a first test that is known to be true, then the jump to a bottom test under AR-33. Spike and a two-page design first, budget 450 lines; it goes on only if the three Slither loops and most of the 16 builds with such loops improve and nothing gets worse. **Spike of the small version 2026-12-24** (`loop-layout/tmp/rotation-b/design.md`): 78 lines, the normal observers accept all three Slither loops without a new record, but only 3 B are saved before better ordering. Parked, because its other target programs have no accepted optimized candidate to extend. The cause is general and comes first: a raw access inside a loop makes the effects observer refuse every full candidate (`size-observer-effects.ts:1564-1596`), in 8 of the 29 comparison programs, among them Boing Ball and Q-P15 (`none` in every mode), and in the fill witness of 4.4. Executor 1 diagnoses it and proposes an admission that is proved, not exempted; rotation is decided after that. **Raw-loop admission approved 2026-12-24** (`loop-layout/tmp/raw-loop-admission/proposal.md`): a body with raw accesses in a loop is admitted when it is proved unchanged, except for regions with their own complete proof (the fills of 4.4), plus an address range for byte and word loops with literal bounds such as `poke($D400 + i, 0)`. Budget about 350 lines. It saves no bytes by itself: in six of the eight programs the admitted builds are as large as today's `size` builds; it gives fills and loop layout a base there. Boing Ball and Q-P15 need further proofs, see A-2. **Extended the same night:** the base refuses even one straight-line `poke($D400, 0)`, because the ordinary path admits VIC and CIA registers but not SID. Three separate patches: SID window (writes `$D400-$D418`, reads `$D419-$D41C`, equal incidental reads in both layouts, no mirrors), unchanged body, address range.
- [ ] 3.4c Hoist and sink code shared by every branch arm into the branch block or one shared exit (card `codeops/techniques/branch-common-code.md`); spec witness first.
- [ ] 3.4d Fold constant branch conditions (`do…while (false)` emits `LDA #0; BNE`, issue #264): no test or branch for a compile-time-constant condition, keeping side-effecting and MMIO operand reads; spec witness first. Also owns the unreachable `RTS` after a proved endless loop (Slither `completed`).
- [ ] 3.5 Reviews, affected gate with serial VICE, Slither + Boing Ball, commit (commits the two value oracles).

## Phase 4: Structs and loops

- [ ] 4.1 Spec author: ST-13..ST-16; record RED. ST-15 and ST-16 written 2026-12-23 and frozen (cost and values). Their limits need only upward stores. Open for the user, not needed now: the specification does not say whether ordinary stores may be reordered, for example clearing all pages at once (5.2 instead of about 8.4 cycles per byte for 8,000 bytes). ST-13 and ST-14 are still to be written.
- [ ] 4.2 Direct construction (03-04 §1, AR-12). Also owns MC-2601 and MC-2603 (witness: ST-4g record program, machine-code audit of 1.4h.2, 2026-12-19): MC-2601, a completed local copied to a known disjoint placed field goes through a three-byte snapshot and destination pointer (47 B / 70 clocks against three `LDA local+k; STA field+k` pairs, 18 B / 24 clocks; preserve fixed subobject identity and displacement in copy lowering, do not treat indirect addressing as possible aliasing); MC-2603, a pure record literal's computed fields are spilled and reloaded before the destination stores (37 B / 63 clocks against 19 B / 41 clocks with the same pointer ABI; let field producers feed destination stores directly). Also: in `test/rd08/retained-high-address.spec.test.ts`'s program, the constant record builder constructs its row into a temporary and copies it with a generic direction-checking loop (111 B / 258 clocks) where eleven direct constant stores into the known final home cost 56 B / 72 clocks (diagnosis of the 2026-12-19 selection change).
- [ ] 4.2b (First slice in progress before the Phase 1 exit, MC-2801: a `word` index into a borrowed array with one known fixed base copies the index and rebuilds the base on every trip, which made Slither `resetBoard` 86 bytes and 186,703 cycles worse than at `37f16003`; witness ST-24, limit 22 bytes and 32 cycles per stored byte; it does not charge a copy placed before a branch inside the body, so the machine-code review checks that by hand. The rest stays in Phase 4.) Fixed addresses for borrowed record parameters and result destinations when every call site passes the same statically placed object, including the existing array form's per-trip counter copies (card `fixed-borrow-addresses.md`); spec witness first. Also owns MC-2602 (witness: ST-4g record program, machine-code audit of 1.4h.2, 2026-12-19): a result pointer is materialized although the only caller supplies the same static local (pointer setup plus three indirect stores 20 B / 34 clocks against three absolute stores 9 B / 12 clocks); carry the all-callers result-home fact into result lowering, keeping the pointer when callers disagree. Slice result 2026-12-22, reviewed: Slither `resetBoard` 321 bytes and 449,852 nominal cycles (348 and 517,477 before Phase 1), Slither `size`/`speed` 2,545 bytes, 31 of 88 builds changed and none worse by its mode's rule.
- [ ] 4.2c Field-wise record results without temporaries for copied fields, and in-place update when the result replaces its source (card `record-field-results.md`); spec witness first, including swapped-field and partial-overlap counterexamples.
- [ ] 4.3 Induction eligibility matrix (03-04 §2, AR-13), including programs with raw accesses; closes ST-4. Also owns MC-2501 (machine-code audit of 1.4h.1, 2026-12-18): proved sequential stores rebuild their address every access instead of advancing a pointer. Witnesses: the ST-4g bitmap band costs 1,650 clocks against an expert's ~126 (+24 per column; inner/control code 154 B against 24 B + 17 B setup), and the ST-4g word table's address formation costs 41 B / 60 clocks per element against 21 B / 10 + 18 per element (10,742 clocks less). Extend the existing `lower-induction.ts` seam past its single-backedge, byte-counter and borrowed-root restrictions, keeping proved stride, extent and stable backing; no source rewrite and no new optimizer.
- [ ] 4.5 Reviews, affected gate, Slither + Ledge Room, commit.

## Phase 5: Arithmetic

- [ ] 5.1 Spec author: ST-17..ST-20; record RED.
- [ ] 5.3 Bounded shift, boolean bytes, INC/DEC (03-05 §2–4). Also owns (found 2026-12-21 by ST-4r): `word(peek(a)) | (word(peek(b)) << 8)` lowers `<< 8` as eight shift pairs (48 B, 96 cycles); an expert moves the byte into the high half. ST-4r's `plot` routine is about 158 B against about 23 B hand-written.
- [ ] 5.3b Table-based address arithmetic where a small constant table beats computed multiply/shift (technique card first), and elision of `!= 0` normalisation when every consumer only tests zero; spec witnesses first. **2026-12-26:** only the `!= 0` part stays in this plan; the address tables moved to later.
- [ ] 5.4 Reviews, affected gate, Slither + Boing Ball, commit.

## Phase 6: Size transforms

- [ ] 6.1 Per-routine attribution of the remaining Slither gap (03-06 §1). Early pass done: `08-gap-attribution.md`. **Expert pilot (AR-34) started 2026-12-24:** an independent expert optimizes the Slither listing (1,419 B) by hand, step by step, tested against the original; working folder `expert-pilot/slither/` in the runtime folder, result `techniques.md`. It also has to show whether 790 bytes, 18 homes and 2 zero-page bytes can be reached from our code. **Pilot result 2026-12-24, verified independently:** starting from our own listing, all Slither limits are reachable in total without an input contract and without changing the order of array stores: 597 B with every function kept, 10 homes, 2 zero-page bytes. The biggest group is computing results straight into their final home (276 B). Explanation in `codeops/techniques/trials/slither-size.md`, ranked rules in `codeops/techniques/expert-rewrite-trials.md`. The per-routine limits have not been compared yet. Trials 2 and 3 (Boing Ball, Ledge Room) decide which rules help at least two programs.
- [ ] 6.1b Outlining of repeated instruction sequences into one shared routine, including copies that differ only in an address or count (card `codeops/techniques/outlining.md`); spec witness first; byte/cycle frontier decides per site. Also owns (2026-12-22 audit, MC-2803) forming a compact indexed or table-driven copy loop from a run of straight-line copies: up to 79 bytes in Slither `main`, smaller but slower, so a `size` candidate only.
- [x] 6.1c Leave out the start-up saves that nothing restores when `main` never returns (AR-38; found by expert trials 2 and 3 in Boing Ball and Ledge Room). Same proof as the existing omission of the restoration; programs that can return stay byte-identical. **Trial (2026-12-24, not committed, not run in VICE):** Ledge Room file 1,184 to 891 B, RAM 1,259 to 908 B, and `main` starts after 114 instead of 546 cycles; Boing Ball `speed` code 1,100 to 680 B with the same file size. Programs that return are identical. In a simulator the machine state and the device writes match. It waits for a separate patch: two rules refuse a build as soon as a branch crosses a page, which costs Ledge Room 25 B because `main` moves. Slither does not gain yet: the omission accepts only the PAL 6581 profile, and a `PLP` in unreachable restore code is refused. **Page-crossing patch reviewed 2026-12-24: commit after repairs.** The new rule (AR-41) let a write after a raster wait come later as long as the whole frame got faster (MC-4601); an exact but slower build could win in `speed` through a third candidate (MC-4602). Required: no hardware write may come later after a raster wait than in the build it replaces. Measured: Ledge Room's 866 B breaks this rule (five branches in `movePlayer` between the raster wait and the sprite writes), so it stays at 891 B and the change in `size-held-drawing-tile.ts` is dropped. The change in `branch-order-cost.ts` is dropped too (2026-12-25): after the start-up patch it saves 3 B of code in one program for about 55 lines. So the page-crossing patch is retired; its hand-calculated tests are kept in the runtime folder. AR-41 stays valid as a rule, with no code behind it yet. **Slither, trial on the joined source (simulator only):** 2,090 B now, 1,675 B without the dead restoration but 4.3 times slower, because the fast fills are not offered to that variant; 1,483 B and 218,895 cycles once they are. That offer goes in before or with the restoration change. **Held back 2026-12-25 (both patches are reviewed):** on the joined source the start-up patch moves Ledge Room so that one optimization step is refused for a page crossing, and the three steps after it are then never tried (891 B where about 866 B is possible). `private-frame-win-size` and `drawing-bias-fill-size` therefore lose their point and stay unchanged. Boing Ball in `speed` also misses the direct `BCS` that `boing-ball-branch-output.spec.test.ts:158` requires; that expectation stays. First find out why one refusal stops the chain. Fifteen of 50 tests change, 10 of them fixed tests; the exact edits go to the user together. **Measured 2026-12-25 (simulator):** with the start-up patch Ledge Room is slower than the joined source in 174 of 297 frames, by up to 12 cycles, in `size` and `speed`; this blocks the patch. Skipping the refused step gives 884 B and judging only the end result 891 B, both just as slow. Next: a different order of the functions so that no page crossing remains (885 B alone, 866 B combined, both calculated and not yet measured), and the reason why `speed` accepts the slower build. The missing `BCS` in Boing Ball has another cause and keeps its own comparison. **Cause found 2026-12-25:** the lost cycles come from one refused step (two branches in code that runs once), and `speed` could not notice because it cannot measure this program (A-26). The function-order repair helps only Ledge Room so far; it is not approved until a count over all test programs shows a second program with the same kind of refusal, or the user grants an exception. **Measured with the function-order repair (simulator, 297 frames, 2,376 hardware writes, `size` and `speed` equal):** 885 B alone and 866 B combined with judging only the end result; no frame slower and no write later than on the joined source (1,184 B). Slither and Boing Ball try no extra candidates. Still open: a second program that benefits, build time, review. **Count (2026-12-25):** over 332 programs in `size` and `speed` only Ledge Room has candidates refused for a page crossing that another function order would avoid (Boing Ball has one function). The function-order repair therefore needs an exception from the user to the rule of two real programs; recommended: that repair alone (885 B, 47 lines added), without the second part (866 B, 88 lines). The test for work per frame agrees exactly with the simulator and runs with the root tests. **Correction (2026-12-25):** the function-order repair alone is not enough. The normal game and both altered versions of the fixed size tests are then all 885 B, so the win-check and drawing savings no longer reach the published program and those tests lose their point. With both parts the normal game is 866 B against 885 B. Recommended to the user: both parts (88 lines added, 66 removed). **The user agrees to the exception for both parts (AR-44).** **Reviews of the function-order patch (2026-12-25):** correctness ready for run 2; machine code without a defect. All 318 bytes saved are start-up code (406 to 88 B); every game routine keeps its instructions and nominal cycles, and no branch or moved indexed read crosses a page. The table of write times measures each hardware write from the last raster read in the simulator, without cycles taken by the VIC-II. Before the commit the same comparison therefore runs once in the emulator (MC-4711). **Clear loops and branch rule reviewed (2026-12-25):** correctness and machine code find both ready for run 2. Slither for the 6581 goes from 2,090 to 1,483 B: 298 B of start-up saves, 306 B of restore code and one jump; 12 inputs without a difference. Boing Ball in `speed` publishes 677 code bytes instead of 1,100, of which the branch rule brings 3. Still open: four small review points (RV-4201 to RV-4204), how many programs the branch rule helps, the cause of the failing `vic-sprite-cost-reversal` test, and one comparison in the emulator before the commit. **`vic-sprite-cost-reversal` explained:** one sprite position is no longer worth trying, because the code before it moved by 318 bytes. In 41 intermediate builds the code differs only by those start-up bytes. The start-up, status, fill, function-order and frame-work patches go in as one set. **Set complete and reviewed (2026-12-25), with the user for two decisions:** the new values of six fixed test files (`19b308cc…`), and an exception for the branch rule `efe886d1…`: among 332 programs in `speed` it changes only Boing Ball (680 to 677 code bytes, 299.2 to 297.9 cycles per frame), and the fixed check for a direct `BCS` needs it. **Closed 2026-12-26 (`0d690405`), VICE-verified / hardware-unverified:** complete run on eleven patches: host 453 of 454 files (the exception fails in gate copies only and passes live), package 570 of 570, 1,213 programs with 0 larger and 23 smaller, 27 serial VICE files. Ledge Room 1,184 to 866 B in `size` and `speed`; with a `zeropage` block 1,537 to 1,281 B; Boing Ball code in `speed` 1,100 to 677 B. Write times in VICE over 82 million cycles: Boing Ball 40,515 writes with the same order and values, first write of a frame 10 cycles earlier; Ledge Room 7,493 writes in the same window of raster line 254, only the sprite block numbers differ because the images moved. Open: the two skipped `size` cases of `boing-ball-fallthrough-production`, A-37 to A-40, #280.
- [ ] 6.1d Replace the `c64-pal-prg-kernal-6581` ID checks in the optimizer and its proofs with the machine facts each place needs (AR-40, A-19): PAL/8580 first, then cooperative NTSC. Ledge Room must reach the same size on 8580 as on 6581; PAL/6581 output stays byte-identical; run one program per newly admitted profile in VICE. **Step A, 2026-12-26:** witnesses frozen before the implementation: `test/rd08/pal-sid-models-same-code.spec.test.ts` (`4f955da05e9e…`, 5 RED and 28 green on `0d690405`) and `test/rd08/pal-8580-room-vice.spec.test.ts` (`ad8cbbdecbf5…`, passes in VICE with the 2,335 B build). Reviewed (RV-4821, RV-4822, RV-4831 closed). First result of the change, not committed: Slither 2,087 to 1,483 B, Ledge Room on 8580 866 B, output on 6581 the same. **Step A done 2026-12-26:** 24 name checks replaced by `isKernalPrg` and `isPalKernalPrg`. PAL/8580: Slither 2,087 to 1,483 B, Ledge Room to 866 B, `called-steady-state` 707 to 153 B; 819 sources in `size` and `speed`, none larger; every changed program equals its 6581 build. PAL/6581, NTSC and takeover output unchanged. Host 454 files, package suite 7,921 tests, four emulator files and the Slither replay in four modes pass. Code and platform reviews without open findings; the profile means a 6569 with an 8580 and the old CIA (A-41). VICE-verified / hardware-unverified. Step B (cooperative NTSC) remains.
- [ ] 6.2 Fix each attributable class spec-first; file any met-not-beaten gap as an issue.

## Phase 7: Requalification

- [ ] 7.1 Draft the frozen Slither test amendment; user approves exact values (03-06 §2). **2026-12-24 (AR-35):** the user approves preparing the input check. Trial in `slither-guard/` (runtime folder): as a condition around `markPixel`/`isOccupied` 22 B, as an early return 28 B; `balanced` stays at `none` in both. Next: find out which proof does not use the check, with a non-Slither witness.
- [ ] 7.2 Spec author: ST-22 controls.
- [ ] 7.3 Run the amended gate in all modes, Slither VICE replay, `yarn test:full` once.
- [ ] 7.4 Hand the final compiler pin and `W10172` sites to the user; update roadmaps; clean scratch.

## Dependencies

Phase 2 needs 1.6; Phase 3 needs Phase 2's homes; Phase 7 needs all phases.

## Success Criteria

`01-requirements.md` §Acceptance Criteria.

## 1.1 progress (2026-12-15)

ST-1 (`test/rd08/local-choice-retention.spec.test.ts` and `-vice`), ST-4
(`nonreturning-loop-selection`) and ST-5 (`known-y-field-selection`) are authored; integration RED
was recorded on `37f16003` (ST-1 `clean` 75 vs 63; ST-4 balanced `main` equals `none`; ST-5 `LDY` at
`same+27`). The VICE variants pass on `37f16003`, as behaviour guards for the optimized output.
ST-1 is GREEN after 1.2 and committed with it. ST-4 (task 1.4) and ST-5 (task 1.5) stay RED and
uncommitted until their tasks. ST-2 has no public, implementation-independent way to force a proof
to fail for an internal reason, so it moves to task 1.3 as an implementation test with an injected
fault: it guards the split that the search must keep (an ordinary refusal turns one choice off; an
internal failure stays terminal with nothing published, AR-8), and it is written whether or not 1.3
builds the search. ST-3 belongs to 1.3 and is written only if 1.3 is built.

ST-6 has no public RED either. Size candidates of programs without address-taking
(two plain locals with disjoint lifetimes beside fill loops; repeated word temporaries) select
`closed:original:full`, and no refusal names a shared home: size builds do not time-share homes until
Phase 2 narrows them. ST-6 therefore moves to task 1.6 as an implementation pair, with ST-7/ST-8 as its
public witnesses. A first public draft read its locals through `&first`/`&second`; on `4316715d` both
locals are reported live over the whole routine with separate homes in `none` and `size`
(`$0B6A`/`$0B6B`; zero page `$04`/`$05`). Address-formed locals are excluded from lifetime narrowing, so
that shape can never time-share. It exposed a separate general defect, now task 2.4 (ST-23). The
draft is kept in scratch only. 1.1 is complete.

## 1.2 result (2026-12-15)

Whole-program `size`/`speed` selection no longer falls back for Slither. The refusal chain cleared:
the `&inputs[0]` borrow, the raw-owning-body trigger in `main`, the `resetBoard` loop bound,
`bcd_add`, and the unproved unchecked index (AR-20).

- `services/size-observer-protected-writes.ts`: a run-time-address read is admitted when every
  protected write, CPU-state change and call before and after it is the same in the reference and
  the candidate. Stores are identified by labels set where they are generated, with their exact
  addressing checked wherever the instruction shows it (AR-21); unlabelled stores that may reach
  protected memory refuse.
- Store labels (`machine-types.ts` `MachineStoreLabel`) on scalar stores, constructions and constant
  initializers; they change no emitted byte.
- Loop recurrences in the typed-containment observer only (`guarded-place-proof.ts`,
  `lower-bounds.ts` `recurrences`); lowering bounds are unchanged.
- `bcd` admitted; constant element addresses of globals read only by raw accesses go to the raw
  observer.

Slither (scratch, same source): `size`/`speed` PRG 2,762 bytes (was 3,262), function code 2,091
(was 2,311 `size`, 2,571 `none`), homes 51 (was 118), zero page 6; serial VICE replay matches the
frozen expert reference. `balanced` still selects `none` (1.4/1.5).

Reviews: correctness RV-101..103, 201..202, 301..302, 401..404 closed; SFA SF-101..103, 401..402
closed (interrupt boundary: no generated handler in the witnesses; verified partial); platform
TP-101..103 closed. Mutation checks: 7 for store identity, each killed. Package suite on the final
scratch commit: 327 files, 5,190 passed, 2 skipped. Host tier after the port: 7,146 passed; the
11 failures are the owned RED oracles (`rd04/temporary-storage-values`, `rd05/borrowed-field-values`,
ST-4, ST-5) and two `rd06` 60-second timeouts under parallel load that pass alone in the same time
as on `37f16003` (35.3 s vs 35.5 s; 35.9 s vs 34.7 s). VICE (all 209 files, nine serial batches): 2,723 passed, 4 skipped, 0 failed.

## 1.3 result (2026-12-15)

The group search is not built: no measured refusal discards an unrelated function.

- Slither `size`/`speed` on `4316715d`: two whole-program candidates; `closed:original:full` is
  selected and `direct:original:full` is refused for a layout reason ("Named borrowing needs active
  Closed recipes and both actual layouts"). Nothing is refused per function.
- Boing Ball `size`/`speed`: both optimized candidates are refused, "Raw indirect calls, control
  flow, platform or asynchronous observations remain unproved", and `canonical` is published. The
  only trigger is `main` (`src/main.blend` 1485–5978, 52 blocks: raw writes under control flow and
  the `c64.vic.vicSpriteBlock` platform operation). `main` is Boing Ball's only function, so no
  unrelated work is lost; the refusal is a proof gap in a non-returning loop and goes to 1.4.

ST-2 is the implementation test `services/refusal-terminal-split.impl.test.ts`. On a two-routine
`size` program it injects an observer result for real candidates only (the published canonical
build's self-check stays genuine). An internal invariant fails the build with `COMPILER_INCOMPLETE`
and leaves the published generations and primary artifact unchanged; an ordinary refusal publishes
the canonical build. Treating a candidate's internal error as a refusal makes the first case fail.

## 1.4 measurements (2026-12-15, `7ea7d5ed`)

ST-4's program is refused for three separate reasons, not only the region cover:

| Gap | Evidence | Owner |
|---|---|---|
| `balanced` keeps `none` for a non-returning loop even when an optimized candidate is feasible | ST-4 with the `rows` read-back moved to `$C200`: `size` selects `closed:original:full`, `balanced` selects `none` with that candidate feasible; Slither `balanced` likewise | 1.4 (ST-4a) |
| Fixed-address read of a placed object refuses every optimized candidate | "Raw observation overlaps an actual original or selected object" at `peek($C100)` (bytes 237–248) | 1.4 (AR-22) |
| Register induction is refused in any program with raw accesses | every induction recipe: "Selected loops need synchronous scalar source and both actual layouts" (`synchronous()` admits only scalar operations) or "Conditional induction needs actual Original homes in both layouts" | 4.3 (AR-13 effectful bodies) |

### AR-22 result (2026-12-15)

A raw read whose every byte lies inside one `place(at:)` object records that object
(`RawSite.placed`). The per-byte overlap check accepts it as reading its own object, and the read
joins the protected-write comparison with the run-time-address reads. Reads that reach a neighbouring
object, an unplaced object or free memory beside the object stay refused. ST-4's program now selects
`closed:original:full` in `size` (was canonical); `balanced` still keeps `none` (region cover pending).

- Tests: `services/size-observer-placed-reads.impl.test.ts` (admitted read; neighbour refused; read
  moved ahead of the store into its object refused). Mutations: dropping the comparison or the
  ownership acceptance each fail a test; widening the find to partial overlap is still caught by the
  per-byte ownership check. VICE witness `test/rd08/placed-object-read-vice.impl.test.ts`
  (`none`/`size`; the `size` case fails with AR-22 disabled because the build falls back to canonical).
- Frozen edit approved by the user: `test/rd08/unconditional-raw-read-fallback.spec.test.ts:45`
  reason "Raw observation overlaps an actual original or selected object" → "Fixed raw read has no
  exact returning machine cycle" (output unchanged: canonical, byte-identical to `none`).
- Host tier: the only failures are the owned RED oracles (`rd04`, `rd05`, ST-4, ST-5, ST-4a) and six
  `rd06` Ledge Room `size` tests that time out at 60 s under parallel load and pass alone in 35–42 s,
  as before 1.2. The 14 root files whose programs read placed memory at fixed addresses (VICE and
  integration tiers together) pass (355).
- ST-4a RED recorded: `size` main is smaller than `none`; `balanced` keeps the `none` main.
  Authoring independence: the author read two other VICE spec files
  (`entry-path-cycles-vice`, `finite-loop-invariant-load-vice`) as harness examples, which the
  packet allowed. It read no implementation and used none of their expectations as an oracle; the
  parent accepted the exposure as harness-only.
- Reviews of `6f4b641a` (2026-12-16), on the full diff and `ar22-evidence.log` (compiler 34/34;
  14 root files serially 360/360, no skips): correctness **clear, no findings** (RV-501/502 closed;
  the one frozen edit matches the approved value); SFA/ABI **clear, no findings** (0 bytes of
  storage, ABI or code; the read is pinned against calls and CPU-state changes). Open limits, both
  non-blocking: no test independently refuses a read that runs past a placed object into free
  memory (the containment predicate covers it); no runtime witness combines placed reads with
  interrupt writers.

## 1.4 region-cover prototype measurements (2026-12-16)

- Slither's rules harness `main` returns (it is a test driver), so the region cover does not apply
  to it. Its `balanced` result stays `none` because its single entry-to-return path is unknown:
  the harness loops with bounds 8000 and 512 exceed the cycle walker's counted-loop limit (256), and
  `resetBoard`'s loop is not registered. That is walker precision for large word loops, separate
  from the region cover.
- ST-4a: `none` iteration was unknown because the walker could not prove that `none`'s pointer
  store `sta (zp),y` into `cells` misses the loop counter. A machine-level recogniser now proves it
  when the pointer is built in the same block from the counter's low byte and the object's
  link-time address. With that, `none` 715/448 cycles (iteration/startup) versus optimized
  579/441; `balanced` selects `closed:original:full`; ST-4a and its VICE variant pass.
- `speed` ordering: the prototype ranked the steady-state iteration before startup. Review (RV-602,
  MC-601) showed that contradicts RD-08 R8.8 (frequency-free minimax; hot-path weighting forbidden),
  so it was removed. `speed` stays worst-first; any unknown path makes cycles incomparable.

## 1.4 result (2026-12-16)

`semantic/cycle-regions.ts` derives, once per checked program, the regions of a program whose
`main` provably never returns: entry to the first arrival at the one `while (true)` body, and one
iteration back to it. Programs with a reachable `return`, interrupt routes, callable or interrupt
roots, or any formed function address keep `program.entry-to-return`. The cycle walker prices both
regions on the final machine code with the anchor as the only boundary; anything it cannot price is
unknown, and routes with different costs stay unknown. A machine-level recogniser proves a
`none`-shaped pointer store (`lda counter; clc; adc #<obj; sta zp; lda #>obj; adc #0; sta zp+1;
ldy #k; sta (zp),y`) stays inside its object, both ends checked. Regions are nominal foreground
clocks; they exclude VIC-II DMA and all interrupt time. Each region's cost entry carries `main`'s
source span.

- ST-4a GREEN: `balanced` selects `closed:original:full`; iteration 715 → 579, startup 448 → 441
  cycles; VICE `none`/`balanced` pass.
- Frozen edit approved by the user: `test/rd06/qp15.spec.test.ts:121` `cycles[0]` =
  `{ kind: "unknown" }` → the two named regions (iteration exact 9, startup unknown);
  `renderCycles = "Unknown"` unchanged.
- Tests: `services/steady-state-cycles.impl.test.ts` (15), mutation-checked with size-preserving
  corruptions; AR-22 straddling-read test added.
- Reviews: correctness (RV-601–603), SFA/ABI (SF-601–603), machine-code (MC-601–602) all closed;
  target-platform no findings.
- Serial VICE, all 211 files: 2,727 passed, 4 skipped, 0 failed.
- Host tier on the final tree (full output kept): 395/402 files, 7,146/7,158 tests. The 12 failures are
  the owned RED oracles (`rd04` temporary-storage values 4, `rd05` borrowed-field values 2, ST-5 2) and
  four `rd06` Ledge Room `size` tests at their 60 s limit, each passing alone in 34–35 s, as before
  1.4. That limit is fragile under load (35 s builds); it is test-tier debt, not a 1.4 regression.
- Limits recorded: bounds-checked builds stay unknown (the bounds-stop trap is a second endless loop);
  multi-route iterations stay unknown; Slither's harness returns, so it is unaffected and its
  `balanced` gap is large-loop walker precision. Pointer formation in `none` (20 B / 28 cycles)
  versus `STA object+k,Y` (8 B / 11 cycles) belongs to the induction work (4.3).


## 1.5 known-Y index (2026-12-16)

- Rule `cleanup.known-y-index` (`machine/known-y-index.ts`), run last: drops `LDY #k` when Y already
  holds k and the next instruction overwrites N/Z; turns it into `INY`/`DEY` for k±1. Y is known at a
  block's entry only when every in-function predecessor agrees; the routine's first block, any block
  another routine transfers to, and any block an operand names (its own label, or `function+offset`)
  start unknown (mutation-checked, 12 tests).
- RV-701 (correctness): rewriting an `LDY` that a raw access records by position broke final
  validation. Such loads are never rewritten; their value is still tracked.

### Regression and decision

Run on the proof reference and every candidate, the rule broke 30 frozen tests in 8 input-library
files: `input-caller.blend` fell from 881 B (`closed:mixed:compact-looped:wrapping-result-clear`) to
`canonical` (2,130 B). It created Y dependencies between windows that window-by-window checks cannot
see ("Composed field counter prefix is unresolved" 72×; "Original retained address exposes changed
state" 36×). Decision (independent `design-challenger`, adopted): the rule is an opt-in optimization
fact (`knownYIndex`), off for the proof reference and every ordinary candidate. After selection, the
winner's exact construction is rebuilt once with the rule on (`services/size-known-y.ts`), checked by
every observer against the unchanged reference, and kept only when strictly cheaper under the mode's
ordering (`speed` also re-checks returning startup loops). A refusal is recorded and keeps the winner;
an internal failure stays terminal. Only candidates produced by `closeSizeCandidate` alone are
rebuilt; post-checked or post-processed derivatives keep their winner.

Measurements: rebuilding canonical cannot pass the observers at all ("Borrow facts belong to another
checked source" with the rule off too), so a canonical winner gets no sibling. Slither's
`closed:original:full` rebuilt with the rule closes every observer at 2,746 B.

### ST-5 was a flawed witness; two general gaps found behind it

ST-5 passed one placed record to the routines. With one known record an expert reads fields at fixed
addresses and uses no pointer or Y, which beats ST-5's demand for `LDA (zp),Y`; ST-5 had only been
"green" through the canonical fallback. The user approved the exact edit (2026-12-16): a second record
`other` at `$C110` uses the same routines, so the pointer form is genuinely needed (host and VICE
files; no assertion changed). The spec author added `branch-raw-write-selection` (+`-vice`) for the
one-record shape. Two refusals blocked both programs:

- **1.5c** — every raw-owning body with more than one block needed a loop proof, so a returning routine
  that pokes constant RAM inside an `if` forced `canonical` (one-record ST-5: 1,035 B canonical →
  820 B closed). Now a body with no reachable control-flow cycle is admitted
  (`semantic/value-lifetimes.ts` `hasReachableCycle`); every raw access still passes the address,
  overlap and block-by-block order proofs. Tests `size-observer-branch-raw-writes.impl.test.ts` (10:
  both arms, nested arms, an arm with a call, bounds-checked, moved/dropped/repeated store refused by
  the raw template proof, loop / run-time address / placed-object writes still refused) and
  `semantic/block-cycles.impl.test.ts` (6). Mutation: cycle detection disabled admits the loop.
- **1.5d** — the named-borrow proof only knew whole-object replacement, so any routine called on two
  records ("Borrow consumer has no active recorded fixed-object call") forced `canonical`. A callee
  with no fixed-object storage keeps its pointer parameter; the call is now admitted as a
  non-replacing borrow and gets the same occupancy, live-call-storage and interrupt-write checks.
  A shared routine may also pass its pointer on (`outer(r)` calls `inner(r)`): `&r` of a pointer
  parameter is admitted only as a pass-through to routines that also keep their pointer parameter;
  the outer call site already checks the record against every routine it reaches. Copying the record
  (`let copy: Rec = r`, `keep = r`) or returning it still refuses (task 4.4b).
  Tests `size-observer-shared-borrows.impl.test.ts` (14: const and mutable placed records, local
  records, forwarding, helper scratch, interrupt writes to the record refused and to other data
  accepted; overlap, missing interference, missing backing and forwarded-callee overlap refused;
  copy/global copy/return refused). Mutations: admission removed (acceptance fails); shared checks
  skipped (overlap and interference faults accepted); transport check removed (copies accepted).

Results with the fix: Slither 2,746 B (`…:known-y`); input-caller 881 B unchanged; two-record ST-5
1,094 B (`closed:original:full:known-y`); a mutable shared routine 755 B. ST-5 and
`branch-raw-write-selection` host files GREEN in `size` and `balanced`.

### Reviews (redesign, 1.5c, 1.5d)

| Review | Result |
|---|---|
| Correctness | No defects. RV-901 (stale comment on numeric entries) fixed. Oracle provenance cleared: implementation-blind author, pre-fix RED for both host files, ST-5 edit inside the approved boundary. |
| SFA/ABI | No findings. Record backing is checked over the whole call; the winning sibling publishes its own certificate; every handler kind preserves Y. Suggested witnesses: record forwarded through two routines, helper scratch, interrupt reachability. |
| Machine code | No wrong-code finding. MC-901 (raw writes clear the staged record pointer: 8–10 B / 12–14 cycles per rebuild) → issue #257. MC-902 (`LDA $C300; STA tmp; LDA tmp; STA object`, 4–6 B / 6–8 cycles each) → task 3.3, witness: two-record ST-5 `main`. MC-903 → #256. |
| Target platform | No defect. TP-901: the D1 VICE file cannot see reversed store order (one shared checkpoint). Device-register branches (CIA/VIC acknowledge, consuming reads) and interrupt/raster timing stay unclaimed: `VICE-verified / hardware-unverified`, RAM outputs only. |

Checkpoint (first run): build and typecheck pass; the compiler package failed 3 implementation tests that pinned the old blanket refusal (`size-observer-byte-windows` ×2: a `poke` ahead of a boolean predicate; `size-observer-original-composition`: a callee with a conditional `peek`). Reference and candidate code were compared: the raw access stays first / on the taken arm only. The tests now assert acceptance plus that placement; the `asm_php` barrier still refuses.

Host root tier (second run, before the forwarding rule): 401/403 files, 7,154/7,160 tests. The 6
failures are the owned value oracles (`rd04/temporary-storage-values` ×4, `rd05/borrowed-field-values`
×2); no timeouts. ST-4 (`nonreturning-loop-selection`) is now GREEN as well: 1.5c removes the
refusal that kept its program on `canonical`, ahead of 4.3.

Final-tree checkpoint (with the forwarding rule, 2026-12-16): build and typecheck pass; compiler
package 334/334 files, 5,259 tests (2 skipped); CLI 70, language server 21, VS Code 18; host root tier
401/403 files, 7,154/7,160 tests, the same 6 owned value-oracle failures and nothing else.

Frozen `test/rd05/borrowed-field-offset.spec.test.ts` (VICE batch, `size` ×3) assumed the canonical
build: it passed only `object` to `sum`, `readWord` and `across`, so the optimized build that 1.5d now
admits reads those fields at fixed addresses (`LDA object+k`, no pointer, no Y; 1,087 B, every
optimized mode) and the oracle's pointer-home lookup found none. `write`, reached with two records,
kept the staged pointer. Same flaw class as ST-5. The user approved the exact diff (2026-12-16): each
routine is also called with the records swapped, and the VICE walk checks eight calls per input with
the passed record's pointer and tracked bytes; no assertion weakened.

Serial VICE (2026-12-16, final tree): 212 files, 2,736 tests pass, 4 skipped; the only failures were
the three `borrowed-field-offset` `size` cases above, which pass 5/5 after the approved edit. ST-4,
ST-5 and `branch-raw-write-selection` VICE files pass (2, 3 and 8 tests). ST-4 is GREEN on host and
VICE ahead of 4.3 and is committed with 1.5; 4.3 keeps its register-induction work.

TP-901 fixed by the spec author under a user-approved exact diff (2026-12-16): separate store
tracepoints per output, executed optimized routine decoded (no `LDA (zp),Y`, absolute field loads),
`speed` added, and a VIC-register variant (`$D020`/`$D021` in the arms, ordered with the RAM stores,
untaken register unchanged).

- `nested-constant.impl.test.ts` "reuse restricted to byte arrays" counted `INY` as its proxy for
  accumulator reuse; the test now counts `LDA #0` directly: 1 for byte arrays, 8 for Booleans.

### Post-commit review of the forwarding rule (`26b423a5`)

The forwarding admission and the two later oracle edits were committed before review. Correctness
cleared both oracle edits and found RV-1001 (MAJOR): the forwarding predicate did not require a
record or array type, so `outer(v: word) { inner(&v); }` was accepted as forwarding a caller's
record and skipped the backing proof. Fixed test-first (the scalar case returned `complete`; it now
refuses with the ordinary backing reason). SFA review: SF-1001 is the same hole (closed by
the same guard); nested frames, helpers, escapes and interrupt separation otherwise verified. Its
suggested witnesses were added: const forwarding and a three-routine chain with a helper are accepted,
a leaf overlap fault is refused, and an interrupt handler forwarding a record keeps today's refusal
("Asynchronous entry writes an unproved binding"; issue #258 has the path to admit it). Checks: compiler
`services` 68 files / 1,364 tests; ST-5 integration; `borrowed-field-offset` VICE 5/5.

## 1.6 measurements (2026-12-16, scratch `rcwt` on `26b423a5`; `7c731c1f` adds only the scalar forwarding guard)

Size candidates already narrow (`storage/selection.ts` `valueScopedTemporaries(coveredBindingRequests(…))`);
only the proof reference keeps declared lifetimes. Narrowing the reference too (scratch flag) fails
125 compiler tests in 21 files (295 pass with the flag off). Added refusals: "Original reference field
or private write disagrees" 86 (`size-observer-complement-fields.ts` `writes`, which treats any write
to the watched parameter home as foreign); "The selected program changes the executed C64 startup"
31 (`sameFullEntry`: the startup entry differs from instruction ~111, `TYA` versus `LDA zp`, ±2
instructions, so the two builds' startup code is no longer identical); "Complement reference capture
or selected delivery disagrees" 6; "Typed indexed pointer arithmetic is unproved" 2. Eight files fail
in setup on the startup refusal, hiding 112 tests.

Follow-up measurements (advisor-directed):

- Request identity is already available where group A refuses: every bound item carries its
  pre-binding instruction (`source`, with the storage `requestId`), and `bound()` proves the pair
  (`size-observer-complement-field-layout.ts:137–158, 322–329`). Binding itself drops the identity,
  but this observer does not need a binding change.
- Startup refusal: the narrowed reference saves one zero-page byte fewer at startup (`$07–$0A`
  versus `$07–$0B`), so the entries differ by one capture pair. Bypassing it surfaces no new reason.
- Arms, with the default restored and switches only at `closeBuildReference` (R) and the candidate
  path in `storage/selection.ts` (C: also `coveredLocalRequests`):

| Arm | Slither `size` | `sfa` / ZP bytes | input-caller | `temporary-storage-values` |
|---|---|---|---|---|
| today | 2,746 B | 45 / 12 | 881 B | 6 > 4 (RED) |
| R | 2,746 B | 45 / 12 | 2,143 B canonical | RED |
| C | 2,746 B | 45 / 12 | 1,185 B | 6 > 4 (RED) |
| R+C | 2,746 B | 45 / 12 | 2,143 B canonical | 6 > 4 (RED) |

  Slither `none` uses 66 `sfa` and 16 ZP bytes, so the carried finding "optimized builds keep larger
  homes" no longer holds there. The `temporary-storage-values` failure is ST-9's two-intermediate
  bound (not ST-7's growth check); value lowering is the credible attribution, still to be
  established from request identities and value flow in Phase 3. R's acquisition regression comes from "Typed indexed
  pointer arithmetic is unproved at 9201" (`closed:mixed`, the old winner) and group A.

## 1.6 result (2026-12-16)

Decision (independent `design-challenger`, expert 2.0.4, adopted): keep the proof reference unchanged.
Narrowing it showed a costly representation incompatibility (startup capture, one-owner observers)
but no output gain in any arm, and candidates already time-share homes. 1.6 qualifies that sharing;
2.2 repairs only gaps 2.1's witnesses demonstrate.

ST-6 is `storage/time-shared-homes.impl.test.ts` (4 tests), the first direct tests of the narrowing
ownership proofs. On an independently lowered `size` candidate of two word locals with disjoint
lifetimes, three pairs share final homes (`$0B22`, `$0B24` temporaries; `$0B26` locals): each pair has
disjoint proved occupancy, every request has real accesses and a narrower occupancy than its
declaration, and the observers accept the candidate. Giving one request an access where the other
lives makes `valueScopedTemporaries` (temporaries) and `coveredBindingRequests` (locals) keep its
declared lifetime, and allocation then separates the two homes. Mutations: ignoring occupancy for
temporaries or for locals each fails its negative; never narrowing fails the positive.

Supported boundary: main-domain temporaries and closed-candidate locals whose every access is
attributed to an occupied source position and executes in that source block. (Phase review SF-1701:
the closed-candidate binding path checked only the attributed position, not the executing block;
a fourth test moving an access into the other local's block was RED, and `narrowBindingRequests`
now applies the same block check as the temporary and canonical paths.) The complement observer's
one-owner watch also covers the candidate's own inverse home, so candidate-side compatibility is in
2.1/2.2's probe scope, with or without reference narrowing. Not covered: reference narrowing,
address-formed locals (ST-23, 2.4), non-`closed` candidates' bindings and interrupt-domain requests
(both keep declared lifetimes). The one current-path defect found (the block check above) was a
missing guard shown by a relocated access, not a naturally produced miscompile.

## 1.4b witnesses (2026-12-16)

ST-4b frozen RED after independent review (RV-001..005 closed): `test/rd08/word-loop-cycles.spec.test.ts`
(SHA-256 `d07456f0fce548bb…`) and `test/rd08/word-loop-cycles-vice.spec.test.ts`
(`a785be888b5fc253…`). Host 10 failed / 4 passed (bounds unknown in all
modes; frontier cycles unknown); VICE 4 failed / 10 passed. The clock is calibrated against an
independently hand-counted 853,544-clock routine (exact match); measured none/balanced 723,605,
size/speed 723,593 clocks. Design for 1.4b.2: bounded loop-control evaluator (independent challenge,
option B).

ST-4c/ST-4d frozen RED after independent review (RV-001..003 closed), compiler pin `6ccbd153`
(public `dist` built from it): `decimal-region-cycles.spec.test.ts` (`aa10c19550d21191…`),
`decimal-region-cycles-vice.spec.test.ts` (`70f86d7ee4434657…`),
`called-steady-state.spec.test.ts` (`ef9b9a73179ce27a…`),
`called-steady-state-vice.spec.test.ts` (`3414f097f2c1358e…`), shared clock
`test/rd08/calibrated-clock.ts` (`565f8d6b82116434…`, mechanical extraction by the parent,
reviewed behaviour-preserving). Host: decimal 4 RED (timing unknown), called-loop 6 RED / 4 GREEN
(one path instead of two regions; no frontier winner while regions are unknown). VICE (serial,
`yarn -s vitest run <file>`): decimal 4 RED / 1 GREEN, called-loop 6 RED / 9 GREEN; calibration
329,217 clocks exact. Measured: decimal 1,689 clocks in every mode; called loop startup 460/453,
iteration 715/579, bytes 730/708 (`none`/`size`). If known regions reveal no R8.7 winner, revisit the
fixture, never the selection rule.

## 1.4b.1–1.4b.3 and 1.4c result (2026-12-17)

Counted loops are priced exactly: a separate full-range loop-fact query (byte and word counters,
constant step, no wrap) attached to every build including `none`; a bounded evaluator runs each loop's
placed test and update on the known counter values (exact carries, page and long-branch costs); a
`SED` closed by `CLD` no longer disables pricing; placed-object word pointers are proved inside their
object. Design by independent challenge (option B). Reviews: correctness RV-1901..1903, 2001;
platform TP-1901, 1902, 2001; machine code MC-1901, 1902, 2001 — all closed. Follow-ups #259 (calls in
counted bodies), #260 (exact indexed reads), #261 (Ledge Room build time), #262, #263.

`balanced` follows amended R8.7 (AR-23): only candidates with no regression against `none` compete;
a proved-best baseline is reported as selected. User-approved frozen edits:
`test/rd08/entry-path-cycles.spec.test.ts:108` deleted; `d14c/frozen-amendments.patch` (SHA-256
`e6b62be1…`, 11 hunks, 6 files); `test/rd08/entry-path-cycles-vice.spec.test.ts:31`;
`d14c/frozen-amendments-2.patch` (`224f341c…`, 24 hunks, 12 files, two hunks strengthened by review);
Prettier reflow of `register-backed-column.spec.test.ts` (no token change).

Verification on the final tree: typecheck; compiler 350 files / 5,485 passed (2 skipped); ST-4b host
14 and VICE 14, ST-4c 4 and 5, ST-4e host 3 and VICE 5 (its VICE half first ran after implementation:
the emulator was busy before), all GREEN; full serial VICE 216 files GREEN except the expected ST-4d
file; root host GREEN except the expected RED oracles (value oracles, ST-4d) and seven build-heavy
tests that time out only under tier load and pass alone (14/14; #261). Some newly selected `balanced`
programs have no dedicated emulator witness yet (their VICE twins exercise `size`). Slither stays
unknown until 1.4b.4/1.4b.5.

## 1.4b.4 / 1.4b.5 witnesses (2026-12-17)

ST-4d (called steady state) frozen RED earlier (see 1.4b witnesses). ST-4f authored by an
implementation-blind spec author from row ST-4f only, independently reviewed (RV-001 closed: any known
bound accepted, both endpoints equal to the measurement in VICE) and frozen:
`test/rd08/borrowed-fill-cycles.spec.test.ts` (`5e1c58840c18de8c…`) and
`test/rd08/borrowed-fill-cycles-vice.spec.test.ts` (`04736e3ac57f6cd8…`).
Pre-implementation RED on `99cad7b5` plus the uncommitted 1.4b.4 work: host 4 RED (bound unknown in
all modes) / 4 GREEN controls; serial VICE 4 RED / 9 GREEN (calibration 329,217 exact; arrays, guards,
stack, controls); measured none/balanced 241,143, size 237,155, speed 237,183 clocks.

## 1.4j.1 witnesses (2026-12-19)

ST-4i authored by an implementation-blind spec author from row ST-4i only, independently reviewed (the control was
reworked into a real route trade with a precondition check; RV-004: every one of its eight trip counts is measured) and
frozen: `test/rd08/route-safe-balanced.spec.test.ts` (`f7e52c384ffbfed0…`) and
`test/rd08/route-safe-balanced-vice.spec.test.ts` (`42830f7e94705c9d…`). Pre-implementation record on `9bb8e5f1`: host
2 RED (never-returning startup bound unknown in `none`/`balanced`) / 16 GREEN; serial VICE 4 RED (same bound, four modes) /
141 GREEN (calibration 329,217; `balanced` no slower than `none` on every input; containment; behaviour). Control:
`none` 867 + 59 per trip, `size`/`speed` 877 at zero trips then 45 per trip, so adopting them would be 10 clocks slower at
zero trips; program (b) shows the same trade. `balanced` changes the build today only for the two-arm program (7,891/8,379
against 11,305/12,019 clocks).

## 1.4m witnesses (2026-12-19)

ST-4j authored by an implementation-blind spec author from row ST-4j only and independently reviewed (RV-006: controls
accept a known bound only through a well-formed, source-linked assumption entry; VICE order check relaxed so disjoint
plain-RAM stores may be reordered). Host file frozen: `test/rd08/stored-range-index.spec.test.ts`
(`164e5d11bb328310…`). Pre-implementation record on `53a96acf`: host 4 RED (record and returned positives, bound unknown
in `balanced`/`speed`) / 10 GREEN (positive no-assumption checks, six controls). VICE file
`test/rd08/stored-range-index-vice.spec.test.ts` (`dad062392aab87a0…`, 73 tests) is frozen after its first serial run on 2026-12-20 (73/73 pass on the current
compiler; its bound checks hold vacuously until 1.4m makes the cycles known).

## 1.4o–1.4r witnesses (2026-12-20)

ST-4n, ST-4o and ST-4p authored implementation-blind and independently reviewed (RV-008: unused extra-region scaffolding removed). Frozen: `test/rd08/forwarded-borrow-index.spec.test.ts` (`ccf67fcafabba2c5…`) with `-vice` (`5f878d43cf159945…`); `test/rd08/nested-constant-index.spec.test.ts` (`f6b5eca02c00e5bf…`) with `-vice` (`efd04fb9c738d21f…`); `test/rd08/constant-record-index.spec.test.ts` (`3a9185720d68d89c…`) with `-vice` (`7401e137deb89f73…`). Record on `d38cc8a9`: host RED ST-4n 2 (positive `balanced`/`speed` unknown), ST-4o 1 (record-field positive in `speed`), ST-4p 2; serial VICE 37/37, 55/55, 28/28 (behaviour already correct; the missing piece is the proof). ST-4q (shared home with an earlier unbounded occupant, identified by source identity in both modes after RV-009) passes before implementation and is frozen as a guard: `test/rd08/shared-home-index.spec.test.ts` (`7d538d0c30123ba5…`, 8/8) with `-vice` (`b977a2eb09ee9641…`, 37/37).

## 1.4j.2 witnesses (2026-12-20)

ST-4k authored by an implementation-blind spec author from row ST-4k only, using build-only probes of public artifacts, and
independently reviewed (RV-007: the VICE precondition requires, for the same optimized build, a regression on one source arm and
a net saving across both arms). Frozen as guard oracles: `test/rd08/route-trade-balanced.spec.test.ts` (`6659ad20564e6400…`) and
`test/rd08/route-trade-balanced-vice.spec.test.ts` (`607f3febcab5e5c7…`). Record on `d4b17a5d`: host 6/6 pass (today `balanced`
keeps `none` only because every bound is unknown); serial VICE 30/30, `size` and `speed` −180 clocks on the fill arm and +14 on
the store arm (−166 combined), `balanced` equal to `none` on every input. Page-crossing and missing-correspondence cases were
probed and are infeasible from public evidence; 1.4j.2 covers them with implementation-level refusal controls.

## 1.4s witnesses (2026-12-20)

ST-4l authored by an implementation-blind spec author from row ST-4l only and independently reviewed (no findings). Frozen:
`test/rd08/returned-value-branch.spec.test.ts` (`cd782e03ecd429ad…`, 28 tests) and
`test/rd08/returned-value-branch-vice.spec.test.ts` (`79aa2f7ea86589938…`, 172 tests). Record on `c2de55db`: host 28/28 (builds and
selected candidates); serial VICE 6 RED / 166 pass. The tail-call shift takes the wrong arm in `speed` and `size` for (1,3) and
(3,0), and the forwarded shift in `size` for (1,3) and (1,0): the caller branches after `jsr` with no reload while the callee reaches
the shift through `jmp` and exits with Z from its counter. Direct shift, multiply, divide and remainder pass.

ST-4m (decimal results, same review path, no findings). Frozen: `test/rd08/decimal-result-branch.spec.test.ts` (`93a402c3868de199…`, 24 tests) and `test/rd08/decimal-result-branch-vice.spec.test.ts` (`f24029eb23ea225d…`, 188 tests). Record on `c2de55db`: host 24/24; serial VICE 30 RED / 158 pass. Decimal-mode `adc` sets Z from the binary sum, so optimized callers of a returned `bcd_add` take the wrong arm in both directions ($99+$01 → $00 with binary $9A; $80+$80 → $60 with binary $00): sum and tail sum in `speed`/`size`, forwarded sum in `size`, six inputs each.

## 1.4h.2 results and approved amendment (2026-12-19)

1.4h.2: stores through a callee's hidden result pointer and through struct-borrow pointers are proved from an SFA-carried result-backing
relation (direct object or subobject, anonymous caller temporary, forwarded destination; finite indirect calls keep their original
operation). Reviews: correctness RV-005/006, platform TP-2601, SFA/ABI SF-2402..2404 found and closed; machine-code audit re-derived the
record clocks exactly. Slither blocker class B 45/45 cleared, all four Slither PRGs unchanged; ST-4g now GREEN (host 16/16, VICE 33/33).
Selection changes: record `speed` 896 → 876 B (53,960 → 53,932 clocks); `retained-high-address` `size`/`speed` 912 → 797 B, because new
nested-copy destination labels let the observer admit an existing pointer-free candidate (ablation-confirmed; independent semantic and
machine-code check). User-approved amendment of `test/rd08/retained-high-address.spec.test.ts` (now `a47ad01850a26d7d…`): caller 38 B / 52
cycles → 22 B / 32 cycles, PRG limit 914 → 799, zero borrowed-parameter locations, exact `query` body, eight-instruction caller, and a
construction check that the row is staged in a disjoint eight-byte temporary and copied into the snapshot; the original retained-X
assertions moved intact to `packages/compiler/src/services/retained-high-address.impl.test.ts` (independent oracle review closed).
1.4g.2: joint bound+layout walk, shared receipt walk, single receipt-root list, in-place prefix check and merged check-and-capture: about
40% fewer hashed bytes in total, every check kept, all compared artifacts byte-identical. Gate: host tier green except the known REDs
(one CLI `--help` load timeout passed alone, noted on #261); 27 affected serial VICE files pass apart from the expected ST-4h/ST-4i REDs.

## 1.4h / 1.4i witnesses (2026-12-18)

ST-4g and ST-4h authored by an implementation-blind spec author from rows ST-4g/ST-4h only,
independently reviewed (RV-002: the unchecked index now spans the full address domain from a word
row and byte column; RV-003: the out-of-range run is memory-only, untimed) and frozen:
`test/rd08/typed-store-cycles.spec.test.ts` (`bb7b319f45478467…`),
`test/rd08/typed-store-cycles-vice.spec.test.ts` (`fb6b89056e1d836c…`),
`test/rd08/unbounded-index-cycles.spec.test.ts` (`3255cc625606dfec…`) and
`test/rd08/unbounded-index-cycles-vice.spec.test.ts` (`343bcd35d6c8939f…`).
Pre-implementation RED on `402ac405`: host ST-4g 12 RED (bounds unknown) / 4 GREEN (unprovable
variant may stay unknown); host ST-4h 16 RED (8 unknown cycles, 8 missing `assumption` entries) /
8 GREEN (raw write already known; control's no-assumption check). Serial VICE ST-4g 12 RED / 21 GREEN
and ST-4h 8 RED / 49 GREEN (calibration 329,217; objects, guards, stack, exactly-once stores and order
all pass). Measured entry-to-return clocks none/size/balanced/speed: record 54,533/53,932/54,533/53,960;
bitmap 169,723/168,924/169,723/168,924; table 32,113 in all modes; ST-4h inside 1,147/1,159/1,147/1,159;
control 1,157 in all modes.

## 1.7 first phase-exit attempt (2026-12-16, historical)

Superseded by the 2026-12-22 exit. `knownYSelection` below no longer exists: one-pass selection
(`whole-program-selection.ts`) keeps its protection, because a rebuild must beat or tie every entrant.

Complete gate on `d97caa3e`: install, build, typecheck pass; compiler 335 files / 5,267 tests (2
skipped); CLI 70, language server 21, VS Code 18; host root 7,154/7,160 (the 6 owned value-oracle
failures). `test:full` stops after that host failure, so the VICE tier runs separately on the final
tree.

Fix tree (RV-1701/1702, SF-1701, RV-1801): typecheck passes; compiler 336 files / 5,272 tests (2
skipped); host root unchanged at 7,154/7,160 (same 6 owned failures). Serial VICE: 211/212 files pass.
`test/rd04/word-bitmap-stride.spec.test.ts` failed once (`$03ff scale`: SP 244, expected 241), then
passed 5/5 alone. Its `none` PRG is byte-identical on `d97caa3e` and the fix tree (2,292 B, SHA-256
`0b222990…c646`), so the fixes cannot cause it. Likely cause: the oracle reads the caller's SP at a
store stop that can land after an interrupt frame (exactly 3 bytes). A frozen-oracle hardening goes
to the user; not edited. Probe programs unchanged (Slither `size` 2,746 B / 45 SFA / 12 ZP).

| Review | Result |
|---|---|
| Correctness | RV-1701 (MAJOR): the known-Y rebuild also ran when selection was unresolved and was compared only with the fallback, so it could publish past an unknown competitor. Fixed: a rebuild is tried only for a selected winner, must be strictly cheaper, and must win the ordinary selection over every competitor (`knownYSelection`; the evidence uses that selection). RED with the old rule on the reviewer's counterexample. RV-1702 (MINOR): duplicate successor helper removed. |
| Machine code | No wrong code or worse selection. MC-1701: finite word loops above 256 trips keep unknown cycles, so Slither `balanced` stays `none`; owned by new task 1.4b. |
| SFA/ABI | SF-1701 (MINOR): fixed as above. |
| Target platform | No findings. Consuming device reads, acknowledgement, interrupts during Y reuse, end-to-end restoration for the new combinations and raster timing remain Unknown, not claimed. |

## 1.5b result (2026-12-16)

`services/size-observer-borrowed-field.ts` proves Y at each block's entry itself (`blockEntryY`): known
only when every in-function predecessor leaves the same byte; unknown for the routine's first block, a
block with no predecessor, and any block whose start address another routine's transfer or any operand
resolves to (label + offset, absolute value, every alias at that address). `selectedY` uses that value
when the read's block selects nothing before the read; only the block's own writers are offered for
removal.

- Witness: an arm read with its own `LDY` removed was RED (`null`), now accepted with `y` = field
  offset; unedited control accepted; disagreeing join, routine entry, back edge into the entry, an
  absolute operand and `JSR routine+offset` naming the block all rejected; unrelated-address control
  accepted. 16/16.
- Mutations killed: disagreeing join trusted; entry proof unused; absolute operands ignored; label
  offsets ignored. **Surviving:** removing the first-block rule. The address scan already resolves
  `JSR f` to the first block, so every called routine's first block is unknown anyway; the rule
  remains for entries no instruction names (data-table vectors, the program entry). Reviewed and
  accepted as a recorded limitation.
- Reviews: correctness RV-801 (label names instead of resolved addresses) and RV-802 closed; SFA SF-801
  closed. Boundary: known address references to block starts, aliases included; not a proof for
  computed entries into a block's interior, and no interrupt-route qualification.

- MC-703/MC-704 (uncovered store/reload pair; position-recorded loads kept), minor parity debt:
  issue #256.

## 1.4t / 1.4u / 1.4w witnesses (2026-12-21)

Authored implementation-blind from rows ST-4r, ST-4s and ST-4t, independently reviewed (RV-012 speed compares only paths known on both
sides; RV-013 fixture qualification for the unknown-loop program; the candidate check compares the complete discovery inventory) and frozen.
RED evidence at `718e3bca`:

| Witness | File | SHA-256 (16) | Result at `718e3bca` |
| --- | --- | --- | --- |
| ST-4r | `test/rd08/unbounded-input-index.spec.test.ts` | `c54f0a7a9ddcb259` | 7/9; masked control loses its bounds in `speed`/`size` (cause under attribution in 1.4t) |
| ST-4r | `test/rd08/unbounded-input-index-vice.spec.test.ts` | `474e5cff11584790` | 2/2 (behaviour companion) |
| ST-4s | `test/rd08/many-loop-pricing.spec.test.ts` | `482025ce26ef95e4` | 1/3; entry-to-return bound unknown in `none` and `balanced` |
| ST-4s | `test/rd08/many-loop-pricing-vice.spec.test.ts` | `0558b37fd9688cb7` | 3/5; known-bound checks RED |
| ST-4t | `test/rd08/none-floor-selection.spec.test.ts` | `d46ffa2bde358387` | 4/11; `none` missing from `speed`/`size`, `size` 707 > 703 B, `speed` startup 454 > 447 |
| ST-4u | `test/rd08/steady-loop-code-safety.spec.test.ts` | `b0a28823aef4d132` | 24/44 on `024155e5` (rechecked on a fresh build); startup and loop bounds known without an assumption after an unproved store, and exact 3 for an overwritten loop |
| ST-4v | `test/rd08/unresolved-fallback-selection.spec.test.ts` | `8d6d93bc503486e2` | 9/10 on `024155e5` (rechecked on a fresh build); `speed` publishes 935 B although a recorded 927 B optimized build has equal resources and equally unknown timing |
| ST-4w | `test/rd08/borrowed-zero-page-restore-vice.spec.test.ts` | `d62567baf789679a` | 38/40 in VICE on `024155e5`; `speed` does not restore 130 and 141 borrowed bytes. `size` hides the fault there because of the 1.4z fallback fault. Amended before its first commit with the user's approval (2026-12-22): the build-size guard checks `size`, because `speed` correctly picks the faster unrolled startup |
| ST-11 | `test/rd08/direct-operand-delivery.spec.test.ts` | `15de88d17b243bea` | 10 RED / 9 control on `2a170a46` |
| ST-11 values | `test/rd08/direct-operand-delivery-vice.spec.test.ts` | `448cbae9b867159d` | 20/20 in VICE on `2a170a46` (control) |
| ST-11b | `test/rd08/frame-operand-delivery.spec.test.ts` | `8d145dcd9c660892` | 12 RED on `2a170a46` |
| ST-11b values | `test/rd08/frame-operand-delivery-vice.spec.test.ts` | `e9d4a6ccc711e446` | 32/32 in VICE on `2a170a46` (control) |
| ST-11c | `test/rd08/single-destination-delivery.spec.test.ts` | `3d69c5a16dd4c0cc` | 14 RED / 10 control on `2a170a46` |
| ST-11c values | `test/rd08/single-destination-delivery-vice.spec.test.ts` | `4d28f9c754bacf5f` | 80/80 in VICE on `2a170a46` (control) |
| ST-12 | `test/rd08/rotated-loop-layout.spec.test.ts` | `e863c6464c103795` | 18 RED / 46 control on `2a170a46` |
| ST-12b | `test/rd08/hot-branch-page-placement.spec.test.ts` | `8668a8078d123dc7` | 12 of 104 placement variants RED on `2a170a46` |
| ST-15/16 cost | `test/rd08/fill-loop-lowering.spec.test.ts` | `681cf77d1b7aa590` | 12 RED / 16 calibration checks on `2a170a46` |
| ST-7 | `test/rd04/temporary-storage-lifetime-optimized.spec.test.ts` and `-vice` | `35975bd55ee3af8a` / `6093694a1d045e98` | GREEN (host 9, VICE) on `94da9efd` |
| ST-8 | `test/rd08/optimized-private-storage.spec.test.ts` and `-vice` | `ba9966771584c3a7` / `7cc2699666738bcf` | GREEN (host 18, VICE) on `94da9efd` |
| ST-23 | `test/rd08/address-formed-local-sharing.spec.test.ts` and `-vice` | `523cac1be626b347` / `df30387d97fb7c53` | host RED (one home, named 2 of 1, total 4 of 1); VICE 8/8 GREEN |
| ST-25 | `test/rd08/local-lifetime-sharing.spec.test.ts` and `-vice` | `dc8ba182cc791a67` / `1d68aaf461ac7d05` | host RED: all totals, named values in 7 of 9 cases; overlap checks 24/24 and VICE 40/40 GREEN |
| ST-15/16 values | `test/rd08/fill-loop-lowering-vice.spec.test.ts` | `ee4f4425271887a0` | 72/72 in VICE on `2a170a46` (control) |
| ST-24 | `test/rd08/fixed-borrow-word-index.spec.test.ts` | `ff5850009b456505` | 12/15 on `024155e5`; address forming takes 24 B and 36 cycles because the base is read from memory. Amended before its first commit with the user's approval (2026-12-22): an immediate `#<(label)` was priced as an indirect access, and the `size` fixed-board case moved to its own file |
| ST-24 | `test/rd08/fixed-borrow-word-index-size.spec.test.ts` | `ff67237e8b93077d` | 0/1; stays RED and uncommitted until 2.2 (24 B against 22 in `size`) |
| ST-24 | `test/rd08/fixed-borrow-word-index-vice.spec.test.ts` | `17e97082e4a82c85` | not run yet (behaviour companion) |
