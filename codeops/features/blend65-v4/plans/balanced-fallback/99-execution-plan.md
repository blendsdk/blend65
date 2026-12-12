# Task T-328: Compare balanced output with direct lowering

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Progress**: 2/4 tasks (50%)
> **Reasoning**: xhigh — default compiler output, direct resource failure and evidence identity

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
- [!] T-328.3 After the output exceptions clear, independently freeze publication specifications and show RED. Reuse direct lowering, handle rejected and empty frontiers, check linked outputs and affected mode users. Blocked: DEF-23, see [publication boundary](#publication-boundary).
- [ ] T-328.4 Review, verify public ACME and serial VICE witnesses, reconcile impact and commit only a green checkpoint.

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
Use impact probes before broadening; stop on a new oracle conflict or
before an unavoidable full gate. No release claim.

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

These are lower bounds on impact. The service change reaches implicit
`balanced` callers too. Preserve optimization-specific oracles under a mode
that actually exercises the optimized form, checking direct fallback separately.
Do not silently expand the four approved exceptions or weaken behavior checks.
The production default now crosses independently pinned allocation, call,
loop, safety and runtime contracts. A completion gate for that change
cannot be bounded to these fixtures. Pause before the required full gate
per user direction. The selector checkpoint does not change the default
baseline or qualify that broader change.
