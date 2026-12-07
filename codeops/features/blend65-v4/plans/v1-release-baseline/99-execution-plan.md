# T-300: Establish the Blend65 v1.0 release baseline

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Implements**: blend65-v4/T-300
> **Baseline**: `92d52603`
> **Progress**: 9/9 tasks (100%); candidate qualification 2/2; publication deferred

## Objective and scope

Run the three requested batches in order: remove repeated routine verification, audit
duplicate test coverage, then reproduce and fix release-scope compiler correctness defects
before resuming optimizer and assembly parity work.

The v1.0 deliverable is the compiler and `blendc` CLI on npm. VICE is the C64 execution
authority. The eventual release gate is a full checkpoint and clean install of the exact
candidate. Native host, physical C64, producer and editor qualification are outside this
plan. The existing CI jobs and explicit full-suite command remain available. No npm
publication, external issue closure or frozen-specification change is authorized by this plan.
Existing specification-test oracles stay frozen except for the exact approval recorded
in the [ambiguity register](00-ambiguity-register.md).

The previous full checkpoint passed 6,455 root host and 2,517 VICE tests. At the baseline,
`test:changed --host` ran the fast tier and then the encompassing host tier; the normal
commit policy called for that host tier again. Changing the schedule is the first win.

## 1. Select the affected tests once

Reuse `scripts/test-changed.mjs`, the existing compiler-area grouping, and the root
fast/integration/VICE classifiers. Do not introduce a new test runner or workflow service.
Normal runs select changed test files and the owned package areas. A frontend source
change also runs a public compile check and its editor consumers. For changes that can
affect generated execution, including parser and lexer behavior as well as the backend,
include named, existing integration and VICE tests that
cover the change; the execution owner records why they reach it. A backend source change
without both tiers of evidence, unknown ownership, shared infrastructure changes, and
selection errors must never be reported as a successful narrow run. Unknown paths or
unbounded impact require the complete gate. Run VICE serially as today.

Build the selected prerequisites once before running checks that use compiled output.
The public tests resolve `@blend65/compiler` from `dist`, and editor tests can consume
built bundles. A stale build is not selection evidence.

Preserve `--base`, `--host`, `--vice`, and `--full` as requests for broader verification.
With a complete tier selected, schedule it once instead of also scheduling its subsets.
Use exact test membership so a similarly named file cannot match accidentally. Report
which paths and tests were selected and why a request broadened. Keep `yarn test` and
`yarn test:full` as explicit commands; replace the automatic stacking of the two previous
local commit commands. Verify the selector with its independent contract and real
selected runs. Reuse the full baseline for unchanged compiler, tests, and release
runner inputs.

- [x] Author new selection-contract tests and prove RED. All 19 cases fail on the old command with inert runners: it launches tests during a dry run, ignores clean-tree explicit gates, or omits prerequisite builds. Separate old-command evidence below confirms host duplication and missing VICE.
- [x] Implement the selector and affected-check policy. Real directed frontend and backend runs passed; a shared change selects one complete gate with a single preparatory build.
- [x] Close the user-approved review findings using directed verification. The existing compiler, examples, tests, manifests, runner configs and full-suite entry point match the complete baseline; the new selector oracle and its real selected checks pass.

**Task verify:** `yarn vitest run --config vitest.fast.config.ts test/test-changed.spec.test.ts`;
targeted Prettier; one representative frontend and one representative backend execution,
including a VICE observation that actually executes. In isolated scenarios verify exact
once-only selections, explicit flags on clean and docs-only inputs, missing backend
evidence, failed selection, and the complete-gate fallback on a shared change. Prove a
failed prerequisite or selection cannot report success. Compare the full runner,
compiler/package inputs, and existing tests against the verified baseline before
reusing its evidence.

## 2. Audit duplicate coverage

Begin with lexer/parser package tests and the matching root integration journeys. Rank
the largest repeat costs using actual test-run evidence. Compare the asserted contract,
input and expected result, failure detected, and test boundary before declaring a
duplicate. A frontend token check, a public build, and a VICE observation do not replace
one another merely because they share source. Inventory exact duplicate candidates and
their canonical owner. Preserve distinct coverage; any proposed change to an existing
specification test needs exact approval. Use the existing tests while auditing; do not
repeat the complete corpus for an inventory-only task.

- [x] Inventory repeated invocations and fixture groups; compare lexer/parser assertions with their observable controls.
- [x] Record removed repetitions, retained coverage and bounded consolidation candidates in the [duplicate audit](06-duplicate-coverage.md). No test or assertion was edited.

**Task verify:** check every candidate against its real assertion and test entry point;
verify cited paths and format the audit. Measure a directed candidate only if its
duplication or cost cannot be established from existing evidence.

## 3. Fix compiler correctness before parity

Start with the documented silent VIC placement regressions
[#195](https://github.com/blendsdk/blend65/issues/195) and
[#198](https://github.com/blendsdk/blend65/issues/198), then follow the evidenced
release-scope wrong-code, crash, and legal-source refusal queue. Include the remaining
callable-proof reports under [#164](https://github.com/blendsdk/blend65/issues/164) in
triage, distinguishing previously delivered repairs from open behavior. Rank silently
wrong execution ahead of noisy failures; independent ready defects can proceed if a
specific case needs a product or frozen-oracle decision. Update this checklist with the
bounded case work and verification as reproduction identifies the actual changes.

Use the frozen specification and active expert baseline as authority. Derive and
independently author a new regression expectation before each fix. Run that exact
oracle on the unfixed baseline: record the expected assertion failure and passing
control, with neither a setup failure nor an unavailable emulator counted as evidence.
Run the same oracle unchanged after the fix. Verify behavior independently of the
unoptimized implementation, exercise affected modes, and preserve the ordinary-source
Boing Ball and M1 regressions. For VIC visibility, check the exact final artifact's
placement and separately observe the VIC displaying the expected sprite pixels in VICE.
Use distinguishable data at the competing RAM/character-ROM locations or a paired
negative control proving the observation detects a bad fetch. A CPU-side RAM read or
an unavailable emulator does not establish VIC fetch behavior.

A non-reproduction needs a named baseline, source, and control; it is not an automatic
issue closure. A confirmed release-scope defect remains a blocker until fixed. Optimizer
profitability and expert-assembly tuning begin after the correctness gate.

- [x] Reconcile the public bug inventory and reproduce the first ready case. The [correctness queue](07-correctness-queue.md) records #195's non-reproduction, #198's confirmed wrong placement and the unaffected controls.
- [x] Land independently specified and reviewed fixes for reproduced silent wrong code. #164's approved constant-overlap repair passed 1,103 focused cases, including 18 serial VICE, in [T-301](../variant-callable-placement/99-execution-plan.md). [T-302](../raw-write-ownership-warning/99-execution-plan.md) delivers W10213 under AR-P3 and AR-P6. Both direct #198 cases and both approved #201 steps in proved text addressing passed. The #205 public path did not reproduce. [AR-P9](00-ambiguity-register.md#ar-p9-runtime--stock-mode-only-charset-arithmetic-in-v10) approves the documented v1.0 limitation for the reproduced stock-only case.
- [x] Resolve remaining reproduced release-scope compiler crashes and legal-source refusals with their directed checks. The [#198 helper repairs](07-correctness-queue.md#matching-xors-through-helper-calls), [constant cast index](07-correctness-queue.md#constant-array-index-after-an-explicit-cast), [#202 trailing BSS](07-correctness-queue.md#feasible-trailing-bss-layout-202), [#199 bounded CPU writes](07-correctness-queue.md#computed-cpu-ram-write-199), [#188 bare module byte](07-correctness-queue.md#bounded-module-byte-crossings-188) and both #194 [borrowed reader](07-correctness-queue.md#bounded-byte-array-reader-194) and [write-through](07-correctness-queue.md#bounded-write-through-borrow-194) pass. #193's exact refusal remains a bounded non-reproduction. The [#201 forward placement](07-correctness-queue.md#forward-one-slot-candidate-201) preserves acceptance under AR-P7 and AR-P8 when the preferred layout fails.
- [x] Verify the combined compiler checkpoint and record remaining blockers or the ready handoff to optimizer and expert-assembly work. The [landed-compiler checkpoint](07-correctness-queue.md#landed-compiler-checkpoint) passed 19 public integration and 24 serial VICE tests, including Boing Ball, M1 and #169.

**Task verify:** affected host tests, an independent regression, applicable artifacts and
serial VICE for each bounded case; broaden only for unbounded or major changes. Use
Boing Ball and M1 at the combined correctness checkpoint.

## 4. Qualify the exact npm candidate

[AR-P10](00-ambiguity-register.md#ar-p10-release--exact-v100-package-identity)
sets the compiler and CLI package identities to `1.0.0`. Run frozen install,
build, typecheck, and `yarn test:full` on the versioned source. Pack only the
compiler and CLI, record their hashes, and install those tarballs into a clean
prefix. Use the installed `blendc` for version, check, build, and fresh run. Confirm
that VICE launches the run's own generation and independently observe that
generation's result in pinned VICE. Keep release status pending until both
the complete checkpoint and the installed journey pass.

The first `1.0.0` full run passed the frozen install, build, typecheck,
4,829 workspace tests (two existing skips), and all 6,713 root host tests.
The serial VICE tier passed 2,552 tests and reported four existing skips.
Its four remaining cases failed before launching VICE: the harness's
session temp directory was absent when the high-byte-write fixture
called `mkdtemp`. Boing Ball, M1, and all 16 #169 collision cases passed.
The four unchanged fixtures then passed with a job-owned temp directory.
The same compiler and test inputs are used for one complete serial VICE
retry, followed by the installed journey. The passing workspace and root
host tiers are retained; the original `test:full` exit remains nonzero.

The serial retry passed 2,555 cases (four existing skips), including the
four cases that previously could not start and all 16 #169 collision
cases. The remaining failure was a different test:
`test/rd08/nmi-residual-source-reads-vice.spec.test.ts` observed the NMI's
stacked PC at `$F6AE` rather than within `main` (`$0956–$09C7`). The
pinned KERNAL calls its `$FFEA` clock-update API from the stock IRQ at
`$EA31`; `$FFEA` jumps to `$F69B`, and `$F6AE` is inside that routine.
The same unchanged oracle passed both cases in isolation. The
[proposed exact fixture correction](00-ambiguity-register.md#ar-p11-release--make-the-timer-a-nmi-oracles-foreground-premise-explicit)
passed both cases in a disposable copy. It added one mainline byte and
left the handler extents and assertions unchanged.

A separate, controlled VICE run of both original, byte-identical PRGs
scheduled a stock IRQ and delivered the CIA2 Timer A NMI at its KERNAL
clock update. Both NMI frames saved `$F69F`, outside `main`. Both programs
still performed one ICR load and one global store, restored A/X/Y/SP
on the handler exit, and returned with the original caller state.
This confirms the mechanism independently of the exact cycle of the
serial run's `$F6AE` observation. The platform review identified a fixture
precondition gap and cleared the proposed one-line correction. The user
approved the exact edit under AR-P11, and it has been applied.

The corrected fixture passed both PAL/6581 cases with the original assertions.
The [complete serial VICE command](../../../../../vitest.vice.config.ts) then
passed **2,556 tests** in 167 files, with four existing skips and no failures.
Its elapsed time was 5,182.52 seconds. The package-input diff against `a72bd936`
still hashes to `b155a3ad0555cd768127553c0b4f1384bedb320f26e1b455f3b44a7ee79afe2a`.
No other runtime fixture, frozen specification, expert baseline or runner input
changed. This closes the complete checkpoint using the unchanged passing
workspace and host tiers above and the corrected serial VICE tier.

The independent installed-package endpoint passed on Linux/x64 with
Node 22.23.1, npm 10.9.8, ACME 0.97, and VICE 3.10. Both packing attempts
produced the same tarball SHA-256 values:

| Tarball | Bytes | SHA-256 |
| --- | ---: | --- |
| `blend65-compiler-1.0.0.tgz` | 1,968,131 | `359fcfc4b6c881b4a0c1d5221454d685d7f83b3ae9df9c455dabc48e33ca2763` |
| `blend65-cli-1.0.0.tgz` | 19,533 | `dc774acb00f4c16caa4841cd2f81ed7d09173e0deae27d0c2896ea890ede0641` |

The clean prefix installed exactly those two tarballs and `jsonc-parser`
3.3.1. The installed `blendc --version`, `check`, and `build` passed
with bundled `c64.input` source. The installed `run` started the actual
VICE executable on generation `96c31a47-c79f-4a3f-b0f1-1182c80a592b`,
separate from `build` generation `2acaa7f0-a3c4-4723-ab3d-58237d21cc3b`.
Cancellation exited 130 with no surviving child. The
run's exact 629-byte PRG
(`3562a69229d1e8cd7f08f2c0a31edd87051ed63e2dfc66d01627726da206d29f`)
was then replayed in pinned PAL/6581 VICE. It stored `$30` once at
`$C000`, returned through `$E147`, restored SP from `$F6` to `$F8`,
and restored CPU ports `$2F/$37` and CIA2 `$C7/$3F`.
The [pinned runtime fixture](../../../../../test/m1/vice-runtime.ts)
attested the executable and all three ROM hashes for the replay. Independent
review cleared the installed endpoint, with observed launch/cancellation
and confirmed execution in the separate exact-file replay.

Both qualification endpoints pass. The user deferred publication in favor of the
C64 measurement phase. The versioned tree is a local development baseline;
there is no npm publication or release tag.

## Review and checkpoint policy

Correctness review applies to non-trivial implementation. The workflow change needs
review of missed tests and duplicate execution. Compiler fixes additionally use the
applicable semantics, platform, emitted-code, and storage reviews from the project
routing policy. Keep the approved baseline and the historical roadmap evidence intact.
Commit coherent green checkpoints locally.

The independent delivery audit identified four gaps in the initial setup: stale build
output, unproved selector branches, missing RED evidence for the unchanged compiler
oracle, and VICE observations that could pass without detecting the wrong fetch. The
corresponding acceptance boundaries above are required for execution. The independent
re-review confirmed all four corrections.

An isolated invocation of the old selector with one changed machine source and
`--host` observed exactly three test commands: root `fast`, compiler `src/machine`,
and root `host` (including `fast` again). No VICE command was scheduled. The fixture
recorded the commands with inert child processes and ran no real tests.

The independent selector oracle, SHA-256
`76cffe4a85f12a0128b0c1e0aa92de0cbd6abd3d419a7c5384297ce8f9fe614b`,
passes 19/19. The same formatted bytes fail 19/19 on `92d52603` with no
fixture or module-load error. Existing oracles and frozen authority are unchanged.

Isolated Git change inputs exercised the selector with real workspace commands.
The frontend selection passed 536 compiler, 21 language-server, 18 editor, and six
public build tests in 47 seconds. The machine selection passed 1,398 compiler,
13 public runtime-switch, and one VICE runtime-switch test in 103 seconds. The
VICE test fails if the emulator cannot launch and observes execution and caller
return. The shared lockfile preview selected `yarn build` and `yarn test:full`
exactly once each without launching either.

The review-fix oracle added eight cases: seven failed for the expected reason
on the first selector revision, and all 27 passed with the fixes. After restoring
the original test title, the selector and tier suites passed 30/30. The
runtime-affecting frontend demonstration passed 536 frontend, 39 editor,
26 integration and seven VICE arithmetic tests in 66 seconds. The CLI, formatter
and README selection passed 102 tests in 24 seconds. The final fallback and
Markdown-only branches were verified separately with isolated command probes.

The user rejected repeating the full suite for selector-only work. The extra run
was stopped (SIGTERM); it establishes no new full-suite result. Install, build, and
typecheck had passed before cancellation. The complete `92d52603` compiler
checkpoint is the baseline; the independent selector and tier tests and real
selected public and VICE runs verify the workflow changes.
