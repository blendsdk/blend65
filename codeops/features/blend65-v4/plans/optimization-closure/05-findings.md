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
| T-152 independent design challenge | Scope gate | The existing scheduler cannot meet both arm costs on the proved 27-byte diamond. [AR-P6](00-ambiguity-register.md#ar-p6-runtime--t-152-placed-join-order) reserves a narrow existing placement change. |
