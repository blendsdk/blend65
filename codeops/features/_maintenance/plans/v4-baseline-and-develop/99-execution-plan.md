# T-02: Establish the v4 baseline and start `develop`

> **Type**: Task (lightweight) · **Feature**: \_maintenance · **CodeOps Artifact Schema**: 1
> **Implements**: `_maintenance/T-02`
> **Progress**: 5/5 tasks (100%)
> **Reasoning**: high — preserve qualified compiler inputs and existing work
> **Baseline**: `a72bd936` on `feature/v4-rebuild`, plus the verified candidate changes in the working tree

## Objective

Put the qualified v4 compiler history on a stable `main` and start the C64 measurement
phase from the same commit on `develop`. Preserve the existing work and defer npm
publication. This mini-plan ends at branch setup and handoff; the games and measurements
are the following phase.

**Smallest viable design:** Checkpoint the exact qualified tree, then create both local
branches at that commit. There is no need for a merge commit: `master` and the recorded
`origin/v3` are at `aab77531`, an ancestor of the v4 branch. The local `v3` has one unique
commit, `fd8c9a12`, which records the same `integrationBranch: v3` already present in v4.
Leave the legacy branches and other worktrees intact. The planned split is `main` for
stable checkpoints and `develop` for integrating measurement work.
The historical `origin/devel` has diverged from v4 and is outside this setup.

## Scope and preconditions

- The user approved the local branch roles and integration-policy change on
  2026-12-07 and requested that the README state the project is still in development
  and unpublished.
- The [layout marker](../../../../.codeops.yml) and
  [repository guidance](../../../../../AGENTS.md) previously named `v3`. The
  `setup-codeops` no-op on an already configured repository is unchanged; the approved
  policy transition edits only its `integrationBranch` value and the corresponding
  repository guidance on `develop`. GitHub default-branch changes, branch protection
  changes, remote branch creation, and push require separate authorization.
- “Everything” means the qualified v4 history and its scoped candidate changes. The
  existing tracked and untracked `.opencode/` work and sibling worktrees are out of
  scope. Leave their state in place; use a clean worktree for `develop`. Cleanup here
  means separating verified changes from unrelated work and reconciling active branch
  guidance. It does not include deleting or rewriting refs or wiping local files.
- The candidate's `1.0.0` version strings are part of the tested package inputs.
  Keep them as a local build identity. Do not tag, publish, or describe the checkpoint
  as a public npm release.

## Tasks

- [x] T-02.1 Confirm the local `main`/`develop` branch roles. Recheck refs, ancestry, existing worktrees, and the staged and unstaged scope. If either destination exists at an unexpected commit or there is new unrelated staged work, stop branch setup and report the discrepancy. ✅ (completed: 2026-12-07 12:05; Approved roles, absent destination refs, ancestry, worktrees and empty index verified)
- [x] T-02.2 Record the completed [T-300 qualification](../../../blend65-v4/plans/v1-release-baseline/99-execution-plan.md) with publication deferred. Use the `git-commit` skill to checkpoint only the verified candidate and its evidence. Confirm the exact approved package diff and one-line AR-P11 fixture change before committing. ✅ (completed: 2026-12-07 12:05; Exact inputs, 2/2 qualification, README assertion and independent scope review passed)
- [x] T-02.3 Create local `main` and `develop` at the checkpoint. If a target is already there, reuse it. Record the full commit and tree IDs and verify both branches start at the same commit. Preserve all prior refs and worktrees. ✅ (completed: 2026-12-07 12:06; Both refs, baseline tree, clean new worktree and unchanged compiler inputs verified)
- [x] T-02.4 Apply the approved integration-policy updates on `develop`, in its own worktree. Check that the marker and guidance agree; defer the portfolio roll-up to the approved integration branch. Reconcile only the workflow affected by this transition. ✅ (completed: 2026-12-07 12:07; Marker, guidance, README, foundation assertion and unchanged compiler scope verified)
- [x] T-02.5 Hand off the pinned compiler commit to the measurement phase. Use M1 and Boing Ball as controls, then start with the one-room PAL platformer and its independent assembly comparison. Workload-only changes use a directed public build, an independent behavior check, and serial VICE cases for the claimed result. ✅ (completed: 2026-12-07 12:22; Existing controls and five serial pilot replays passed; scoped review and boundary checks clear)

**Verify:** Reuse the passing frozen install, build, typecheck, 4,829 workspace tests,
6,713 host tests, and exact clean npm install/build/VICE evidence when their inputs
match. The final serial VICE tier passed 2,556 tests with four existing skips and
zero failures; the two directed AR-P11 cases also passed. Check the package-input
diff SHA-256 against `a72bd936` (`b155a3ad0555cd768127553c0b4f1384bedb320f26e1b455f3b44a7ee79afe2a`),
the exact fixture delta, and unchanged specification, expert baseline, and runner
inputs. Compare commit/tree identity after placing the branch refs. A reference-only
branch setup does not invalidate compiler evidence. If an evidenced input differs,
identify the affected gate before using its prior result. For documentation and
branch-policy edits, verify formatting, links, and the marker/guidance agreement.

## Pinned baseline

Both `main` and `develop` were created at commit
`fad2b9a4848d7054ddb58d69afd729f7c0be06a8`, tree
`b1dae9e76a254bacccce6ae6fa2326132cea68c6`. Use that compiler commit for
measurement comparisons. The original `feature/v4-rebuild` worktree keeps the
unrelated OpenCode edits. The `v4-develop` worktree starts clean.

On `develop`, the frozen install and build succeeded. The directed M1 public
pipeline passed 3/3 tests. The serial VICE control run passed 4/4: the fixed M1
win trace, the Boing Ball display parity case, and the two independent
Boing Ball contract cases. These controls are `VICE-verified / hardware-unverified`.
The starting workload, [Ledge Room](../../../../../examples/ledge-room/README.md),
passed all five directed VICE replays: four compiler modes and the independent
ACME twin. The [first comparison](../../../../../examples/ledge-room/measurements.md)
records artifact sizes, placement padding and bounded raster observations.

**Specialist check:** No new specialist needed for this Git and workflow task. The
planned C64 and assembly authoring roles belong to the separate measurement phase.
