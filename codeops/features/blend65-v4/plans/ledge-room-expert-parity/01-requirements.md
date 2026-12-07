# Requirements: Ledge Room expert parity

> **Parent**: [Index](00-index.md)
> **Authority**: [RD-08](../../requirements/RD-08-optimization-and-expert-output.md), R8.2, R8.5–12, R8.43–54; Specification 4.0

## Acceptance for T-304

| ID   | Requirement                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Authority                    |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| LR-1 | The unchanged `c64-pal-prg-kernal-6581` Ledge Room project must emit a complete `size` PRG no larger than the independently reviewed and pinned equal-work expert PRG. Pursue a strict win; a verified tie follows the existing tracked-debt rule. Compare the same 256 sprite bytes, behavior and platform obligations. A partial byte reduction cannot close T-304.                                                                                       | AR-1–4, R8.46–48             |
| LR-2 | Before production edits, prove the expert reference's behavior and scope independently and pin its bytes, configuration, resource costs and measurable timing paths. The old twin and 28-update replay remain separate evidence. Missing equivalence, timing, or custody evidence blocks the comparison.                                                                                                                                                    | AR-4, R8.43–46               |
| LR-3 | Preserve source acceptance, exact required machine effects and all hard resource/timing limits. Keep ordinary acceptance when a preferred candidate is unproved; do not turn an optional admission failure into a source refusal or suppress a real certificate/compiler failure. Measure candidate and control in all four modes. The whole-program parity gate in this task is for `size`; do not adopt its objective for `speed` or redefine `balanced`. | AR-2–5, R8.2, R8.7–12, R8.52 |
| LR-4 | A repair earns credit only when the intended path reaches the public artifact, passes independent behavior and machine/cost checks, and beats its relevant prior cost without a hidden resource transfer. Local equal-work expert output is the floor for each implemented operation; isolate and keep the task open on a shortfall.                                                                                                                        | AR-1, AR-4–6, R8.44–47       |
| LR-5 | If the remaining bytes cannot be removed within the approved seams, bring back the reconciled residual, concrete counterexamples, alternatives and risks for a new decision. Leave this task open.                                                                                                                                                                                                                                                          | AR-5                         |

## Scope and compatibility

No product changes, prototype, release, feature-specific rewrite, new source or public compiler
API, packaging schema change, or resources moved out of the measured PRG to win the comparison.
Keep Specification 4.0, Ledge Room source, the historical twin and existing specification tests and
cost pins unchanged. New qualification fixtures are additive. Preserve compatible `.build.json`,
`.costs.json`, `.debug.json`, `.memory.json`, diagnostics and output publication semantics; rerun
their existing validators where touched. No persistent data migration or rollback tooling is needed:
candidate refusal retains the approved reference construction and local checkpoint history remains
available. Use [the scoped checks](07-testing-strategy.md#verification) under AR-6.
