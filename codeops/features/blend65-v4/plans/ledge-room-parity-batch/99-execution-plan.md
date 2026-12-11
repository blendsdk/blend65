# Execution plan: Ledge Room parity batch

> **Parent**: [Index](00-index.md)
> **Last Updated**: 2026-12-11 10:06
> **Progress**: 14/14 tasks (100%)
> **CodeOps Artifact Schema**: 1

## Implementation Phases

| Phase | Deliverable | Prerequisite | Tasks |
|---|---|---|---:|
| 1 | Three-batch measured frontier and one decision packet or a proved stop | Independent plan preflight | 8 |
| 2 | Qualified approved compiler batches | Explicit decision at 1.3.2 and review of its bound implementation packet | 4 |
| 3 | Exact combined parity verdict and checkpoint | Approved batches verified | 2 |

> The phase checkboxes are the sole progress authority. Use the
> CodeOps `codeops_plan.py mark` operation for each `[~]`, `[x]` or
> `[!]` transition, with the verification outcome or concrete blocker.
> Resume the first in-progress task, otherwise the first eligible pending
> task in order. A blocked approval prevents downstream implementation.
> A path outside the agreed approval is explicitly declined, not counted
> as an implemented reduction.
>
> When awaiting approval or when no candidate qualifies, record the
> measured result, mark 1.3.2 blocked with the specific reason, and keep
> phases 2–3 pending. A verified partial promotion runs phase 3 and
> records the size-only RED as residual evidence; it does not close
> T-304 or DEF-21.

## Phase 1: Common measurement pass

> **Phase baseline tree**: `b4260d9c8f989a3fce8c28081d0829adb6eadc73` (`52d2236a`, documentation-only since compiler baseline `d9730df3`)
> **Reasoning**: xhigh — linked placement, private state and physical timing

### Session 1.1 — Independent controls

- [x] 1.1.1 Rebuild public and expert controls; verify the exact baseline hashes, existing entrant costs and 32-output inventory — [controls](03-01-measurement.md#controls-and-accounting), ST-1/7, `08-batch-measurement.md`. ✅ (completed: 2026-12-11 08:41; Public 1196 and expert 1106 match their pins; strict ACME equality, three feasible entrants and fresh 32-output inventory.)

### Session 1.2 — Disposable measurements

- [x] 1.2.1 Price player input, guarded transfers and private frame forms — A1/A2, temporary ACME copies and `08-batch-measurement.md`. ✅ (completed: 2026-12-11 09:06; Strict ACME isolated and combined A1/A2 prices; direction masking already present, and no movement/carry alternative meets all guards.)
- [x] 1.2.2 Price terminal adjacency, held sprite enable and raster contrasts — A3/A4, temporary ACME copies and `08-batch-measurement.md`. ✅ (completed: 2026-12-11 09:06; Strict ACME terminal/held-enable/raster prices and exact adjacency/observer refusals recorded.)
- [x] 1.2.3 Price initializer, drawing and actor publication forms — B1–B3, temporary ACME copies and `08-batch-measurement.md`. ✅ (completed: 2026-12-11 09:06; Strict ACME initializer/draw/actor prices; exact address and carry counterexamples, and B2 combined draw candidate.)
- [x] 1.2.4 Price private state and column retention or isolate each exact blocking proof or oracle — C1–C3, temporary ACME copies and `08-batch-measurement.md`. ✅ (completed: 2026-12-11 09:06; Strict ACME private-state, table, mirror and column-retention prices; existing debug and mutation obligations constrain promotion.)
- [x] 1.2.5 Price compatible bundles and the best cross-batch combination on actual linked placements — [candidate matrix](03-01-measurement.md#candidate-matrix), `08-batch-measurement.md`. ✅ (completed: 2026-12-11 09:06; All linked prices and prefix/page receipts recorded; 1166 B is a nonqualifying lower bound, 1189 B is the proposed B2 tuple.)

### Session 1.3 — Qualification and measured decision

- [x] 1.3.1 Reconstruct and directly replay the exact proposed probe hash; record applicable ST-2–6, proposed ST-8 state mapping, calibrated cadence and price-only limits. Keep compiler-only criteria for phase 2 — [probe graduation](03-01-measurement.md#probe-graduation), `08-batch-measurement.md`. ✅ (completed: 2026-12-11 09:06; Exact B2 hash reconstructed and passed applicable ST-4/5/6; 34 relative branches on-page, two fully IRQ-covered misses, independent receipt review clear.)
- [x] 1.3.2 Bring one [production decision](03-02-production.md#one-production-decision) backed by the measurement record. Record the exact approved scope and oracle edits, or the no-promotion disposition, in `00-ambiguity-register.md`. ✅ (completed: 2026-12-11 09:12; User approved AR-P1: exact B2 tuple and post-qualification oracle edit scope at measurement checkpoint 859fef25.)

## Phase 2: Approved compiler batches only

> **Phase baseline tree**: `0c6adf91f4e0a1537185bac8eb1e3bde9887cb98` (`859fef25`)
> **Reasoning**: xhigh — source-to-machine and storage proof

### Session 2.1 — Specification tests

- [x] 2.1.1 [spec-author] Freeze additive specification witnesses for the exact approved public batches and show RED plus passing controls — exact `*.spec.test.ts` paths from task 1.3.2, [ST-1–8](07-testing-strategy.md#-specification-test-cases). ✅ (completed: 2026-12-11 09:15; Baseline exact RED: 1196 is not <=1189; the $0700 control passed at 1196 B.)

### Session 2.2 — Implementation and public GREEN

- [x] 2.2.1 Implement the approved bounded tuple through the named existing gates; work in approved batch order and keep each exposed candidate fallback ID feasible. Run public GREEN; record actual owner files and closures in the approved implementation packet — [pipeline and refusal](03-02-production.md#existing-pipeline-and-refusal). ✅ (completed: 2026-12-11 09:27; Public GREEN 2/2; selected drawing tuple 1189 B, $0700 exact observer refusal retains 1196 B, build and typecheck pass.)

### Session 2.3 — Hardening and batch checkpoint

- [x] 2.3.1 Reconcile the new public hash to the approved probe. Run linked proof mutations, strict ACME, pin-free serial VICE, local expert comparison, matrix and scoped reviews before any exact approved winner edits — [verification](07-testing-strategy.md#test-slices-and-commands). ✅ (completed: 2026-12-11 09:32; Exact public hash qualified; 10 observer tests, separate invariant no-publication controls, linked TXA mutation, four scoped independent reviews, strict ACME, matrix and serial VICE.)
- [x] 2.3.2 Execute only the approved post-qualification oracle edits; rerun affected integration and active serial VICE on each selected checkpoint. Repeat the ordered sessions for each admitted batch, recording checkpoints locally with the git-commit skill — [production admission](03-02-production.md#batch-checkpoint-and-parity). ✅ (completed: 2026-12-11 10:05; Exact AR-P1/P2 oracles independently cleared. Ordered-fill integration 28/28, protected integration 8/8, six active serial VICE cases, and strict ACME on the unchanged 1189 B hash.)

## Phase 3: Combined artifact verdict

> **Phase baseline tree**: `a0f072a9c6dfc41fd13c75a914c5c4f995d0f8a3` (`be89f943`, selected public PRG 1,189 B)
> **Reasoning**: high — complete-cost and evidence reconciliation

- [x] 3.1.1 Run unchanged isolated ST-10 and reconcile the final public hash and complete cost. If green, complete [final admission](03-02-production.md#batch-checkpoint-and-parity); otherwise record outstanding bytes and the first unmet proof boundary — `08-batch-measurement.md` and parent T-304 verification. ✅ (completed: 2026-12-11 10:06; Frozen ST-10 isolated on be89f943: sole failure at line 89, 1189 <= 1106. Exact public SHA and strict ACME equality reconfirmed; 83 B reconciled and parent gates stay open.)
- [x] 3.1.2 Record the outcome and update DEF-21 and both roadmap views; commit green bounded work locally using the git-commit skill and clean task-owned scratch. Only close T-304 when all parent acceptance criteria pass. ✅ (completed: 2026-12-11 10:06; Residual ledger sums to 83 B; roadmap links, open parent gates and frozen inputs validated. Bounded batch closed locally.)

**Verify:** [Testing strategy and gate](07-testing-strategy.md#test-slices-and-commands).
