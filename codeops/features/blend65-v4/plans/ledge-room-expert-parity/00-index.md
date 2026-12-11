# Ledge Room expert parity

> **Feature**: Blend65 v4
> **Status**: 36/37; verified public 1,196 B versus qualified 1,106 B
> **Created**: 2026-12-07
> **Implements**: blend65-v4/T-304
> **CodeOps Artifact Schema**: 1

## Overview

The 2,375-byte optimized Ledge Room PRG demonstrates remaining costs in startup, value delivery,
memory loops and candidate selection. T-304 is a new bounded workload task under
[RD-08](../../requirements/RD-08-optimization-and-expert-output.md). T-303, [Boing Ball's startup
work](../boing-ball-dead-teardown/99-execution-plan.md), and the [existing optimizer
qualification](../rd-08-optimizer/99-execution-plan.md) are context, not reopened work.

## Minimum-Sufficient Baseline

- **Original goal:** Meet or beat independently checked, equal-work expert assembly in complete
  `size` PRG bytes with ordinary, unchanged Ledge Room source (AR-1–3).
- **Smallest viable design:** Qualify the reference first. Repair the largest demonstrated
  compiler costs in the existing startup, optimization, SFA and layout boundaries and reconcile
  the final artifact after each change (AR-4–5).
- **Excluded machinery:** New compiler IR or allocation model, generic candidate engine, benchmark
  harness, permanent specialist role, game feature or runtime (AR-2, AR-5).
- **Approved complexity:** None. A demonstrated blocker may trigger a separately approved
  proposal; it never lowers the parity gate (AR-5).

## Planning Coverage

> **Coverage**: 4/4 clusters · 12/12 categories examined · 6 consolidated material candidates · 2 inline-fallback limits · Effort: high/xhigh → inherited, applied level unverified · Independence: uniform-effort fallback (no verified model or effort separation)
> **Freshness**: 2026-12-07; branch baseline `05d871f1`, room/twin/replay, frozen startup and volatility contracts, RD-08, optimizer and SFA producers/consumers.

| Cluster | Area           | Examined                                                   | Not examined / limit                                                                                                        | Candidates    | Notes / limit                                                                                                     | Confidence |
| ------- | -------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------- | ---------- |
| C1      | Product/scope  | Feature gaps, scope, non-functional, stakeholder conflicts | Independent role required an authored artifact; lead checked RD-08 and the two fixtures inline.                             | CV-001        | Keep a new equal-work reference separate; `size` closure and wider RD-08 claim are distinct. AR-1–4.              | High       |
| C2      | Behavior/edges | Behavior, edges, UX                                        | Independent platform role held authority access; lead checked designated startup/IRQ, raw effects and room sections inline. | CV-002        | Unwrapped clocks and independent ordered effects are prerequisites, and inherited ABI timing is not waived. AR-4. | High       |
| C3      | Technical/data | Technical unknowns, integration, data/state                | Analysis only; selected future artifacts and timings unmeasured.                                                            | CV-003–CV-005 | Pure selector rejection, demand before word lowering, exact loop page/tail and bus effects. AR-4–5.               | High       |
| C4      | Risk           | Security/compliance, naming                                | Analysis only; no new authority paths.                                                                                      | CV-006        | Restore graph and snapshot hazards; price carry and concurrent pointer pairs in the final certificate. AR-4–6.    | High       |

**Source note:** CV-001 → AR-1–4; CV-002 → AR-4; CV-003–005 → AR-4–5; CV-006 → AR-4–6.

## Document Index

| Document                                                        | Owns                                                    |
| --------------------------------------------------------------- | ------------------------------------------------------- |
| [Ambiguity register](00-ambiguity-register.md)                  | Confirmed decisions and coverage                        |
| [Requirements](01-requirements.md)                              | Scope and acceptance for this workload                  |
| [Current state](02-current-state.md)                            | Baseline evidence, pipeline and technique review        |
| [Reference and measurement](03-01-reference-and-measurement.md) | Independent equal-work reference, timing and accounting |
| [Compiler repair design](03-02-compiler-repairs.md)             | Producer/consumer boundaries, fallback and sequencing   |
| [Testing strategy](07-testing-strategy.md)                      | Behavior cases, byte/cost oracles, and commands         |
| [Phase 1 measurements](08-phase-1-measurements.md)              | Baseline, candidate, monitor calibration and blocker    |
| [Phase 6 composition](13-phase-6-composition.md)                 | Closed PRG comparisons and exact public artifact proof   |
| [Phase 7 parity boundary](14-phase-7-parity-boundary.md)          | Frozen gate result, measured residuals and next packet   |
| [Control-flow design](47-frame-win-control-design.md)           | Hand prices and the approved `size` trial                |
| [Private frame result](48-private-frame-win-result.md)         | Linked cost, VICE replay and the remaining parity gap   |
| [Execution plan](99-execution-plan.md)                          | Tasks and gates                                         |
| [Preflight report](00-preflight-report.md)                      | Independent findings, dispositions and evidence limits  |

## Specialist Agents

**New role: None.** The gaps found during coverage split along existing contracts. The
[routing matrix](../../../../agent-routing.md#select-by-affected-contract-not-filename-alone)
already covers each. Send one bounded evidence packet per applicable role; do not copy this
knowledge into new permanent charters.

| Existing role                              | Use                                                                                                                    |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `machine-code-auditor`                     | Independent expert reference cost, 6510 instruction choices, branch placement and complete artifact review             |
| `target-platform-auditor`                  | VIC fetch, NMOS bus accesses, startup/caller state, stock IRQ/NMI, PAL timing                                          |
| `sfa-abi-auditor`                          | Proof through binding and final closure, call continuations, flag/register lifetimes, scratch and zero-page contention |
| `semantics-reviewer`                       | Source acceptance and interpretation, effects and evaluation order                                                     |
| `correctness-reviewer`, `spec-test-author` | Independent phase review and implementation-blind specification cases; distinct from the oracle author                 |
| `performance-auditor`, `security-auditor`  | Host scaling when selection changes; host input/tool boundary if it changes                                            |

Domain lenses: compiler and language; serialized artifact/evidence compatibility (no schema
migration); asynchronous IRQ/NMI interference on a single CPU. There is no distributed system.
