# Execution review findings

## Phase 1 — baseline and proof inventory

| Finding | Severity | Disposition |
|---|---|---|
| RV-001 — The historical T-135 positive already selects direct formal stores | Major | Accepted under auto-design. Keep the reached positive as a behavior and cost control. Block production and guard mutations until a distinct reached failure supplies an independently testable proof unit. T-145 does not depend on it. |
| RV-002 — The original ST-23 reverse-order and later-winner checks are separate | Minor | Added both missing proofs to the original guard map. The original attempt ceiling remains unmet. |
| RV-003 — Exact suite paths and native rerun filter were missing | Minor | Added the two account/identity suite paths, the separate construction-pin boundary and the exact native filter. |

The independent reviewer inspected the first-phase document checkpoint
without changing any oracle. The Phase 1 checkpoint stages only the plan
and roadmap documents. The pinned source, frozen specification and
protected test digests in the evidence record were checked independently
of the subsequent additive tests and candidate code.

The fix-only review cleared RV-002/003 and found stale RED wording in
task 2.1.3 and ST-03. Both now describe the passing named witness and
require a distinct reached failure before another RED is admissible.

## Phase 2 — Bounded proof reviews

| Finding | Severity | Disposition |
|---|---|---|
| MC-001 — The single-trip store discarded a proved zero-page placement | Major | Corrected the producer and checked the final effective address independently. The fix-only review cleared the placed-machine boundary. Strict ACME and serial VICE confirmed the public zero-page body in the isolated checkout. |
| MC-002 — The first carry mutation also depended on A | Minor | Inserted `LDA #0` before the reached `ADC #0`. The test passes and flips to RED when only the C exit mask is removed. |
| T-119 RV-001 — Completed loop still enters counted-path cycle accounting | Major | Both counted-loop indexes now exclude a completed trip. The approved AR-P10 sequential sum corrects the lower bound. The independent fix-only review cleared both changes and the unresolved-successor fallback; both linked controls report the corrected ranges. |
| T-119 RV-002 — Debug evidence still labels the removed X counter as retained | Minor | The approved sidecar correction passes the additive public assertion for `fixed-counter:single-trip-completed`, the exact comparison span and its linked output range. The independent fix-only review cleared the change. |
| T-119 protected `speed` outputs | Blocking | Strict PAL/6581 links reproduce both conflicts: saved 701 → 809 and acquisition 935 → 1,060 loaded bytes. Masked replays show a speed trade, but a returning retained NMI changes the saved caller's restored DDRA from `$A7` to `$87`. The new startup is refused. Keep both pins and the shared compiler intact. See AR-P11. |
| Entry-path conditional cost | Major | A same-page conditional probe reports 2–8 clocks for linked 9/10-clock paths. Conditional accounting is outside AR-P10. A conservative read-only sum changes the ranges without reversing either input's new `speed` selection. |
| T-119 oracle integrity | Cleared | The reviewer confirmed that the six implementation cases are additive and that both frozen specs are independently authored. The only approved runtime change matched the AR-P4 digest and passed 5/5 in serial VICE on the isolate before AR-P9. |
| T-133 independent design challenge | Scope cleared | User approved [AR-P3](00-ambiguity-register.md#ar-p3-runtime--t-133-mode-admission). The late candidate uses the exact placed bridge and checked source predicate; the `closed:original:compact-looped` incumbent is retained as a separate entrant. |
| T-133 RV-001 — Final invariant treated as candidate refusal | Major | A reached injected invariant incorrectly published the incumbent on the first draft. Accepted under auto-design. The fixed service preserves the last good publication under both injected fault classes (`COMPILER_LAYOUT` and `COMPILER_SERIALIZATION`); an ordinary guard refusal still publishes the incumbent. Fix-only review cleared. |
| T-133 RV-002 — Export comments missing in review excerpt | Withdrawn | Both production exports already document the exact-width proof and incumbent fallback. The fix-only review verified the existing comments; no code change. |
| T-133 machine, ABI and platform reviews | Cleared for the linked scope | The separate reviews cleared the three-byte substitution, exact flag producer, equal return/link, storage and placement, and unchanged cooperative platform contract. The external stack and interrupt-completion bounds remain unproved. |
| T-133 oracle integrity | Cleared | ST-02's independently authored host and VICE specs match both frozen digests. The linked shape failed before implementation while both size controls passed. No existing oracle edit or exception. |
| T-152 independent design challenge | Scope cleared | User approved [AR-P6](00-ambiguity-register.md#ar-p6-runtime--t-152-placed-join-order). The bounded scheduler retains the true jump and the declared false-arm fallthrough. The independent machine-code review cleared the linked costs and guard mutations. |
| T-152 SF-001 / TP-001 — Source can observe the former X-save byte | Major | Accepted under auto-design. With the source guard bypassed, a genuine NMI leaves `$81` where the incumbent leaves `$2F`; a resumed `peek($01F0)` sees the difference. Refuse unproved raw accesses, including a write into the resident handler. The SFA fix-only review cleared the bounded stack change; the platform follow-up found the separate typed-place bypass below. |
| T-152 TP-002 — Unchecked typed indexing bypasses raw-address containment | Major | Accepted under auto-design. A typed place can escape its root and alias the stack, live code or saved links even when every raw address is in screen RAM. The existing place-containment query now refuses the reached unchecked array case. The [paired real-NMI replay](09-proof-unit-evidence.md#reached-observer-refusal-and-proof-mutations) reads `$2F` with the guard versus `$81` without it. Platform fix-only review cleared this boundary. |
| T-152 RV-001 — Bind final qualification to the typed-place guard | Major | Fix-only review cleared the substantive evidence. The final production diff digest, exact host and serial VICE commands, unchanged strict PRG identities, and paired typed-index replay are recorded. After exact AR-P12 approval, all 77 protected-file cases passed. |
| T-152 oracle integrity | Exact diff cleared | User approved [AR-P12](00-ambiguity-register.md#ar-p12-runtime--t-152-protected-balanced-pins). The reviewer checked the actual two `balanced` replacements. Both independent additive specs retain their frozen digests, including the existing line wrap in the serial test. |

## Phase 3 — Bounded workload reviews

| Review | Disposition |
|---|---|
| T-168 machine and platform | No findings in the authorized source excerpts. The placed dispatch and palette window is 45 → 27 bytes at 29/33 nominal clocks, with the same poll and resource envelope. The approved timing boundary allows the three-clock shift of the swapped-arm writes. No universal retained-writer or hardware timing claim. |
| T-168 correctness and provenance | No findings in the authorized source excerpts. Reviewed distinct incumbent, both arm exits, exact paired ranges, final guard refusal and terminal failures. Both semantic arm-jump mutations refused without changing the machine premise. Execution and digest receipts are from the execution owner; native permissions prevented direct access to the isolated diff. |
| T-168 oracle integrity | Additive ST-08 matches the frozen digest. The user approved the exact [AR-P13 exception](00-ambiguity-register.md#ar-p13-runtime--t-168-protected-boing-ball-pins), and the independent reviewer confirmed that the isolate's one-hunk diff changes only the authorized executable count and PRG digest. The affected checkpoint passed before promotion. |
| T-145 TP-001 — shifted interrupt boundaries | Closed for the exact strict pair after the fix-only platform review. Twelve matched CIA2 cases and four paired IRQ executions pass. Both changed quality cases match the reached stock/scoped owner, and the final post-removal pair reaches stock with the same ten raw bytes and quality 0. No video cadence, external stack or physical timing claim. |
| T-145 design challenge — independent fallback | The approved three owners cannot close both reached blockers. Independent challenge supports one separately accounted trial preserving the accepted 916-byte entrant, with an exact proof for the bounded store and terminal invariant handling, under [AR-P14](00-ambiguity-register.md#ar-p14-runtime--t-145-placed-store-proof-and-incumbent). The diagnostic result is not oracle authority. |
| T-145 SF-002 — malformed startup layout could fall back | Closed after fix-only review. Only this successor is excluded from the inherited `invalid-data` fallback. A reached `platform.startup-state` fault fails with `COMPILER_LAYOUT` and preserves the last-good publication. Ordinary rejection still publishes the exact 916-byte entrant. |
| T-145 SF-001 — physical zero-page alias liveness | Closed for the exact strict pair. The fix-only review accepted the private request identity scan, unchanged pair and alias allocation, and the 221-state read-before-write walk through the actual caller, queries and handback. An unrelated store with the same encoded base still refuses. |
| T-145 MC-001 — residual resource gap | Open against T-145. Independent decoding confirms the 50→17-byte prefix and 94→111 nominal clocks. The reached first slice still costs 4 loaded B, 17 resident B and one generated stack byte over the qualified expert gates. |
| T-145 protected timer-guard locator | Closed under AR-P15. For PAL/6581 only, the locator starts at the status save and finds the conditional availability branch. The assertion still checks effects from routine entry and requires the same two ordered CIA1 control reads. |
| T-145 applied assertions and compiler changes | The correctness reviewer found no issues in the actual shared source and verified the three applied AR-P15 replacements. The execution owner separately compared the changed-path list and seven-file compiler diff against `c5bcb1e1`, and all eleven touched source and test files byte-for-byte against the verified isolate. |
| T-135 nested argument delivery | Open correctness defect. A distinct public call misdelivers the first raw byte in all three optimized modes: the nested call overwrites the first formal's aliased `$02` home. The strict linked trace and separately authored frozen behavior test are recorded in [the proof evidence](09-proof-unit-evidence.md#t-135--nested-argument-overwrites-the-outer-formal). The diagnostic `JSR` refusal is not production or cost-parity evidence. |
| T-135 SF-001 / SF-002 | Independent SFA/ABI review confirmed that retaining late marshalling across intervening `JSR` addresses the reached critical defect. The remaining no-call path lacks a complete placed alias and A/N/Z proof. That finding has no reached public negative yet and is not cleared by the diagnostic call veto. |
| T-135 MC-001 | The exact linked repair clears the bounded correctness audit. It still stages the last result after it returns in A. The machine reviewer priced direct delivery at 7 B / 10 nominal clocks for the final marshal versus 13 B / 18 clocks, with the callee's first `LDA` killing incoming A/N/Z; restoring those exactly still costs only 9 B / 13 clocks. The strict scratch PRGs link at 130 and 132 B versus the verified 136 B; public admission, resident cost and original T-135 acceptance remain open. |
| T-135 applied correction | Independent correctness review cleared the shared guard and new frozen regression. All four mode cases passed with both inputs, 25 compiler tests passed and seven existing serialized VICE cases passed. AR-P17 includes no existing oracle change. |

## Phase 4 — Combined verification

| Finding | Disposition |
|---|---|
| Protected Room startup extent | The first root host tier passed 6,869 tests; its sole failure expected 410 startup bytes at `$080D–$09A7` instead of 406 at `$080D–$09A3`. The unchanged test reproduced the failure on baseline `e0e179a0`. The user approved [AR-P16](00-ambiguity-register.md#ar-p16-runtime--protected-ledge-room-startup-extent), independent correctness review cleared the exact applied assertion, and it passed on retry. |
| Combined retry | Blocked before serial VICE by three host test timeouts and one suite setup timeout. All 17 cases passed on the five-file one-worker replay with the existing deadlines. The directed pass verifies the AR-P16 assertion checkpoint; the complete gate remains open. |
| Protected VICE selector | The one-worker `ba7e823d` host tier passed. Serial VICE passed 2,637 tests with four failures at the same fixed-address-read soft selector, and four skips. All four T-135 tests passed. The user approved the exact [AR-P18](00-ambiguity-register.md#ar-p18-runtime--protected-fixed-address-read-vice-selector) exception, the applied predicate cleared independent review, and all four targeted VICE cases passed. |
