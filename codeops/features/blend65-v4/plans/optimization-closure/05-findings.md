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
| T-119 RV-001 — Completed loop still enters counted-path cycle accounting | Major | Independently reviewed from the exact inline diff and reproduced on the 114-byte public witness. `.costs.json` reports 100–101 clocks, short of the independently decoded 153-clock complete path. Accept the finding under auto-design. The exact two-index correction is outside the approved write set; see AR-P9. |
| T-119 RV-002 — Debug evidence still labels the removed X counter as retained | Minor | Independently reviewed and reproduced: `.debug.json` emits `fixed-counter:x` for the direct store. Record a distinct completion rule using the existing source and range mapping, subject to AR-P9. |
| T-119 oracle integrity | Cleared | The reviewer confirmed that the six implementation cases are additive and that both frozen specs are independently authored. The original VICE result remains 3/5; the separate scratch replay does not grant AR-P4. |
| T-133 independent design challenge | Scope gate | Layout identifies a real bridge but cannot enforce the `size`-only stable source predicate. [AR-P3](00-ambiguity-register.md#ar-p3-runtime--t-133-mode-admission) reserves one late-admission connection; retain the incumbent. The positive uses the `closed:original:compact-looped` recipe. |
| T-152 independent design challenge | Scope gate | The existing scheduler cannot meet both arm costs on the proved 27-byte diamond. [AR-P6](00-ambiguity-register.md#ar-p6-runtime--t-152-placed-join-order) reserves a narrow existing placement change. |
