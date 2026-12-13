# Task T-328: Compare balanced output with direct lowering

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Progress**: 4/4 tasks (100%)
> **Reasoning**: xhigh — default compiler output, direct resource failure and evidence identity
> **Publication baseline tree**: `3c910f907d176af849ebd089b50637de5652beed` (`fdc80510`)

## Objective

Implement [R8.6–7, R8.10–12 and AC-06–08](../../requirements/RD-08-optimization-and-expert-output.md#L85).
The [replay](../cycle-accounting-correctness/05-findings.md#selection-replay)
showed that a smaller startup can cost another stack byte. `balanced` may not
silently trade resources or unknown time for bytes. C and Rust optimization
levels illustrate explicit goal selection; Blend65 specifies a stricter
componentwise guarantee. Follow the frozen optimization contract (expert 2.0.4,
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, `il-and-optimization.md`,
“Optimization Modes and Finite Frontier”).

**Smallest viable design:** Under `--auto-design` (T-328, policy 1), keep
the optimized observer reference and construction incumbent separate from
the selection baseline. Reuse the direct storage, placement and returned-object
decision with the same checked source and controls, without publishing twice.
Rank the complete direct tuple alongside validated alternatives only after
construction. Publish the chosen tuple with requested mode and truthful
baseline, rejection, tie and conflict evidence. Require dominance or exact
equality against every competitor, by path identity, including when several
winners tie. With no direct capacity and no universal winner, report the
tradeoff and explicit `speed`/`size` choices before publication. Keep the
original resource failure if nothing fits. Never mask terminal faults.
Keep `speed` startup admission and `size` ordering separate. T-327 follows.

## Tasks

- [x] T-328.1 Independently freeze the selector specification, demonstrate RED and check the approval boundary.
- [x] T-328.2 Correct complete balanced comparisons and tie evidence. Verify isolated selectors.
- [x] T-328.3 Independently freeze publication specifications and show RED. Reuse direct lowering, handle rejected and empty frontiers, check linked outputs and affected mode users. Verify the approved balanced status oracles with ordinary direct linkage.
- [x] T-328.4 Review, verify public ACME and serial VICE witnesses, reconcile impact and commit only a green checkpoint.

## Authority and verification

The user answered **yes** to the four exact `balanced` output exceptions:
`test/rd08/entry-path-cycles.spec.test.ts` (direct image, costs, decision),
`test/rd08/entry-path-cycles-vice.spec.test.ts` (length and hash),
`test/rd05/boing-ball-branch-output.spec.test.ts` (direct image and layout),
`test/rd05/boing-ball-fallthrough-production.spec.test.ts` (code bytes and
hash). Preserve behavior and other modes. Additional protected expectations
require separate authorization. On PAL/6581 at `bd1c2534`, the 200 B direct
count has unknown timing vs 121 B optimized. Boing Ball trades 10 zero-page
and 9 resident bytes for 105 fewer code bytes with identical loaded length.

**Task verify**: `yarn build`, `yarn typecheck`, directed compiler Vitest
cost and service cases, root `yarn vitest run --config vitest.integration.config.ts`
for the affected files and `yarn vitest run --config vitest.vice.config.ts`
for affected runtime files, one emulator at a time. Include selector,
count, Boing Ball, saved and acquisition, real rejected direct builds,
default-mode and independently observed output changes. Check hashes, costs,
mode, selected IDs, rejection reasons and absence of publication on failure.
Use impact probes before broadening; stop on a new oracle conflict.
The user authorized **one** `yarn test:full` after scoped verification.
No release claim.

### Selector checkpoint

The implementation-blind author supplied `balanced-frontier.spec.test.ts`
(SHA-256 `ed683c2aaa5f25930180854183a52def41ec5f2e9334d38acef071283fbcc00e`).
Strict typecheck passed. At `bd1c2534` ten of eleven failed; genuine
dominance already passed. The previous selector chose a tie despite an
incomparable third recipe, equated swapped path costs, missed an exact
baseline tie and reported components that did not vary.

The standalone first checkpoint covers `machine/optimization-cost.ts` only.
It may correct the balanced comparison and co-winner decision independently
of which baseline the service supplies. The service and publication tests
stay at their original baseline for this checkpoint. Run `yarn build`,
`yarn typecheck`, `yarn workspace @blend65/compiler vitest run
src/machine/balanced-frontier.spec.test.ts src/machine/balanced-paths.spec.test.ts
src/machine/optimization-cost.spec.test.ts
src/services/entry-path-cycles.spec.test.ts`, root integration
`test/rd08/{optimizer-selection,entry-path-cycles}.spec.test.ts` and serial
`test/rd08/entry-path-cycles-vice.spec.test.ts`. Check selection evidence
as well as the actual counted image. The service checkpoint remains blocked
if other output contracts conflict.

Preflight PA-001 added independent symbolic and identity cases
(`balanced-paths.spec.test.ts`, SHA-256
`1bc80b907295ce22bcb2371a3480c422fe05f8a7fd902b5c3a991d231e7d595b`).
Replaying the frozen supplement against the original `bd1c2534` source
gave four failures and six existing positive/refusal controls. MC-001
also reproduced on the initial candidate: a cheaper, faster main with
unknown IRQ cost incorrectly named bytes and main alongside the missing
IRQ proof. The correction distinguishes opposed known improvements
from unproved terms and gathers conflicts across every surviving pair.

| Targeted evidence | Result |
|---|---|
| Build, typecheck | 4/4 and 7/7 tasks. Both new specifications also typechecked independently. |
| Compiler | 91 passed: 21 new, 24 machine costs, 46 graph/selection. |
| Integration | 60 passed. After the diagnostic correction, reran the 18 cases matching `balanced` or `tradeoff` in the same two files. |
| Serial VICE | All four modes ran. Ordered stores, final values and SYS return passed. The later correction changed conflict reporting only. VICE-verified / hardware-unverified. |
| Independent enumeration | 6,561 four-candidate combinations of nine byte/range/unknown vectors. Universal pairwise winner, tie and reversed-order decisions all matched. |

PAL/6581 counted PRG SHA-256
`b999e23164591e3f09d9a5f63225ac8fc77755bc6e8e45ffaefabb588e31d1c3`.
The 18 eligible rows have four distinct vectors. Checking only the eight
119-byte alternatives initially predicted a tie, incorrectly. Independent
componentwise filtering also retained the 655-byte alternative: 2 stack bytes
vs 3, 712 resident bytes vs 130, 955 clocks vs 246–248. Both use zero
zero-page and scratch bytes. The actual decision reported bytes, resident,
stack and time conflicts, no ID tie, and retained its supplied baseline
`7006ffeaa1fbf0bcb334a65642bbf9f1224f1c03c407ff51baf3ee027973ded2:c64-pal-prg-kernal-6581:closed:x-first:compact-looped`.
This verifies the selector only.

Independent correctness and host-performance reviews found no outstanding
issues. Machine-code review confirmed the MC-001 repair. At 53 alternatives
the worst case is 2,756 pair comparisons; local 100-run samples averaged
3.27 ms with all times unknown and 5.86 ms with all byte/time tradeoffs.
No new cost cache is warranted for this scope.

### Publication boundary

Additional public probes at `bd1c2534` (PAL/6581, PRG, bounds off except
the safety case) found protected contracts outside the four exceptions.
These are builds of the current modes, not failures from a changed service.
Numbers are loaded bytes, excluding the two-byte PRG header. The direct
images have unknown entry-to-return time except for the alias case.

| Existing `test/` specification (omit `.spec.test.ts`) | Direct / balanced | Conflict to resolve before changing the service |
|---|---:|---|
| `rd04/private-home-repeated-read` | 144 / 143 | The direct local reads twice; the incumbent uses three extra zero-page bytes. |
| `rd04/runtime-shift-result-delivery` | 122 / 114 | Left shift stages the result in direct mode. The incumbent adds a zero-page byte. |
| `rd04/typed-capture-comparison-reload` | 238 / 216 | Guarded shift with a counted fill, reload vs direct comparison. |
| `rd08/finite-loop-single-trip` | 198 / 112 and 172 / 86 | Plain and displaced direct loops use indirect stores, not the pinned absolute store. |
| `rd08/finite-loop-invariant-load` and `rd08/finite-loop-invariant-load-vice` | 198 / 119 and 755 / 676 | Four-element fill shape and guarded eight-element repeated store entry. |
| `rd08/word-update-forwarding` and `rd08/word-views-direct-indexing` | 185 / 136 and 268 / 246 | Parameter-seeded staged update and nested pointer store. |
| `rd08/word-views-direct-indexing-vice` | 596 / 527 | Two indirect stores vs required indexed stores. Preserve runtime coverage of optimized forms. |
| `rd08/register-backed-column` and `rd08/proved-index-bounds` | 257 / 217 and 280 / 217 | Register lifetime and checked shifted-index guard elimination. |
| `rd08/call-return-linkage` | 257 / 227 | Word return following a counted fill. |
| `rd08/retained-high-address` | 924 / 912 | The direct PRG exceeds the 914-byte ceiling. |
| `rd08/early-argument-alias` | 661 / 648 | The direct PRG exceeds 656 bytes. The incumbent takes 865 vs 886 clocks but uses two more zero-page bytes. |

These were lower bounds on impact. The service change reaches implicit
`balanced` callers too. Preserve optimization-specific oracles under a mode
that actually exercises the optimized form, checking direct fallback separately.
The user subsequently approved the affected `balanced` expectations in
all 14 files in this table, preserving behavior and optimization coverage.
Strict scope: these 14 and the four named above, new independent publication
tests, the service selection path, affected implementation checks, this
plan, findings and roadmap status. Further existing specification files
require separate authorization. The selector checkpoint does not qualify
the production default.

### Publication checkpoint and remaining authority

The change closes direct lowering once, with the same returned-object and
startup checks as `none`, before any publication. The optimized observer
reference and its construction incumbent remain separate. The build records
the direct candidate even when it cannot fit, and reports a conflict before
publication if no remaining candidate wins.

At `fdc80510`, the restricted publication RED run reported 33 failures and
31 passes (180 cases outside its name filter). The four capacity cases gave
two failures and two pre-existing no-fit controls. The new
`test/rd08/balanced-publication.spec.test.ts` has SHA-256
`fae4cf534c2c7a2ad342e156689e3c796f7d359fc71e760855458d7c2f5a8ef5`.
The counted VICE witness rejected the pre-change 121-byte image before
launching the emulator.

On the publication candidate, build and typecheck passed, all 91 machine
and path-accounting cases passed, the seven focal public cases passed, and
all 15 serial VICE cases passed. The VICE run exercised counted SYS return,
finite-loop writes and device order, and array writes across a page boundary
in both fallback and optimized modes. VICE-verified / hardware-unverified.
The approved RD-04 recheck passed 148 cases, and the changed RD-08 indexing,
word-update and bounds cases passed 13 directed checks. Nine final
call-linkage and exact-output cases passed. The saved and acquisition public
images each matched `none` byte-for-byte, at 2,159 and 2,386 loaded bytes
respectively. The authority check found precisely 18 modified existing
specification files, all approved; the 15 newly identified protected files
and frozen `spec/` are unchanged.

#### Additional protected output checks (DEF-24)

The first two approval sets did not include the following specification files.
The first directed integration probe produced nine failures and 15 passes;
the second produced 121 failures and 287 passes, including the linked
status witness below. A serial probe produced three failures and six passes,
including the live status witness below. These probes ran before the third approval.

| File in `test/` | Conflicting `balanced` expectation |
|---|---|
| `rd04/stack-startup-stored-status-output.spec.test.ts` | The candidate list requires optimized startup suffixes and excludes a direct baseline. |
| `rd04/element-repeated-read.spec.test.ts` | The optimized cases require one element read. |
| `rd04/repeated-source-read.spec.test.ts` | The optimized cases require one module-byte read. |
| `rd04/return-boundary-delivery.spec.test.ts` | The delivery must avoid staging across a return. |
| `rd04/returned-byte-flags.spec.test.ts` | The caller must reuse flags with no result reload. |
| `rd04/status-save-window-delivery.spec.test.ts` | The optimized delivery must avoid staging around a status save and restore. |
| `rd04/wrapper-call-flag-settlement.spec.test.ts` | The shift result must avoid staging and the wrapper must transfer directly. |
| `rd06/residual-write-cost.spec.test.ts` | Two loops require absolute indexed writes; direct lowering retains the indirect path. |
| `rd08/call-register-retention.spec.test.ts` | Both leaf and wrapper require a register transfer before the call. |
| `rd08/known-array-register-index.spec.test.ts` | The borrowed-object read must use exactly five instructions. |
| `rd08/sole-leaf-continuation.spec.test.ts` | The leaf must use a continuation instead of direct `JSR`. |
| `rd08/unconditional-raw-read-output.spec.test.ts` | Compact row-loop output, exact leaf budget and optimized candidate identity are required for both witnesses. |
| `rd08/unconditional-raw-read-vice.spec.test.ts` | Both emulator cases require the optimized candidate ID before testing the existing load/store trace. |

**Approved exact scope:** the user authorized moving the affected `balanced`
output assertions in these 13 files to an explicit optimizing goal, with
direct fallback checked separately where proved. Keep all semantic and
runtime oracles. These are confirmed witnesses, not a complete impact inventory.

All 13 approved files passed: 372 delivery tests, 44 loop and call tests,
13 startup and raw-read integration tests, and four serial raw-read VICE
tests. The latter preserved exact load/store count and order in both modes.
The scope check found exactly the 31 approved existing files modified.

#### Observable stack-page read (DEF-25)

Before the correction, the unchanged host and VICE status specifications
both failed on the direct argument-delivery form. The VICE test stopped at
receiver entry: the protected case expects S=`$F6`, but `balanced` arrived
via a `JSR` with S=`$F4`. This changes which page-one byte `PHP` writes. The
source explicitly peeks `$01F6` and writes it to `$C122`; this is an observed
value difference, not a code-shape-only exception.

Independent serial VICE probe, PAL/6581, `$C100=$FF`, `$C102=$80`:

| Mode | Receiver S | Status byte written by PHP | `$C120..$C122` |
|---|---:|---|---|
| `none` | `$F4` | `$B1` at `$01F4` | `$00 $80 $09` |
| `balanced` | `$F4` | `$B1` at `$01F4` | `$00 $80 $09` |
| `size` | `$F6` | `$B1` at `$01F6` | `$00 $80 $B1` |

`none` and `balanced` produced the same 685-byte PRG
(`8554623517f5b9e2f8ef94f9a3eb61856ca5bb08b8d8e9ac7dcc2bb5901818eb`);
`size` and `speed` produced the same 682-byte PRG. This is inconsistent
with preserving both the exact direct baseline and the previously qualified
live observation ([status decision](../optimization-closure/00-ambiguity-register.md#ar-p20-runtime--t-135-preserve-observable-final-argument-status)).
R8.3 requires filtering observable behavior changes before ranking cost.
Independent design review confirmed that the frozen spec defines relative
stack effects and the literal address read, without promising an absolute
receiver S (`spec/06-functions.md` §5.4–5.5 and `spec/12-intrinsics.md`
§2.2, §3.1). AR-P20 protects the observed argument flags, not a general
call ABI. The failing test remains stronger than the documented stack
placement contract. Resolve the qualified observation explicitly before
accepting publication. Preserving it through a bounded compiler correction
is the direction the user authorized, retaining the behavior-preservation
constraint and both frozen status oracles.

#### Linkage-only probe and remaining authority

A scratch VICE probe changed the linked direct build's last `JSR` to a
`JMP` and continued the receiver into the existing startup restore. It
kept the original direct argument stages and ordinary-RAM formals. The
receiver entered with S=`$F6`; both input pairs preserved N/Z at `PHP`,
read the actual saved byte at `$01F6`, and returned at `$E147` with
S=`$F8`. The outputs were `$00 $80 $B1` and `$80 $00 $72` respectively.
This proves the linkage change is sufficient for the observed effect in
this fixture. It was an emulator memory patch, not compiler output or
proof that the transformation is applicable to other callers.

The original linked host assertion additionally required `STA zp` and `LDA zp`
for both formals (`test/rd08/early-argument-status.spec.test.ts:70–100`).
Direct lowering uses RAM for those formals
(`packages/compiler/src/services/size-selection.ts:391–411` and
`packages/compiler/src/storage/inventory.ts:489–510`). Before the linkage
probe the complete direct build used zero zero-page bytes, and the
optimized competitor used two. Fixing linkage does not require the two
zero-page bytes. Selecting them anyway would violate the componentwise
rule. Independent design review confirmed that a linkage-only correction
cannot satisfy the frozen host encoding.

**Approved exact exception:** the user authorized only the affected `balanced`
caller/receiver encoding assertions in `test/rd08/early-argument-status.spec.test.ts`.
Require the exact ordinary-RAM form and preserve distinct staging homes,
argument order, live N/Z at `PHP`, and linked control flow. Keep the
zero-page forms pinned under `size` and `speed`, and keep the VICE test and
source fixture intact. Turning the scratch probe into a compiler correction
also requires proving a sole terminal continuation and its page-one
observations; the existing `stackAboveFrameUnread` only checks stack
pointer instructions and unknown transfers.

The approved balanced encoding had one intended host failure before the
candidate change; the direct image equality control already passed. The
uncommitted candidate uses a sole continuation for the tested stock PAL/6581
BASIC SYS route with full startup, no held stack bytes or module initializers,
and no source interrupt or callable roots. It requires the receiver's leading
`PHP`/volatile read of `$01F6`, trailing `PLP`, a sole terminal entry, final
load/store flag delivery, and closed earlier bodies without raw writes.
The review contrasts kept `JSR` for `$01F4` and for an earlier helper that
writes the firmware vector. The alternate-entry test uses a separate
body, so it tests the body-wide reference check.

| Candidate targeted check | Result |
|---|---|
| Build and typecheck | 4/4 and 7/7 tasks. |
| Machine admission | 19 passed, including a different stack slot, an alternate entry, an unproved flag producer and an earlier raw write. |
| Host status and affected implementation checks | 21 passed. The isolated size-selection stress case also passed in 87 seconds after timing out with concurrent suites. |
| Serial VICE on the tightened candidate | 6 passed, including the unchanged balanced status/interim witnesses and both direct-fallback and optimized call-linkage runs. VICE-verified / hardware-unverified. |

`none` and `balanced` both produce a 678-byte PRG (676 loaded, 911
accounted cycles, 0 zero-page bytes, 729 resident bytes and 3 conservatively
billed stack bytes). SHA-256:
`ca337163f997bb3975d6d60f965d97fa223224a7e3491fbe8afb9cd1e0f14786`.
`size` and `speed` retain the 682-byte PRG and exact zero-page encodings.
This only qualifies the stock SYS observation; there is no general
absolute stack-pointer or external NMI guarantee.

#### DEF-25 review: entry and relocation proof missing

- **RV-001 remains open.** `spec/15-platform-profile.md` §3 does not require
  stock NMINV ownership when the program does not install a generated hook.
  Checking the source roots and forbidding raw vector writes in the program
  do not exclude an already resident NMI handler. That handler can observe
  the two-byte change in linkage or the contents of `$01F6`. The stock
  VICE run does not exercise this permitted entry. The separate retained
  observer veto in [AR-P23](../optimization-closure/00-ambiguity-register.md#ar-p23-runtime--t-135-retained-interrupted-status)
  remains applicable.
- **SF-003 remains open.** The prelude admits a nested helper that reads
  `$01F3` while its call link is live. Two public `none` builds changed only
  the receiver's later read of `$01F6` to `$01F4`. The resulting choice of
  continuation moved the earlier `adjust → inner` `JSR` between `$0A9C` and
  `$0975`. At stock SYS depth the nested `peek($01F3)` reads `$9E` or `$77`,
  respectively, changing the first delivered byte. The linked bytes prove
  the relocation; this contrast was not executed in VICE.

**Approved decision (2026-12-13):** retain ordinary `JSR` in direct lowering.
The user authorized the three affected **balanced-only** status oracles to verify
the actual behavior of that build. In `test/rd08/early-argument-status.spec.test.ts`
pin the exact ordinary-RAM transfer through `JSR`. In
`test/rd08/early-argument-status-vice.spec.test.ts` and
`test/rd08/early-argument-interim-vice.spec.test.ts`, verify N/Z on the
actual `PHP` write and independently prove the source's literal `$01F6`
read, output and access order, and restored stack. Keep the fixture source,
non-status cases, and `size`/`speed` expectations. Discarding the tested
continuation removes the added entry assumption and relocation.

The publication performance review found one required direct closure per
`balanced` build and no duplicate assembly or publication. Skip the
returned-local trial when there is no proved destination, and retain only
stage and diagnostics from a rejected direct build. The independent
publication correctness review found an outdated canonical-reuse
implementation assertion. It passes with separate optimized and balanced
expectations and was independently rechecked. The unused-parameter debug
implementation test now compares the balanced debug ranges and ABI locations
against explicit `none` and keeps the optimized entry anchor checks.

#### Ordinary linkage checkpoint

The revised host test rejected the missing `JSR` in the continuation
experiment, while direct image equality passed. Both revised VICE status
cases independently rejected the experiment at receiver entry (`$F6` instead
of `$F4`). The entire machine experiment was then removed, including its
machine-only tests; those files match `fdc80510` exactly. RV-001 (entry) and
SF-003 (relocation) are closed by removing the code that introduced them.

| Targeted evidence | Result |
|---|---|
| Static | Build 4/4, typecheck 7/7, `git diff --check` clean. Three touched tests already had whole-file Prettier drift at `fdc80510`; no unrelated reformatting. |
| Compiler | 91 selector/path cases, five canonical fallback/returned-object cases, eight debug cases and six optimization-fact checks passed. |
| Public host | 60 selection/publication cases and a 12-case final check of status, publication and counted-path evidence passed. |
| Serial VICE | 28 passed: both status witnesses, interim and alias behavior, call/return linkage and ordered counted writes. VICE-verified / hardware-unverified. |
| Scope | Exactly 34 approved existing specifications changed. The three status sources, frozen language specification and `size`/`speed` status expectations are preserved. |

`none` and `balanced` again produce a byte-identical 685-byte PRG (SHA-256
`8554623517f5b9e2f8ef94f9a3eb61856ca5bb08b8d8e9ac7dcc2bb5901818eb`),
with 683 loaded bytes, 926 accounted cycles, 0 zero-page bytes, 736 resident
bytes and 3 hardware-stack bytes. At `S=$F4`, `PHP` saves the incoming
flags to `$01F4`. The source reads the distinct return-link byte at `$01F6`
and publishes it at `$C122`. The optimized 682-byte PRG is unchanged.

This is the scoped local checkpoint for T-328. The user-authorized combined
full gate ran on the T-327 candidate and stopped on its
[size-selection regression](../crossing-cycle-selection/99-execution-plan.md#full-gate-failure-real-duplicate-startup-recipes-def-26)
before full VICE began. After DEF-26 was resolved, the approved
[fresh combined gate](../crossing-cycle-selection/99-execution-plan.md#combined-verification)
passed: 14,992 passed, six skipped and no failures.
