# Blend65 v4 optimization closure

> **Feature**: Blend65 v4 generated-code optimization
> **Status**: Done — 33/33 tasks; three original objectives verified, seven remain open
> **Created**: 2026-12-11 10:24
> **Implements**: blend65-v4/T-119, blend65-v4/T-133, blend65-v4/T-135, blend65-v4/T-145, blend65-v4/T-152, blend65-v4/T-155, blend65-v4/T-168, blend65-v4/T-304
> **Deferral owners**: DEF-16 and DEF-21 (mapped in the requirements; the progress parser recognizes `T-*` but not `DEF-*`)
> **CodeOps Artifact Schema**: 1

## Overview

One plan owns the open generated-code work across the ten agreed rows. It
starts from the current public compiler, takes each proof through its existing
owner, and reconciles the combined workload costs before closure. A blocked
unit leaves its incumbent feasible and does not stop independent work.

## Minimum-Sufficient Baseline

**Original goal:** finish the agreed optimization rows through one preflighted
plan with local green checkpoints and no routine approval pauses.

**Smallest viable design:** use the existing machine, storage, layout,
artifact and test owners. Reuse qualified predecessors and measure the
smallest distinguishing probe before selecting a production change.

**Excluded machinery:** a generalized optimizer, register allocator,
placement search, inliner, evidence schema, runtime or test harness.
**Approved complexity:** none added by this plan (AR-04/05/12).

## Planning Coverage

> **Coverage**: 4/4 clusters · 12/12 categories examined · 11 merged material candidates · 3 evidence limits · Effort: high/xhigh → effective provider effort unverified · Independence: separate read-only sessions; uniform model routing
> **Freshness**: 2026-12-11; active roadmap, prior closeouts, current compiler and test seams at `e122b78e`

| Cluster | Area | Examined | Not examined / limit | Candidates | Notes / limit | Confidence |
|---|---|---|---|---|---|---|
| C1 | Feature gaps, scope, presentation | Ten row owners, alias inventory, truthful initializer attribution | No fresh artifact measurements | CV-001/004/005/009/010 | AR-08–10 | High |
| C2 | Behavior, edges, integration | Per-edge consume, early delivery, terminal and loop edges, workload contracts | No runtime probe replay | CV-001–009 | Preconditions and negative controls become unit specifications | High |
| C3 | Technical unknowns, data/state, terminology | Live producers/consumers, placement, evidence and recipe identities | No final representation authorized | CV-001–010 | Reproduce the actual refusal before committing a remedy | High on seams; provisional on probe feasibility |
| C4 | Security, non-functional, stakeholder risk | Frozen pins, same-hash qualification, limits and stop rules | Uses the same three evidence limits listed above | CV-003/006/008–011 | Approval is bound to an exact diff | High |

**Source note:** candidate keys and their dispositions are in the
[ambiguity register](00-ambiguity-register.md#coverage-map).

## Document Index

| Document | Owns |
|---|---|
| [Ambiguity register](00-ambiguity-register.md) | Confirmed scope, inherited authority, and execution gates |
| [Requirements](01-requirements.md) | Ten-row closure map |
| [Current state](02-current-state.md) | Historical measurements and live seams |
| [Compiler proof units](03-01-proof-units.md) | Five prerequisite transformations and refusal contracts |
| [Workload closure](03-02-workload-closure.md) | Public candidate, authority and combined admission |
| [Testing strategy](07-testing-strategy.md) | Independent specification cases and commands |
| [Execution plan](99-execution-plan.md) | Dependencies, checkpoints and sole task-progress checklist |
| [Preflight report](00-preflight-report.md) | Findings, corrections, independent rescan and the audited revision |
| [Phase 1 evidence](08-phase-1-evidence.md) | Pinned public baselines, original guard map and proof-unit admission inputs |
| [Execution review](05-findings.md) | Independent execution findings and dispositions |
| [Final reconciliation](05-findings.md#final-owner-reconciliation) | Combined gate, original acceptance decisions and remaining work |
| [Proof-unit evidence](09-proof-unit-evidence.md) | Frozen specification and verification receipts |
| [Workload candidate evidence](10-workload-candidate-evidence.md) | Strict linked contrasts and separate behavior gates |

## Specialist Agents

| Role | Use | Authority |
|---|---|---|
| `spec-test-author` | Independent, implementation-blind specification cases | AR-07 |
| `correctness-reviewer` | Scope, evidence and exact oracle authority at each changed checkpoint | AR-05/07 |
| `machine-code-auditor` | Equivalent assembly, complete cost and linked admission | AR-07/12 |
| `sfa-abi-auditor` | Storage, calls, per-edge stack and final closure | AR-02/07 |
| `target-platform-auditor` | MMIO, startup, NMI, PAL cadence and artifact layout | AR-02/07 |
| `semantics-reviewer` | Source equivalence, diagnostics, mode behavior and final parent review where required | AR-02/07 |

**Specialist gap check:** no new role. The existing [routing matrix](../../../../agent-routing.md#select-by-affected-contract-not-filename-alone)
also supplies conditional host-performance and tool-input security review.
Use bounded packets and keep coupled implementation with one owner.

Authority: frozen Specification 4.0; domain expert `2.0.4` at
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, *Transformation Proof* and
*Equivalent-Work Accounting* (`BLEND65-SPEC-4-038b70e9`, `MOS-PGM-1976`,
`ACME-097-R266`, `VICE-310-MANUAL`). Each receipt names its actual CPU,
profile, safety and optimization mode. PAL/6581 evidence never stands in
for the four cooperative profiles or physical hardware.
