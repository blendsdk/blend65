# Ambiguity Register: Ledge Room expert parity

> **Status**: ✅ GATE PASSED — sixteen items resolved
> **Last Updated**: 2026-12-09

| ID   | Category                        | Decision                                                                                                                                                                                                                                                             | Status      |
| ---- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| AR-1 | Non-functional / acceptance     | User chose **Require whole-program parity**. Keep the repair open until independent assembly with equivalent obligations sets the final ceiling and the compiler meets or beats it. The original twin's 769 B is comparison evidence.                                | ✅ Resolved |
| AR-2 | Scope / dependencies            | User confirmed a new bounded task under `blend65-v4`, using RD-08 as authority without reopening the RD or changing Specification 4.0, Ledge Room source, the existing twin or existing test expectations.                                                           | ✅ Resolved |
| AR-3 | Verification / modes            | User chose **Gate on size (Recommended)**: `size` is the complete-PRG parity gate; record all four modes. Preserve legal behavior and each optimized mode's existing objective; never convert absent comparable timing into a win.                                   | ✅ Resolved |
| AR-4 | Behavior / data / observability | User confirmed a separately reviewed equal-work reference and independent behavior, complete-byte, resource and timing checks pinned before compiler edits. Preserve ordered device effects and current startup/interrupt obligations.                               | ✅ Resolved |
| AR-5 | Technical scope / escalation    | User confirmed the existing proof, lowering, allocation and layout boundaries first. If a measured residual requires crossing that boundary, stop and bring back the exact proposal before planning or implementing it.                                              | ✅ Resolved |
| AR-6 | Verification / permissions      | User confirmed impact-based gates, affected public builds and serial VICE, with one full checkpoint if impact is major or unbounded. This request produces planning and preflight artifacts only.                                                                    | ✅ Resolved |
| AR-7 | Acceptance / platform (runtime) | Adopt the recommended narrow cadence gate: four actual line-251 waits, allowing a missed physical frame only when the calibrated trace proves the active wait was blocked by stock KERNAL IRQ for the entire observation window. Every unexplained miss still fails. | ✅ Resolved |
| AR-8 | Technical scope (runtime) | Qualify one distinct optimized alternative that preserves the incumbent's executed startup sequence, then rerun the matched retained-NMI probe before comparing size. The incumbent and qualified reference remain fixed. | ✅ Resolved |
| AR-9 | Frozen oracle authority (runtime) | User approved changing only the Phase 2 sprite-placement test title and selected-artifact restore assertion to expect zero restore. Preserve the remaining assertions and verify nonempty restore structurally on the separately feasible earlier-sprite candidate. | ✅ Resolved |
| AR-10 | Standing oracle authority (runtime) | User chose **Standing approval** on 2026-12-09: for each successor in this plan that passes independent ACME assembly, serial VICE and independent review, append one cost-fixture entrant and update only the winner selectors in the cost-reversal, actor-wrap and two frame-evidence tests. All existing entrants and assertions stay; frozen ST-10, `spec/`, source and twin stay untouched; each checkpoint reports the edits. | ✅ Resolved |
| AR-11 | Review permissions (runtime) | User chose **Standing read-only** on 2026-12-09: the four independent reviewers may read the same 15 frozen expert skill paths in every review round of this plan. No write access. | ✅ Resolved |
| AR-12 | Technical scope / escalation (runtime) | User approved taking **sheet body placement** (#247) through independent challenge and preflight and asked the agent to check and choose among the other larger steps (`floorAt` flag return, `finishRoom` fallthrough). Each design returns for approval before code (AR-5). | ✅ Resolved |
| AR-13 | Behavior / observability (runtime) | User chose **Follow Spec 4.0** on 2026-12-09: ordinary RAM that is not MMIO, not reached through `peek`/`poke` and not shared with an interrupt handler follows the as-if rule. Successors may use NMOS `INC`/`DEC`, reorder or skip such reads and hold such state in registers. This narrows AR-P1's source RAM order-and-count rule. Device effects, startup captures, joystick cadence and the independent behavior and VICE oracles stay exact; the matched game-RAM trace becomes a state and value check. Each use keeps its own proof and review. | ✅ Resolved |
| AR-14 | Technical scope (runtime) | User replied "I approve" on 2026-12-09 to the [size-lever design](22-size-levers-design.md): S1 placement by subset sum with local forms, S2 zero page residency in already-borrowed bytes, S3 plain-RAM forms under AR-13, S4 private call contracts re-measured after S3. S5 needs its own design. Independent challenge or preflight findings that materially change a shape return to the user. | ✅ Resolved |
| AR-15 | Frozen oracle authority (runtime) | User chose **Approve exact edit** on 2026-12-09. `test/rd08/unconditional-raw-read-output.spec.test.ts` had failed since `a64185fc` because its two selected-ID checks required the exact suffix `:closed:original:full`, while the proved `:dead-restore` successor wins (399 B; the full construction stays feasible at 681 B). Only those two checks now accept `/:closed:original:full(?::dead-restore)?$/`; the 683 B bound, row-leaf shape, main-loop walk, rejected-candidate lookup and negative case are unchanged. | ✅ Resolved |
| AR-16 | Test budget authority (runtime) | User chose **Raise to 120 s** on 2026-12-09 for the three Ledge Room build cases in `packages/compiler/src/services/compact-sprite-layout.impl.test.ts` whose 30 s budgets timed out at 32–48 s under the parallel workspace run. Their assertions and the fourth case's 30 s budget are unchanged. | ✅ Resolved |
| AR-17 | Technical scope (runtime) | User chose **Fix #249, then promote** on 2026-12-10 for S3. First make a source `zeropage` global work in the `size` pipeline: startup authentication accepts certified zero page initializer stores, and one shared plain-byte predicate lets the INC/DEC folding, call-first comparisons, actor publication and the saved-input observer use zero page operands. Then place the hottest eligible ordinary globals permanently in proved-dead borrowed bytes, with the borrowed set and capture sequence unchanged and released homes keeping `notMaterialized` debug symbols. Each relaxation keeps its own proof, controls and review. | ✅ Resolved |
| AR-18 | Frozen oracle authority (runtime) | User chose **Approve exact edits** on 2026-12-10 for `test/rd06/actor-publication-wrap-vice.impl.test.ts`: only the publication body length (90→78 B) and pointer-tail bytes (lines 60–84), the read order with `enemyColumn` read after the first VIC store (127–128), and the modeled `animationFrame` writer between the pointer stores (132–139), replaced by a check that both pointers equal `block + frame` and `block + 2 + frame` because no program writer exists (AR-13). Device order and count and the wrap control stay. | ✅ Resolved |
| AR-19 | Technical scope (runtime) | User chose **Approve, after S3** on 2026-12-10 for MC-003: a guarded private specialization of `floorAt` that reads the plain globals every caller passes, only when the callee is private (no address taken, no interrupt entry) and its effects are proved; priced after the zero page operands, with refusal controls and review. | ✅ Resolved |
| AR-20 | Frozen oracle authority (runtime) | User chose **Approve exact edit** on 2026-12-10 for PA-004: only the `supported` assertion in `test/rd06/frame-register-evidence.impl.test.ts` (lines 46–57) changes, so `supported` may be reported unavailable (`notMaterialized`) everywhere, like the other removed homes. The rest of the file and its selector policy stay. | ✅ Resolved |
| AR-21 | Frozen oracle authority (runtime) | User chose **Approve feet-first** on 2026-12-10, extending AR-18: the read-order assertion in `test/rd06/actor-publication-wrap-vice.impl.test.ts` (lines 127–129) may expect `feet`, `playerColumn`, the first VIC store, `enemyColumn`, `animationFrame`. The 78 B body reads `feet` first so no register holds `playerColumn` while the height is computed (−1 B; measured 1,280 B with both held-value forms kept). No writer intervenes between the plain reads (AR-13); device order and count are unchanged. | ✅ Resolved |
| AR-22 | Frozen oracle authority (runtime) | User chose **Let the length follow** on 2026-12-10: the publication body-length assertion (`expect(finish - publish).toBe(…)`, line 60 of the actor-wrap test) may be updated to the verified length whenever a later approved lever shortens the body (S3: about 75 B). The pointer-tail bytes and every other assertion stay pinned; a change to the tail encoding goes back to the user. | ✅ Resolved |
| AR-23 | S3 order and selection policy (runtime) | User chose **Bank seams, go to S3b** on 2026-12-10, revising the AR-17 order. S3a commits the startup authentication and the shared plain-byte predicate with its four consumers. #249 stays open: four `zeropage` hot globals cost 1,537 B against the plain Room's 1,280 B. Closing it needs a held-rows/saved-guard fallback to the ordinary winner when no sprite suffix fits (an AR-14 selection-policy change, not approved) and zero-page acceptance in about 30 absolute-only frame/observer matchers. That work saves the Room 0 B. The witness is parked byte-identically in the plan directory (SHA `5492bb3b…`). S3b, automatic promotion into the proved-dead borrowed bytes, goes next. | ✅ Resolved |
| AR-24 | Technical scope (runtime) | User chose **Approve early store** on 2026-12-10: [guarded support](35-guarded-support-spike.md) may move the `jumpSteps = 4` write before the possible horizontal column write only with a proof that no crossed read, alias, raw access, ordered effect or interrupt can observe the order. The 1,219 B probe beats the 1,225 B store-order-preserving form. All existing observability and exact oracle limits remain. | ✅ Resolved |
| AR-25 | Technical scope (runtime) | User chose **Approve narrowing** on 2026-12-10: [initializer width](35-guarded-support-spike.md#separate-initializer-width-probe-251) may substitute the four post-capture `STA abs` stores with `STA zp` in one additional `size` recipe. Keep capture PCs, clocks, addresses, order and values; same initializer writes in order; existing authenticated private-data relocation only; stock and retained-NMI replay through handoff and a separately feasible 1,219 B incumbent. The zero-fill probe is 1,215 B. | ✅ Resolved |

## Coverage Map

> **Coverage**: 4/4 clusters · 12/12 categories examined · 6 consolidated material candidates · 2 inline-fallback limits · Effort: high/xhigh → inherited, applied level unverified · Independence: uniform-effort fallback (no verified model or effort separation)
> **Freshness**: 2026-12-07; branch baseline `05d871f1`, room/twin/replay, frozen startup and volatility contracts, RD-08, optimizer and SFA producers/consumers.

| Cluster | Area           | Examined                                                   | Not examined / limit                                                                                                        | Candidates    | Notes / limit                                                                                                     | Confidence |
| ------- | -------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------- | ---------- |
| C1      | Product/scope  | Feature gaps, scope, non-functional, stakeholder conflicts | Independent role required an authored artifact; lead checked RD-08 and the two fixtures inline.                             | CV-001        | Keep a new equal-work reference separate; `size` closure and wider RD-08 claim are distinct. AR-1–4.              | High       |
| C2      | Behavior/edges | Behavior, edges, UX                                        | Independent platform role held authority access; lead checked designated startup/IRQ, raw effects and room sections inline. | CV-002        | Unwrapped clocks and independent ordered effects are prerequisites, and inherited ABI timing is not waived. AR-4. | High       |
| C3      | Technical/data | Technical unknowns, integration, data/state                | Analysis only; selected future artifacts and timings unmeasured.                                                            | CV-003–CV-005 | Pure selector rejection, demand before word lowering, exact loop page/tail and bus effects. AR-4–5.               | High       |
| C4      | Risk           | Security/compliance, naming                                | Analysis only; no new authority paths.                                                                                      | CV-006        | Restore graph and snapshot hazards; price carry and concurrent pointer pairs in the final certificate. AR-4–6.    | High       |

**Source note:** CV-001 → AR-1–4; CV-002 → AR-4; CV-003–005 → AR-4–5; CV-006 → AR-4–6.

## Resolution Notes

- **AR-1 and AR-3:** The numerical matched ceiling is an execution-phase measurement output, with
  an acceptance method fixed here. An unestablished ceiling blocks compiler changes; it is not a
  later scope decision or permission to substitute the illustrative comparison.
- **AR-4:** Behavior oracle authors work from Specification 4.0, platform authority and the room
  contract. The assembly reference is independently reviewed for both equivalence and realistic
  expert cost. Compiler output can supply a counterexample, never a new expected behavior.
- **AR-5:** No deferred architecture is in the executable packet. A fundamental proposal requires
  fresh evidence, an independent challenge, explicit user approval, and a new preflight.
- **AR-7:** [Measured counterexample](08-phase-1-measurements.md#physical-pal-cadence-fails-in-both-artifacts).
  On 2026-12-07 the user said “make the best of it” directly after the recommended narrow exception
  was presented for approval. Applied that exception only; preserve the real four waits, reject all
  unexplained gaps and keep the stock IRQ/NMI, exact startup captures and ordered effects. The
  decision does not authorize firmware changes, a new timing mechanism, or relaxing parity.
- **AR-8:** The user replied “i approve” to the [entry-preserving continuation](09-phase-2-admission.md#stop-boundary).
  Attempt one bounded placement alternative reusing closed layout and cost selection. Preserve the
  original recipe as a selectable incumbent and reject the shortened startup from the new observer
  domain. Preserve capture addresses, values, order, and timing. Apply the existing final-layout
  proof to moved private snapshot slots and initializer destinations. This approval does not
  change the startup constructor, the frozen tests or
  specification, firmware ownership, any later lowering phase, or the ceiling.
- **AR-9:** The Phase 3 checkpoint omitted the
  [Phase 2 placement oracle](../../../../../test/rd05/vic-sprite-prefix-placement.spec.test.ts).
  It passes 1/1 against the isolated baseline `cc222603`; its direct rerun on
  `a64185fc` fails at the unconditional `code.startup.restore` interval
  lookup. The sibling candidate-closure file passes 30/30. The 1,857 B selected
  artifact is independently qualified for the dead-restore behavior and
  retains the exact executed startup. The 2,183 B full-restore optimized
  incumbent remains feasible under a distinct ID. An independent challenge
  confirmed there is no existing invocation that selects both artifacts for
  the same source and mode. It recommends changing only the test title and
  its two selected-restore lines to require zero restore, while preserving all
  other assertions and checking nonempty restore in the actual retained
  candidate through the existing closure. A candidate ID or cost alone is not
  that check. The alternative retains the 2,183 B selection and blocks this
  dead-restore change for Ledge Room. No existing test or additional compiler
  path was changed while this decision was open. The user replied “approve,
  make it shine” to that exact recommendation. This grants no authority to
  revise other assertions or add compiler options.
