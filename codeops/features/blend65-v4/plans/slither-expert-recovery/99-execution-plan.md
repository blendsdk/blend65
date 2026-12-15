# Execution Plan: Slither expert-cost recovery (DEF-7)

> **CodeOps Artifact Schema**: 1
> **Feature**: blend65-v4 · **Created**: 2026-12-15 01:19
> **Progress**: 0/31 tasks (0%)
> **Reasoning**: high — selection, storage and proof changes touch every optimized program.

## Overview

Seven phases in the AR-2 order. Each task cites its design (`03-xx`) and its ST-cases
(`07-testing-strategy.md`); spec tasks precede implementation tasks.

## Implementation Phases

| Phase | Owns | Exit |
|---|---|---|
| 1 Optimizer foundation | 03-01 | ST-1..ST-6; full gate |
| 2 Storage sharing | 03-02 | ST-7, ST-8; full gate |
| 3 Values and layout | 03-03 | ST-9..ST-12 |
| 4 Structs and loops | 03-04 | ST-13..ST-16 |
| 5 Arithmetic | 03-05 | ST-17..ST-20 |
| 6 Size transforms | 03-06 §1 | measured gap closed or filed |
| 7 Requalification | 03-06 §2–3 | ST-21, ST-22; full gate |

## Phase 1: Optimizer foundation

- [ ] 1.1 Spec author: ST-1..ST-6 witnesses; record RED.
- [ ] 1.2 Burn down whole-program refusals: unknown-address reads with the protected-state proof, constant element addresses of globals, then Slither's next refusals (03-01 §Implementation Details, AR-8, AR-17, AR-18).
- [ ] 1.3 Group search with recorded timings and memory (03-01 §3, AR-7, AR-15), built only if 1.2 ends on a correct refusal that still discards unrelated functions; it then gets its own failing witness. Otherwise close it with that evidence.
- [ ] 1.4 Region cycle cover for non-returning programs (03-01 §4, AR-9).
- [ ] 1.5 Known-register propagation; MC-001 (03-01 §5).
- [ ] 1.6 Time-shared homes in size observers (03-01 §6, AR-10).
- [ ] 1.7 Reviews (correctness, machine-code, SFA, target-platform), full gate, Slither + Boing Ball, commit.

## Phase 2: Storage sharing

- [ ] 2.1 Spec author: ST-7 (extend lifetime oracle to `speed`/`balanced`), ST-8; record RED.
- [ ] 2.2 Narrow the proof reference and candidates (03-02 §1–2).
- [ ] 2.3 Remove the empty-frontier rebuild when redundant (03-02 §3).
- [ ] 2.4 Reviews, full gate, Slither + Ledge Room, commit.

## Phase 3: Values and layout

- [ ] 3.1 Spec author: ST-11, ST-12 (ST-9, ST-10 exist); record RED.
- [ ] 3.2 Direct operands and argument delivery (03-03 §1).
- [ ] 3.3 Allocation-aware cleanup (03-03 §2, AR-11).
- [ ] 3.4 Rotated loop layout (03-03 §3).
- [ ] 3.5 Reviews, affected gate with serial VICE, Slither + Boing Ball, commit (commits the two value oracles).

## Phase 4: Structs and loops

- [ ] 4.1 Spec author: ST-13..ST-16; record RED.
- [ ] 4.2 Direct construction (03-04 §1, AR-12).
- [ ] 4.3 Induction eligibility matrix (03-04 §2, AR-13).
- [ ] 4.4 Per-loop borrowed fill (03-04 §3).
- [ ] 4.5 Reviews, affected gate, Slither + Ledge Room, commit.

## Phase 5: Arithmetic

- [ ] 5.1 Spec author: ST-17..ST-20; record RED.
- [ ] 5.2 General constant multiply; delete special cases (03-05 §1).
- [ ] 5.3 Bounded shift, boolean bytes, INC/DEC (03-05 §2–4).
- [ ] 5.4 Reviews, affected gate, Slither + Boing Ball, commit.

## Phase 6: Size transforms

- [ ] 6.1 Per-routine attribution of the remaining Slither gap (03-06 §1).
- [ ] 6.2 Fix each attributable class spec-first; file any met-not-beaten gap as an issue.

## Phase 7: Requalification

- [ ] 7.1 Draft the frozen Slither test amendment; user approves exact values (03-06 §2).
- [ ] 7.2 Spec author: ST-22 controls.
- [ ] 7.3 Run the amended gate in all modes, Slither VICE replay, `yarn test:full` once.
- [ ] 7.4 Hand the final compiler pin and `W10172` sites to the user; update roadmaps; clean scratch.

## Dependencies

Phase 2 needs 1.6; Phase 3 needs Phase 2's homes; Phase 7 needs all phases.

## Success Criteria

`01-requirements.md` §Acceptance Criteria.
