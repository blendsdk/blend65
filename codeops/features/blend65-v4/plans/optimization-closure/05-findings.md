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
