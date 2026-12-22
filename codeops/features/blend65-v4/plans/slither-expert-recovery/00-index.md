# Slither expert-cost recovery (DEF-7) Implementation Plan

> **CodeOps Artifact Schema**: 1
> **Feature**: blend65-v4 · **Implements**: developer-validation DEF-7 compiler work, under RD-08
> **Created**: 2026-12-15 01:19 · **Baseline**: `420b220f` plus T-339 (quick-codegen-fixes)

## Overview

The unchanged Slither game exposes general Blend65 code-generation defects: its optimized output
is about three times the frozen expert reference (790 code + 73 table bytes). This plan fixes those
defects by class, in the compiler, until the frozen Slither expert-cost gate passes in optimized
modes, without changing Slither's source.

**Original goal (user, 2026-12-14):** "do a proper fix and don't leave anything behind half done or
deferred to yet another issue or phase"; then "I agree, continue with the plan and fix the compiler".

**Smallest viable design:** work inside the existing passes (lowering, storage projection, cleanup,
optimizer selection, size observers). No new IR, runtime, heap, registry or solver; no game-engine
library. Each defect class gets a non-Slither specification witness first, then the fix, its
reviews and its gate (AR-1, AR-6).

## Minimum-Sufficient Baseline

| Already done (do not redo) | Evidence |
|---|---|
| Fixed element addresses (class 1) | `bd1a6580` |
| Borrowed field offsets with Y (class 2) | `420b220f` |
| Value-scoped temporaries and covered locals in published builds (class 3/4, `none`/`balanced` and the optimized empty-frontier fallback) | T-339 commit in `quick-codegen-fixes` |

## Planning Coverage

Coverage hunt (four clusters, 2026-12-14) and the AR-7 complexity challenger are recorded in
`00-ambiguity-register.md`; the gate passed with all 16 rows user-confirmed.

## Document Index

| Doc | Owns |
|---|---|
| `00-ambiguity-register.md` | AR-1..AR-16 decisions; carried findings |
| `01-requirements.md` | Scope delta and acceptance criteria |
| `02-current-state.md` | Measured baseline, defect evidence, risks |
| `03-01-optimizer-foundation.md` | Choice groups, refusal scope, region cycle costs, known registers, observer time-sharing |
| `03-02-storage-sharing.md` | Optimized-mode lifetime narrowing |
| `03-03-values-and-layout.md` | Allocation-aware copy removal, store/reload, loop layout |
| `03-04-structs-and-loops.md` | Direct construction, pointer induction, borrowed fill |
| `03-05-arithmetic.md` | General constant multiply, bounded shifts, boolean bytes, INC/DEC |
| `03-06-size-transforms-and-requalification.md` | Remaining whole-program size work; frozen Slither gate amendment |
| `07-testing-strategy.md` | ST-cases and verification |
| `99-execution-plan.md` | Phases, tasks, progress |

## Quick Reference

### Key Decisions

AR-2 phase order, amended by AR-29 (byte-heavy work first) · AR-3/AR-5 expert cost gates apply to optimized modes only · AR-4/AR-14 routine
charging in the amended Slither test · AR-7 dependency-closed choice groups · AR-8 refusal versus
terminal failure · AR-9 region cycle costs · AR-16 verification.

## Specialist Agents

| Agent | Required for |
|---|---|
| `machine-code-auditor` | Every phase (emitted code against expert assembly) |
| `sfa-abi-auditor` | Phases 1–4 (storage, calls, lifetimes, observers) |
| `target-platform-auditor` | Phase 1 IRQ/NMI regions; Phase 7 requalification |

Routing and models: `codeops/agent-routing.md`, `codeops/codeops.json`.

## Related Files

- Frozen gate: `../v4-feature-blend65-developer-validation/test/slither/rules-output.spec.test.ts`
- Prior unit: `../quick-codegen-fixes/99-execution-plan.md`
- Requirement owner: `../../requirements/RD-08-optimization-and-expert-output.md`
