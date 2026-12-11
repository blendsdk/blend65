# Execution Plan: T-304 Ledge Room expert parity

> **Parent**: [Index](00-index.md)
> **Progress**: 36/37 tasks (97%)
> **Status**: The latest verified public `size` is 1,196 B against the
> pinned 1,106 B ceiling. Final parity remains open.
> **CodeOps Artifact Schema**: 1

## Implementation Phases

| Phase | Deliverable                                                          | Depends on                                                        | Tasks |
| ----- | -------------------------------------------------------------------- | ----------------------------------------------------------------- | ----: |
| 1     | Pinned independently reviewed expert and baseline evidence           | Plan preflight and execution authorization                        |     6 |
| 2     | Proof-only admission of the room's existing raw and platform effects | 1                                                                 |     6 |
| 3     | Bounded multi-helper dead restore                                    | 2                                                                 |     5 |
| 4     | Equivalent sprite arithmetic and delivery                            | 2 and 3 green                                                     |     5 |
| 5     | Equivalent ordered indexed write loops                               | 2 and 3; use the last green artifact if 4 is held for composition |     5 |
| 6     | Final cost and composed placement                                    | 3–5; includes any validated non-win held for composition          |     5 |
| 7     | Full parity verdict or a measured stop                               | 1–6                                                               |     5 |

> These task checkboxes are the sole progress authority. Mark `[~]` before work and `[x]` only
> after the stated proof passes; use `[!]` with the concrete blocker. Update the progress header
> and derive roadmap status at each coherent green checkpoint. Resume at the first unclosed task
> from the last recorded validated artifact. No execute or source/oracle edits while preflight
> findings, a material ambiguity or required evidence remain open. After authorization follow
> specification → RED → implementation → GREEN → hardening. The exact verification slices live
> in [the strategy](07-testing-strategy.md#verification). Use the `git-commit` skill at green local
> checkpoints; do not push. Estimated bounded work: 65–100 owner hours plus serial machine runs;
> a measured architecture blocker is outside the estimate and requires a separate plan.

**Verify (gate)**: [Impact checkpoint and exact test slices](07-testing-strategy.md#verification).

**Early stop:** At any phase, record the best validated public `size` PRG and exact remaining byte
gap when a ceiling exists. If it does not, say which obligation or observation is unproved.
Include the largest demonstrated remainder, blocking proof or oracle, available fallback, and
smallest further probe. Keep T-304 open; this evidence does not require reaching Phase 7.

**Bounded composition exception:** If a locally smaller candidate in phases 3–5 passes all
correctness checks but loses on the publicly closed cost because of padding, keep the incumbent
unchanged and the failed selection task open. Keep a reproducible candidate diff and closed
measurements outside production; record the hold as a local non-win only. An independent lane can
proceed on the last green compiler if it does not depend on the held change. This is the only
unclosed-task exception: a proof failure or other required dependency is a hard stop, not a local
non-win. **6.2.1** may run early as a disposable, non-publishing probe and may receive the held
candidate even though its phase has not completed. No repair credit attaches to the probe. Any
production composition must first have the ST-07 specification/RED controls and then pass both
phases' public, serial VICE and review gates on the same winning artifact. If the combined
candidate still loses, leave it out, record the measured non-win, and keep T-304 open if a parity
gate is not met.

## Phase 1 — Reference before repair

> **Phase baseline tree**: `afc27faa2ce303f867f1405b0234df3e76628185` (`6cf53dbf`).
> **Scope**: Strict. Changes are confined to the plan's execution and measurement records, the
> feature roadmap, the new equal-work assembly and behavior fixture, and the isolated ST-10
> assertion outside test discovery. The measurement record includes the archived native logs
> and ACME evidence.
> **Reasoning**: xhigh — equal effects, measured timing, independent reference and authors
> **Evidence**: [Baseline, independent candidate and native timing counterexample](08-phase-1-measurements.md).

### Session 1.1 — Specification evidence

- [x] 1.1.1 Assign independent behavior and assembly authors and freeze inputs, fixtures and observation contract (ST-01–03; reference design). ✅ (completed: 2026-12-07 16:04; Separate blind assembly and behavior authors assigned; fixture interfaces and observation contract frozen.)
- [x] 1.1.2 Run baseline public four-mode and historical twin characterization; pin baseline hashes/resources, actual rejections, control results, and auditable negative checks (ST-01–03). ✅ (completed: 2026-12-07 16:17; Four public modes and historical twin replayed (5/5); pinned bytes/resources and native timing, address/value and CIA latch controls in 08-phase-1-measurements.md.)

### Session 1.2 — Reference fixture

- [x] 1.2.1 Author `test/measurements/ledge-room-equivalent.asm` from the independent packet; record ACME report, symbols and complete bytes (reference design). ✅ (completed: 2026-12-07 16:17; Strict ACME emitted 756 B with pinned hash and labels. Candidate size is not a qualified ceiling.)
- [x] 1.2.2 Measure calibrated unwrapped clocks and independent behavior/ordered-effects runs via `test/measurements/ledge-room-equivalent-vice.spec.test.ts` and bounded native monitor probe (ST-01–03, AR-7). ✅ (completed: 2026-12-07 17:12; Four matched native gameplay paths, 122 capture/use events both with and without retained NMI, and 7/7 serial VICE tests; calibrated AR-7 controls pass.)

### Session 1.3 — Hardening and verification

- [x] 1.3.1 Obtain independent semantics, target, SFA and machine-code reviews of equivalence/realism. Challenge effect-order, extra-frame and same-final-state false positives. ✅ (completed: 2026-12-07 17:18; Independent machine, semantics, ABI and platform checks on final identity; platform recheck closed both final-hash and endpoint findings.)
- [x] 1.3.2 Pin reviewed ceiling, raw evidence identities, active obligations/path limits and a reconciled residual ledger in this plan folder. Run and freeze the exact ST-10 public byte assertion in isolation against the unchanged compiler (LR-1–2). Stop until complete; no production edit. ✅ (completed: 2026-12-07 17:18; Ceiling 1,106 complete bytes; ST-10 isolated RED only at 2,375 > 1,106. Final artifact, oracle and native identities recorded.)

## Phase 2 — Proof-only candidate admission

> **Reasoning**: xhigh — source effects, loop envelopes, closed identities and publication failures
> **Evidence**: [Public and native candidate admission checks](09-phase-2-admission.md).

### Session 2.1 — Specification tests

- [x] 2.1.1 Author ST-06 in `vic-sprite-candidate-closure.spec.test.ts`; record unchanged-room public RED, individual rejection causes from minimal fixtures, and typed terminal/fallback controls. Include an existing ordered-effects shape before changing emission. ✅ (completed: 2026-12-07 17:42; Frozen independent oracle bcef86f5…; three expected admission REDs, 27 passing public controls across the baseline runs, plus two unchanged serial VICE witnesses.)

### Session 2.2 — Implementation

- [x] 2.2.1 Close exact pure-field acceptance in the borrow observer with symbolic identities and final effective offsets on both layouts (design B.1). ✅ (completed: 2026-12-07 17:45; Public pure admission, escape fallback and both placement witnesses pass (10 directed); serial VICE selected Closed and stored $31/$3D. Both room recipes now reach the actual raw/platform guard.)
- [x] 2.2.2 Prove bounded source loop and device effects for the existing raw and typed operations of the actual room in the existing observer owners. Do not select new loop instructions in this phase; stop if the authenticated unchanged-effects path cannot reach comparison (design B.2). ✅ (completed: 2026-12-07 18:05; Exact three original loop domains and typed device proof; mixed control 4/4, two real feasible public room tuples, 2,370 B selected while none is byte-identical; unchanged serial VICE 5/5.)
- [x] 2.2.3 Preserve the preferred-layout handoff's acceptance/rejection/terminal outcomes through publication and scope the distinction to the affected path (design B). ✅ (completed: 2026-12-07 18:08; Packed-only failure was RED while ordinary fallback passed; all 3 focused controls now pass, including original public generation retained byte-for-byte and no new publication.)

### Session 2.3 — Hardening and verification

- [x] 2.3.1 GREEN ST-06 with public authenticated non-identical final tuples and ST-02 pointer trace; challenge late rejection, stale selector, invariant failure and actual ordinary fallback. ✅ (completed: 2026-12-07 21:00; Frozen ST-06 30/30 and independent earlier placement oracle 1/1; distinct 2375/2183 optimized entrants, stale-selector, preferred-layout refusal and no-publication controls pass; exact pointer values and 2173 matched neutral effects confirmed.)
- [x] 2.3.2 Run candidate-admission slice and serial VICE cases; require independent correctness, ABI and platform review before accepting the prerequisite for phase 3. ✅ (completed: 2026-12-07 21:02; Exact 2183 B production entry/neutral traces and affected checkpoint pass. Independent correctness, ABI, platform and byte-accounting reviews clear; earlier-only startup invariant RED/GREEN with no new generation, four hashes unchanged.)

## Phase 3 — Dead restore

> **Phase baseline tree**: `1002719280e35a73f5ad1ae6db8d6b349f0aacda` (`cc222603`).
> **Reasoning**: xhigh — exact reachability and caller/device restoration

### Session 3.1 — Specification tests

- [x] 3.1.1 Author ST-04–05 in the two declared public test files; run public RED for multi-helper dead restore and green for returning/raw, singleton and canonical fallback controls. ✅ (completed: 2026-12-07 21:22; Frozen independent public oracle edfcb866…: three restore/admission REDs and 27 green; native a131e7ec…: one restore-only RED after firmware checks and six green returning/observer/initializer/IRQ/NMI controls. Existing machine25, public8 and serial capture3 green.)

### Session 3.2 — Implementation

- [x] 3.2.1 Extend `machine/lower-startup.ts` using exact closed call/initializer facts and selected-machine reachability (design A). ✅ (completed: 2026-12-07 21:24; 26 directed machine tests pass. Selected graph preserves helper bodies, retains a return continuation even with false source summary, and rejects unproved transfer and startup targets.)
- [x] 3.2.2 Wire candidate-only selection via `machine/lower.ts` and existing candidate and final observer consumers. Keep the exact selectable full-restore optimized incumbent under its own ID, canonical proof/fallback, and all selected helpers; no singleton raster rewrite on the new path. ✅ (completed: 2026-12-07 21:37; Public ACME and serial native witnesses pass. Separate feasible 2183 B full restore and 1857 B trial; singleton and canonical fallbacks retained; trial-only terminal fault creates no generation.)

### Session 3.3 — Hardening and verification

- [x] 3.3.1 GREEN ST-04–05; mutation-test omitted return edge, unknown transfer, stale fact, singleton rewrite and raw observer fallback; compare entry and caller state. ✅ (completed: 2026-12-07 21:37; Frozen ST-04 30/30 and ST-05 7/7; selected return, opaque branch bypass, stale and unknown facts refuse; both exact production hashes match 122 seeded entry events, 2164 ordered effects and eight AR-7 samples in stock and retained NMI.)
- [x] 3.3.2 Run Restore slice and changed Ledge replay serially; independent artifact/ABI/platform review and local checkpoint with actual PRG delta. ✅ (completed: 2026-12-07 21:58; AR-9 exact approved oracle: restore-present baseline RED, public 61/61, retained-candidate implementation 6/6, serial VICE 12/12 with artifact hashes unchanged. Earlier scoped 2489+2 skips / 41 / 16 and final RD-08 pins 15+17. All bounded reviews clear.)

## Phase 4 — Sprite arithmetic and delivery

> **Phase baseline tree**: `afd04e6053ca2a1ff6912e1af9c73f3dc0cf90d5` (`24ebc451`).
> **Reasoning**: xhigh — bit demand, flags across MMIO and static homes

The unchanged isolated ST-10 fails only at the whole-file assertion:
`expected 1857 to be less than or equal to 1106`. Baseline call-return linkage
passes 30/30 on the host and C64 lowering passes 3/3. The fixed-slot sprite
and call-return VICE controls pass 6/6 in one serial run.

### Session 4.1 — Specification tests

- [x] 4.1.1 Author separate behavior and assembly/cost checks for ST-08; public RED for both named-local wide paths and independently for pointer reload. Characterize literal versus runtime provenance; preserve full-use and exact device-effect controls. ✅ (completed: 2026-12-07 22:16; Frozen host fe1b3463… has four expected coordinate REDs, two independent pointer REDs, one closed-cost pass. Frozen serial fb087709… 7 controls pass on baseline (six plus typed alternate-screen fixture rerun); live $0200 correct and known literal discrepancy characterized.)

### Session 4.2 — Implementation

- [x] 4.2.1 Select bounded demand/projection before static allocation and verify status-safe delivery through existing `machine/lower-function.ts` and `machine/lower-c64.ts` paths (design C). ✅ (completed: 2026-12-07 22:22; Public coordinate and closed-cost slice 5/5, direct comparison 1857→1793 complete PRG; actual existing candidate closure, selected home and fallback remain in gate.)
- [x] 4.2.2 Remove the proved redundant pointer delivery using the existing selected address/store facts; price each alternative in the final artifact. Leave unrelated call or register changes out of this diff. ✅ (completed: 2026-12-07 22:27; Both public pointer witnesses GREEN, including isolated default-screen delivery. Complete optimized Ledge PRG 1793→1729 with pointer trial; earlier full and projection-only recipes remain feasible.)

### Session 4.3 — Hardening and verification

- [x] 4.3.1 GREEN ST-08 including terminal carry, live P/window, dynamic slot and mixed-consumer controls; verify final homes/clobbers against both equal-work oracles. ✅ (completed: 2026-12-07 22:42; Exact public ST-08 7/7 plus 512 candidate-active all-byte/two-carry VICE executions, exact alias and returning pointer control, verified SFA 18→12 B, equal-width ADC saves four more actor clocks; no oracle edits.)
- [x] 4.3.2 Run Sprite slice and Ledge VICE; review independently and commit only against actual assembled and closed deltas. ✅ (completed: 2026-12-07 22:43; Exact 1729 B / all three optimized, none byte-identical; 122 captures and 2164 ordered effects in stock and latch-444 plus eight AR-7 samples. 2491+2 skips / 101 / 32 affected; final 8 host and 12 VICE. Correctness, ABI, platform and output reviews clear. See 11-phase-4-sprite-delivery.md.)

## Phase 5 — Ordered raw writes

> **Reasoning**: xhigh — NMOS bus effects, phased loop facts and zero-page interference
> **Phase baseline tree**: `f91847a414816cadd3dca5096e930d657739c2eb` (`40f1a952`, clean)
> **Scope**: strict. The two ordered-fill oracles, existing raw ordinal/loop lowering and
> candidate observers, focused ordered-fill lowering and proof, and phase evidence,
> progress and file-size records. The public Room source and existing oracles are frozen.

### Session 5.1 — Specification tests

- [x] 5.1.1 Author ST-09; public RED on address reconstruction, staged cases for row and page-plus-tail, with write order, canary and dummy-read controls. ✅ (completed: 2026-12-07 23:11; Independent ST-09: eight isolated address-reconstruction REDs on 40f1a952, passing parser and refusal controls; all 23 native controls pass after typed row stimulus calibration (21 unchanged plus the two matching row reruns). Combined Room lexical loop attribution is being corrected independently before its final freeze.)

### Session 5.2 — Implementation

- [x] 5.2.1 Deliver the B-proved `<40` and reset/`<=15` use-site ranges through existing ordinal and memory seams; prove both rows and their exact exit values (design D). ✅ (completed: 2026-12-07 23:14; Both independent host row sites green and CIA refusal preserved. VICE validates exact row writes and live 40/16 in none and actual selected size row build. The closed Room trial is feasible at the same 1729 B, with 4 B less resident storage; composition retains it.)
- [x] 5.2.2 Close the bounded page/tail alternative through the existing loop selection and final observers; compare real costs including additional pointer homes and borrowed ZP capture. ✅ (completed: 2026-12-07 23:39; Public host ST-09 21/21. Exact absolute 1665 B, 56 B fill, 36 B padding. Disposable alternative closes two disjoint ZP pairs at $02/$04 and same 410 B entry/capture set; 37 B fill ties at 1665 B under ordinary and packed layout (55 B padding), with more nominal fill cycles. Keep absolute; timed gates pending.)

### Session 5.3 — Hardening and verification

- [x] 5.3.1 GREEN ST-09 on the actual selected output; recheck every boundary and late fallback, certificate disjointness and MMIO order. ✅ (completed: 2026-12-07 23:43; Exact ST-09 native stimuli activate pages for 1,255,256,257,768,1000; live row recipe observes 40/16, CIA pending bit and zero-trip preserved. Three final proof-gap mutations reject exact invalid operands or edges.)
- [x] 5.3.2 Run Raw write slice and Ledge serial replay; machine, ABI and platform review before selecting a winning candidate and committing. ✅ (completed: 2026-12-07 23:43; 3038+2 existing skips / 89 / 48 affected before guard; final build/typecheck, 22 public, 28 serial plus exact stock/latch 122+9 startup and 2164 effects, eight four-wait groups. 1665 B all optimized, exact ACME hash in Phase 5 evidence; independent scoped findings clear.)

## Phase 6 — Closed cost and packing after lowering

> **Reasoning**: xhigh — combined size, layout, timing and proof effects
> **Phase baseline tree**: `bd81a730359358133fa6a6390daf0a9e783f78d3` (`aeffcd81`, clean)
> **Scope**: strict. The additive public cost oracle, disposable closed layout comparisons,
> existing packing and candidate seams only if a verified alternative wins, and phase records.

### Session 6.1 — Specification tests

- [x] 6.1.1 Author ST-07 public cost-reversal witness and pinned-placement/refusal controls. Record RED only for a demonstrated packing or candidate defect. If the incumbent already selects correctly, retain the passing comparator control. ✅ (completed: 2026-12-07 23:56; Independent additive ST-07 final SHA-256 2b6b6a9e986c556830e6c9488d27da3b9e27d7f7a1aab6a42cecec12a1882491. Original baseline comparator 7/7; exact mode identifier refinement rechecked balanced/speed 2/2 on aeffcd81.)

### Session 6.2 — Implementation and bounded composition

- [x] 6.2.1 Measure the fully combined selected body against ordinary placement and one justified alternative if padding is limiting. Carry any bounded isolated local non-win into this check or demonstrate it cannot reverse at closure (design B.3–4 and E). ✅ (completed: 2026-12-07 23:52; One map-derived $0CC0 reservation yields 1631 B absolute and 1626 B two-pointer after a 1665 B ordinary tie. Both exact disposable stock and latch-444 VICE traces retain 122+9 startup and 2164 effects with eight AR-7 groups. Challenge permits bounded existing suffix reclosure; production pointer proof still required.)
- [x] 6.2.2 Implement only the winning bounded placement/selection delta through existing closed optimized recipes. Preserve explicit placement and both fallback/failure semantics; keep `none` as a measured control. ✅ (completed: 2026-12-08 00:16; Exact public composed artifact 1626 B 68bc8823… verified by ACME and stock/latch serial replay; absolute suffix and both ordinary alternatives retained; pinned, fallback and all four mode evidence preserved.)

### Session 6.3 — Hardening and verification

- [x] 6.3.1 GREEN ST-07 and ST-06 refusal/invariant controls; recheck ACME code/padding reversal, branch-page cost, unchanged mode logic and identity fallback. ✅ (completed: 2026-12-08 00:20; 166 affected integration plus 1 real cost-reversal companion; frozen ST-07 7/7 and ST-06 terminal/no-publication and retained-restore controls passed. Exact ACME three-way ranking; dropping composed publication gives 1631 versus 1626. No extra loop branch page cost.)
- [x] 6.3.2 Verify the placement slice and serial Ledge case; review the final layout/effects separately from the instruction changes and record surviving PRG costs. ✅ (completed: 2026-12-08 00:20; Affected gate: 2495 compiler + 2 skips, 166 integration plus the direct integration companion, 69 serial VICE across eight files. Last three VICE files completed separately after combined timeout. Exact public stock/latch trials fresh; independent correctness, SFA/ABI, platform, machine, semantics and host-cost reviews recorded.)

## Phase 7 — Close or stop with evidence

> **Reasoning**: xhigh — full artifact and contract reconciliation

### Session 7.1 — Specification gate

- [x] 7.1.1 Run the exact phase-1 ST-10 assertion against the current candidate before admitting the unchanged specification to normal discovery. A mismatch or missing pin blocks closeout. ✅ (completed: 2026-12-08 00:20; Frozen ST-10 verified unchanged SHA a48c1873… in isolated real integration tree. Every input/artifact pin passed; sole intended parity failure 1626 <= 1106. Ordinary discovery still excludes it.)

### Session 7.2 — Measurement, no new production change

- [x] 7.2.1 Build the four-mode public matrix and sum exact bytes, category deltas, resources, path timing and selected/rejected candidates. If any gate misses, reproduce and rank the residuals (design E). ✅ (completed: 2026-12-08 00:20; Four public modes reconcile in Phase 7 evidence: three 1626 B optimized, none 2335 B separate. Remaining 520 B = 393 application + 79 drawing + 39 entry category + 9 fill. Whole-path timing unknown.)
- [x] 7.2.2 For residuals, use disposable matched startup, condition, movement or call probes and an independent challenger. Return the smallest supported next packet or the concrete architecture decision; no code or scope expansion in this phase. ✅ (completed: 2026-12-08 00:20; Matched ACME contrasts: floor 24 vs22, atGate 59 vs22, Room explicit-arm probe 1626 to1601 B. Independent challenge recommends bounded optimized comparison-tailed && returns, preserving raw tails, ordinary fallback and none; no broader design yet justified.)

### Session 7.3 — Hardening and verification

- [!] 7.3.1 Verify final ST-10 and serial native paths, retained oracles, reproducibility, and checkpoint breadth per AR-6. Require independent machine, platform, ABI and semantics reviews to sign the same artifact. 🚫 (Blocked: Frozen ST-10 still fails: the [1,189 B public build](../ledge-room-parity-batch/08-batch-measurement.md#remaining-complete-prg-gap) exceeds the qualified 1,106 B ceiling by 83 B; 2026-12-11.)
- [ ] 7.3.3 Before any parity closeout, replay frame cadence on the exact final artifact with native VICE monitor clocks (AR-7). Record unwrapped clocks and raster phase for each accepting `$D012` read, each `$DC00` sample, and each stock IRQ entry and exit. Cover consecutive update groups, both enemy directions and an IRQ phase near line 251, calibrated against a known span longer than one PAL frame. Attribute every gap. Open since S3b (TP-001); the [1,189 B interim replay](../ledge-room-parity-batch/08-batch-measurement.md#public-implementation-result) confirms 25 updates with stock IRQ covering both missed windows. Replay remains due on the eventual parity image.
- [x] 7.3.2 Close only on LR-1–5. Otherwise keep the owner open and record actual remaining bytes and blocked proof; no weaker acceptance, hidden debt or release claim. ✅ (completed: 2026-12-08 00:20; Stop branch recorded: T-304 remains open with actual cost and failed gate. Final current artifact preserved; no weakened acceptance or expanded compiler work.)
