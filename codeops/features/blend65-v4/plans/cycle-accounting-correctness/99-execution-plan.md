# T-326 — Cycle accounting for branches and counted loops

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Progress**: 0/6 tasks (0%)
> **Reasoning**: xhigh — one path measurement feeds both public evidence and candidate selection
> **Created**: 2026-12-12

## Objective

Count every executed conditional transfer exactly once in `program.entry-to-return`.
A finite result must enclose every proved nominal CPU path. Verify that
the optimizer uses the corrected measurement before selecting a program
and publishes the cost of the image it actually selected.

This fixes [MC-001](../optimization-closure/09-proof-unit-evidence.md#ar-p11--applied-startup-admission)
and the [conditional probe](../optimization-closure/09-proof-unit-evidence.md#input-ranking-after-ar-p10)
excluded from [AR-P10](../optimization-closure/00-ambiguity-register.md#ar-p10-runtime--t-119-sequential-cycle-accounting).
**Execute after** [optimization closure 4.1.4–4.1.5](../optimization-closure/99-execution-plan.md#phase-4--combined-verdict-and-local-closeout).
Record the resulting compiler tree and test identities. Planning used
`e8d07722` (source tree `b077bc2dfccf758462144da3a13e2e17fba38f9a`).
Reproduce both failures on the execution baseline. A different image
needs its own decode.

## Smallest viable design

**Production owner:** [entry-path-cycles.ts](../../../../../packages/compiler/src/services/entry-path-cycles.ts)
only. Reuse `deriveEntryPathCycles(program)`, placed blocks, existing
proofs and `exact` / `range` / `unknown`. The 546-line file is below the
700-line signal; `EntryPathAnalysis` spans 475 lines (47–521). Keep the
class within 500 lines by putting stateless arithmetic outside it.

- **Branches** (`walkTerminator`, `walkLoopBody`): add each physical
  edge to its own successor before taking the minimum and maximum across
  arms. Joining the instruction and successor as alternatives loses
  clocks. Adding two independently joined ranges loses their correlation.
  Use final [block origins](../../../../../packages/compiler/src/machine/block-layout.ts#L68)
  and [startup placement](../../../../../packages/compiler/src/layout/c64-layout.ts#L134).
  Compare the PC **after** the two-byte branch with its taken target:
  3 clocks on the same page, 4 across pages, 2 untaken. For an
  [inverse branch over JMP](../../../../../packages/compiler/src/machine/block-layout.ts#L714),
  the taken skip reaches `fallthrough` in 3 or 4 clocks. The other arm
  reaches `jump.target` in 2 + 3. Preserve sequential jump/fallthrough,
  direct call, tail transfer and return costs.
- **Loops** (`walkSuccessor`, `walkLoop`, `walkLoopBody`): identify
  actual entry, repeat and exit edges from the placed graph and checked
  trip facts. For a bottom test with positive count `n`, charge `n`
  bodies, `n−1` repeats and one exit. A top test may execute once more
  than the body, even for zero trips. Distinguish
  [first-test elision and completed trips](../../../../../packages/compiler/src/machine/machine-types.ts#L322)
  from ordinary header entry. A self-loop already charged in the body
  must not be charged twice. [Source members](../../../../../packages/compiler/src/semantic/fixed-loop-facts.ts#L152)
  exclude the header, and the trip domain describes normal completion
  only. Bound earlier `break` and `return` paths separately. Charge
  the matching continuation once; keep nested boundaries distinct.
  Never revive completed single trips or multiply expanded copies.
  Check generated counter seeds on every entry, counter writes and
  the flag producer before trusting a bound.
- **Incomplete proof:** missing targets, contradictory placement,
  unproved trip/exit coverage, unsafe arithmetic, recursion, unsupported
  control flow or exhausted budgets yield `unknown` for the whole
  affected measurement. No partial sums, zero-cost missing arms,
  per-trip graph expansion or new diagnostics. Retain the walk limits.
  A blanket `unknown` fails the positive cases below.

**Consumers to verify:** [sizeCostVector](../../../../../packages/compiler/src/services/evidence.ts#L532)
feeds [selection](../../../../../packages/compiler/src/services/services.ts#L1224)
and [publication](../../../../../packages/compiler/src/services/evidence.ts#L1162).
Apply [RD-08 R8.5–R8.12](../../requirements/RD-08-optimization-and-expert-output.md#L76)
through the existing [comparison policy](../../../../../packages/compiler/src/machine/optimization-cost.ts#L219).
This repair authorizes no ranking-policy, feasibility, emission, schema,
test-pin or frozen-spec changes. A different selected image can be a
real consequence of corrected costs. Qualify it independently before
promotion; stop on an unexplained difference or required scope change.

## Acceptance cases

Use the NMOS 6510 on `c64-pal-prg-kernal-6581`, both safety checks off.
Nominal clocks exclude interrupt service and VIC-II stalls. These are
CPU costs, not raster deadlines. Use [expert 2.0.4](../../../../../.agents/skills/blend65-domain-expert/qualification/release.md)
at `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, `MOS-PGM-1976` and
[relative branch rules](../../../../../.agents/skills/blend65-domain-expert/references/acme-and-artifacts.md#relative-branches-and-repair-ownership)
(`ACME-097-R266`). Derive behavior and costs independently of the walker.

| Case | Input → required evidence |
|---|---|
| C1 — short | Placed `D0 01 EA 60` (`BNE` over `NOP` to `RTS`) at `$1000`: taken 9, untaken 10 → **9–10**, currently 2–8. At `$10FD` both cost **10**. At `$10FE` the post-operand PC is already on page `$11` → **9–10**. |
| C2 — repaired | Inverse branch skips an absolute `JMP` to reach an immediate `RTS`; the distant jump destination executes `NOP; RTS`. Expect **9–13** on page, **10–13** across the skip page. A missing reachable destination yields `unknown`. |
| C3 — counted | In the [single-trip source](../../../../../test/rd08/finite-loop-single-trip-evidence.spec.test.ts#L18) change only `i < 1` to `i < 8` in a new fixture. Check eight ordered stores of 7 to `rows[0..7]` after initialization, no extra element write, and balanced SYS return. Independently price the linked image below. |
| C4 — boundaries | Test zero/one/many, maximum proved count, separate pre-test and bottom-test shapes, nested and early exits. `LDX #2; DEX; BPL` back to `DEX`, then `RTS`: **22**, or **24** across a page. With seed `$81` the first decrement sets N: one iteration, **12** clocks. `DEX; BNE` with seed zero runs 256 times, **1,287** clocks including `LDX` and `RTS` on page. A zero-trip pre-test skips the body. Require `unknown` outside the proved domain, including unresolved conflicting seeds. |
| C5 — ranking | Feed the actual C1 measurement and a known 9-clock alternative into the selector with equal bytes and resources. The old 2–8 would beat 9; corrected 9–10 loses to 9. Check `speed`, `size` after byte/resource ties and `balanced` dominance, in both orders. Also test a byte-first `size` win, crossing ranges, decisive unknowns and stable IDs only on complete ties. |
| C6 — publication | For each mode compare the selected feasible vector where present, cycle entry and totals with an independent decode of the exact PRG. `none` has no optimization decision. Check unchanged per-recipe bytes and resources. Require matching rejection reasons, ties and winner across forward/reverse traversal. |

**C3 reference:** `size`, `balanced` and `speed` produced the same
121-byte PRG, SHA-256 `b999e23164591e3f09d9a5f63225ac8fc77755bc6e8e45ffaefabb588e31d1c3`,
119 loaded / 130 resident bytes, zero page 0, generated stack 3, scratch 0.
The branch at `$085C` goes to `$0856` seven times and exits to `$085E`
once. From `$080D` through the final `RTS`:

`100 startup + 4 setup + 8 × 9 body + 7 × 3 repeat + 2 exit + 47 restore = 246`.

The current 223–225 omits 23 clocks. Require minimum **246** and maximum
**246–248** with at most the two existing conservative indexed-read
penalties. Verify 246 by independent byte decoding and a trace of that
same hash. A different winner cannot replace the original failing
witness. Keep the 153- and 119-clock completed paths and the 200-byte
`none` counted control.

**Selection check:** [publication replaces the selected vector](../../../../../packages/compiler/src/services/evidence.ts#L1231).
Agreement between two published fields alone cannot prove that ranking
used the right input. Capture the pre-selection vectors in the
[isolated traversal replay](../optimization-closure/08-def-16-guard-map.md#reverse-traversal-and-later-winner).
Independently rank the feasible set, then compare the chosen ID and
published measurement. The saved and acquisition controls each had only
one admitted `speed` candidate. Include the [nine-byte zero-page control](../optimization-closure/09-proof-unit-evidence.md#ar-p11--applied-startup-admission)
where Direct and Closed actually compete. Keep the saved caller's retained
interrupt and acquisition's stock predecessor as separate controls.

**Three-way reversal (RV-001):** an isolated call to
[the selector](../../../../../packages/compiler/src/machine/optimization-cost.ts#L341)
on the planning baseline reproduced a separate order dependency. With
equal bytes and resources, baseline 15 and challengers A = 9–10 and
B = 8–11, both beat 15 but neither dominates the other. `speed` and
`size` chose A for A/B and B for B/A. `balanced` reported incomparable
in both orders. Keep this synthetic contrast separate from C5's
two-way cost correction. Replay it in isolation before and after the
repair. Discovery order must not decide a tie or tradeoff. Track the
selector defect separately; stop for a scope decision if a real
affected frontier depends on it. No public misselection is established
by the synthetic vectors alone.

**Late decisions (RV-002):** [T-133](../optimization-closure/09-proof-unit-evidence.md#t-133--public-predicate-proved-return)
compares two 237-byte programs again at
[predicate-return publication](../../../../../packages/compiler/src/services/services.ts#L430).
Reconcile both vectors, the prior competitors and the final decision.
The local 19 → 8 clock saving is distinct from the old whole-path
reports of 116–733 → 116–731. Also check the
[raster dispatch and palette comparisons](../../../../../packages/compiler/src/services/services.ts#L383):
an equal vector permits the next proof; an unequal one keeps the
corresponding predecessor. Preserve unknown timing on unbounded paths.

## Tasks

- [ ] T-326.1 [spec-author] Freeze independent C1–C6 cases before production changes. Give the author requirements, CPU facts and interface signatures only. Use `packages/compiler/src/services/entry-path-cycles.spec.test.ts` for placed graphs and ranking, `test/rd08/entry-path-cycles.spec.test.ts` for public evidence, and `test/rd08/entry-path-cycles-vice.spec.test.ts` for runtime. Record hashes, meaningful RED for both defects and ranking, plus passing controls.
- [ ] T-326.2 Correct short and repaired transfers inside and outside loops. Run C1/C2 and the branch ranking contrast to GREEN. Confirm straight-line, unknown-arm and call controls.
- [ ] T-326.3 Correct counted paths and prove entry/exit multiplicities. Run C3/C4 and all frozen cases to GREEN. Recheck the class size and add focused proof mutations in `entry-path-cycles.impl.test.ts` beside the owner, including invalid placement, overwritten flags, stale loop facts, overflow and budget exhaustion.
- [ ] T-326.4 Reconcile C5/C6, the three-way reversal and late decisions across applicable modes. Replay the [protected saved and acquisition controls](../optimization-closure/00-ambiguity-register.md#ar-p11-runtime--protected-input-speed-selections) in both traversal orders. Keep refused startups out of ranking and ties. Verify each changed winner's exact linked bytes, resources, behavior, interrupt obligations and timing before accepting it.
- [ ] T-326.5 Run affected checks and obtain independent correctness, machine-code, target-platform and host-performance reviews. Add semantics and SFA/ABI review for affected calls, lifetimes, effects or interrupt observations. Resolve major findings and recheck affected proofs before freezing the candidate.
- [ ] T-326.6 Run one final full gate on the settled candidate. Record the compiler tree, oracle hashes, linked images, timing traces, executed counts, skips and remaining limits. Update both roadmaps and use the git-commit skill for the green local checkpoint.

## Verification

**Verify**: During development run only the affected cases. Use
`yarn workspace @blend65/compiler test src/services/entry-path-cycles.spec.test.ts src/machine/optimization-cost.spec.test.ts`
and include the adjacent implementation file once added. Build before
public tests. Use `yarn test:changed --dry-run` then `yarn test:changed`
with one `--include` per new root file and affected control below.
Confirm actual discovery, nonzero execution and no skipped witnesses.

| Tier | Existing controls under `test/rd08/` |
|---|---|
| Integration | `finite-loop-single-trip-evidence.spec.test.ts`, `finite-loop-invariant-load.spec.test.ts`, `optimizer-exact-output.impl.test.ts`, `optimizer-acquisition-output.spec.test.ts`, `predicate-proved-return.spec.test.ts` |
| Serial VICE | `finite-loop-single-trip-vice.spec.test.ts`, `finite-loop-invariant-load-vice.spec.test.ts`, `optimizer-saved-output.spec.test.ts`, `input-acquisition-nmi.spec.test.ts`, `predicate-proved-return-vice.spec.test.ts` |

Include `test/rd05/boing-ball-branch-output.spec.test.ts` and
`test/rd05/boing-ball-fallthrough-production.spec.test.ts` in integration.
If the selected raster image changes, repeat the [exact `size` replay](../optimization-closure/10-workload-candidate-evidence.md#boing-ball--shared-palette-writes);
`test/rd05/boing-ball-contract-vice.spec.test.ts` covers the separate
`none` and twin controls.

Reassemble with ACME 0.97 `acme --strict-segments -f cbm -o <scratch.prg> .asm`
in the published generation; use an absolute temporary output path.
Match bytes and hash before timing. Run VICE 3.10 `x64sc` sequentially,
verify the no-interference window and record PC/clock deltas at entry,
each branch and SYS return. Report `VICE-verified / hardware-unverified`.
Preserve original deadlines, observers and assertion custody. Keep any
blocked RED or unpromoted candidate isolated from shared discovery.

**Verify (gate)**: After focused checks and `yarn prettier --check <touched files>`,
run `yarn install --frozen-lockfile`, `yarn build`, `yarn typecheck`, then
`BLEND65_TEST_WORKERS=1 yarn test:full` once. The preceding plan's gate
qualifies its own candidate only.

**Checklist tooling:** the progress helper counted six pending tasks but
exited 1 on the [known single-file plan limitation](../current-tree-release-readiness/99-execution-plan.md#verification-and-cleanup).
Check the task IDs and progress line directly; the full-feature index and
`Implements` field do not apply to this task.
