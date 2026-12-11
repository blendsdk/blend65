# Ledge Room parity batch

> **Feature**: Blend65 v4
> **Status**: Measurement first; production subject to the measured approval gate
> **Created**: 2026-12-11
> **Implements**: blend65-v4/T-304
> **CodeOps Artifact Schema**: 1

This continuation owns the batch work on DEF-21. The current public `size`
build is 1,196 B. The complete-PRG target is the unchanged 1,106 B reference.

## Minimum-Sufficient Baseline

- **Original goal:** Meet or beat the equal-work expert with unchanged
  Room source, using one plan for the outstanding candidates (AR-1/2).
- **Smallest viable design:** Price three batches with disposable assembly
  and existing tools, then run one measured approval gate and implement
  only approved, qualified parts through the existing compiler pipeline
  (AR-3/4).
- **Excluded machinery:** A general optimizer or allocator, new runtime or
  ABI, broader placement search, debugger framework or permanent probe
  harness. A measured dependency on any of these is a decision, not an
  implementation task (AR-3).
- **Approved complexity:** None.

## Planning Coverage

> **Coverage**: 4/4 clusters · 12/12 categories examined · 8 consolidated material candidates · Effort: high/xhigh → runtime unverified · Independence: separate reviewer sessions, model/effort separation unverified
> **Freshness**: 2026-12-11; baseline `d9730df3`, current Room and expert evidence, compiler proof sites and directly affected tests

| Cluster | Area | Examined | Not examined / limit | Candidates | Notes / limit | Confidence |
|---|---|---|---|---|---|---|
| C1 | Product and scope | Candidate inventory, phase boundaries, inspectable state | No new artifact replay | CV-001/002 | Register inventory and AR-4 | High |
| C2 | Behavior and edges | Carry proof interactions, actor mutation controls, poll timing and terminal behavior | Combined image not yet built | CV-002/003/005 | AR-3–6 | High |
| C3 | Technical and data | Token/phase replacement, right/terminal transfers, raster, column lifetimes and startup writer proof | Exact prices and composed proof not yet measured | CV-003–007 | AR-3/5; retain the current proof unless the whole replacement closes | High |
| C4 | Risk and stakeholders | Name exact oracle edits, link approval to independently measured image, tool input and scope boundaries | No runtime claim | CV-002/008 | AR-3/4/6 | High |

**Source note:** [Coverage dispositions](00-ambiguity-register.md#coverage-map).

## Document Index

| Document | Owns |
|---|---|
| [Ambiguity register](00-ambiguity-register.md) | Confirmed decisions and candidate scope |
| [Requirements](01-requirements.md) | Acceptance delta and protected inputs |
| [Current state](02-current-state.md) | Compiler seams, current proof limits and test owners |
| [Measurement design](03-01-measurement.md) | Candidate matrix, compatibility and physical costing |
| [Production admission](03-02-production.md) | Single approval gate, proof and promotion |
| [Testing strategy](07-testing-strategy.md) | Source-derived checks, independent verification and commands |
| [Execution plan](99-execution-plan.md) | Tasks, dependencies and progress |

## Specialist Agents

**New role: None.** The [routing matrix](../../../../agent-routing.md)
already covers distinct functions: machine-code auditor for cost and
branch pages; SFA/ABI auditor for carry, liveness and state; target-platform
auditor for PAL timing, captures and devices; correctness reviewer for
proof changes and exact oracle authority. The independent specification
author owns new public witnesses. Use the semantics reviewer for final
parity and for an approved representation or source-visible contract change. The
[current seams](02-current-state.md#existing-implementation) show no
additional capability gap.

Domain lenses: compiler and language, plus serialized artifact/evidence
compatibility. No migration, mixed-version exception or release change.
