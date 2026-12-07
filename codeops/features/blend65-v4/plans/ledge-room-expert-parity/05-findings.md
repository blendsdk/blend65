# Execution review findings

Phase 2 findings and dispositions are recorded in [the admission evidence](09-phase-2-admission.md).

## Phase 3 — Dead restore

| Finding | Disposition | Recheck |
|---|---|---|
| An instruction-list relative branch could bypass a proved terminal call and reach a restore edge. | Reject reachable relative-mode instructions and the same unsupported transfer in inline initializers. | The `BNE` bypass mutation failed before the guard; directed machine tests pass 26/26 and independent ABI fix review is clear. |
| RV-001: The exported omission comment still described all candidates as call-free. | Describe the singleton source proof and separate multi-helper selected proof. | Independent fix-only correctness review is clear. |

The independent machine-code and platform reviewers closed their bounded scopes
against the selected 1,857 B artifact and its [ACME and serial VICE evidence](10-phase-3-dead-restore.md).
The correctness reviewer independently inspected the source fixes. Diff scope
and frozen oracle hashes were verified by the execution owner.

The omitted Phase 2 test exposed an oracle conflict after the scoped checkpoint.
[AR-9](00-ambiguity-register.md) records the exact user-approved correction.
Independent correctness review cleared the two-site oracle edit and confirmed
that the separate retained-code test inspects the actual feasible candidate.
