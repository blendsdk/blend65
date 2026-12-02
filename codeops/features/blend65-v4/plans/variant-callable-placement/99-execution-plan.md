# T-301: Check split callable frame homes before publication

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Implements**: blend65-v4/T-301
> **Baseline**: `411f7bc6`
> **Progress**: 4/4 tasks (100%)
> **Reasoning**: high — placing a callable in one interrupt variant cannot justify a call in another

## Objective

Implement the approved [AR-P2](../v1-release-baseline/00-ambiguity-register.md#ar-p2-runtime--proved-callable-overlap-in-a-helper-with-multiple-homes)
slice of #164. When a constant write in a body reaches its live callable bytes
in a selected execution variant, reject with E10277 at the consuming indirect
call. A disjoint write, a captured target read before the write, or a complete
typed restoration before the target read retains its existing behavior.

[Finite target proof](../../../../../spec/06-functions.md#43-finite-target-proof)
and [memory access](../../../../../spec/12-intrinsics.md#31-memory-access) govern
the behavior. An expert expects the same evaluation order as calling a loaded
function pointer in C, with Blend65’s additional finite-target check. An opaque
runtime address, cross-body/interrupt interference, restoration policy beyond
the existing typed operations, and a new allocation policy are separate work.

## Smallest viable design

Keep the current single-home and global check. Match a split binding to the
final re-closed home by request identity in its own storage namespace (source
owner, domain and activation root where used). Use the same namespace rules as
lowering; an IRQ context can carry an activation root even when the legacy ABI
uses a rootless home. Replay operations and incoming edges on each reached path.
The existing ordered vector walk keeps the selected install, predecessor and
interrupt mask together. A final-placement observer starts at actual source
roots, follows selected instruction boundaries and preserves known scalar
arguments per invocation. A same-body literal write can update or invalidate
those argument facts at the chosen parameter home. Code retained for
address-taking and the conservative stack-budget walk do not establish an
invocation. The observer does not change emission, allocation or interrupt
admission.

Reuse the existing byte-range and typed-restore primitives. Carry affected
evaluated targets and typed copies alongside scalar and vector facts on each
path. A typed overwrite clears old provenance, and a proved bounds failure
ends that path. The whole-program function-target resolver stays closed.
Join failed call verdicts only. The validator uses the final candidate it already
receives on canonical, optional and late-publication routes. No new runtime
instructions, homes, allocation retry, public API or frozen oracle edits.

Independent SFA/ABI design challenge found three required safeguards: join
the actual ABI namespace even in `none`, trim nonreturning incoming routes,
and keep typed restores out of the global monotone target map. Existing
correctness, SFA/ABI and platform roles cover the scoped production review;
the machine-code lens checks accepted artifact identity. No new agent role
is needed. Authority: qualified expert `2.0.4` at
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, *Final Storage Closure* and
*Interrupt-route completion gate*; `MOS-PGM-1976`, `CBM-C64-PRG-1982`.

## Tasks

- [x] Freeze new host oracles: discover separate main and IRQ homes; disjoint and definite typed restore pass; proved overlap and partial-byte controls reject at the call. On `411f7bc6`, the exact host oracle ran 9 RED (invalid programs accepted) and one passing typed restoration. The separate disjoint PAL/6581 VICE oracle ran and passed, observing foreground 37, IRQ 11, both stored bytes, and the original IRQ vector.
- [x] Implement the context-specific final proof without widening the existing source closure. The selected vector walk supplies invocation-specific reachability. Candidate selection and publication use the existing final representation check.
- [x] Verify and independently review the exact candidate. The original host oracle passes 10/10, the two additional implementation files pass 43/43, and all 18 selected VICE tests execute and pass. Correctness, SFA/ABI, platform and emitted-code reviews cleared the scoped findings. Twelve accepted PRGs match the baseline in all four goals.
- [x] Record the bounded result in the [correctness queue](../v1-release-baseline/07-correctness-queue.md) and roadmap at the green local checkpoint.

**Task verify:** `yarn build`; `yarn typecheck`; directed compiler semantic and
final callable service tests; `vitest.integration.config.ts` for
`test/rd04/variant-callable-placement.spec.test.ts`,
`test/rd04/variant-callable-reachability.impl.test.ts`,
`test/rd04/variant-callable-correlation.impl.test.ts`, and the existing frame
and global callable checks; `vitest.vice.config.ts` for
`test/rd05/variant-callable-placement-vice.spec.test.ts` and the affected IRQ
journey. The VICE fixture exercises only disjoint accepted behavior. The full
release gate remains owned by T-300.

Frozen host oracle SHA-256:
`e874a734e26315c536cfc5d287525471e41c298e32946212995b3a558599fefd`.
Frozen VICE oracle SHA-256:
`f7ec155f90ad033a37294b4ae32883ee45b40e4c2827ca055871dc963b602e37`.
Baseline verification used the selected per-tier Vitest configurations above
with `BLEND65_TEST_WORKERS=1` and `--reporter=verbose`. The failing host fixtures
were never executed.

The final checkpoint passed build, typecheck, 678 compiler semantic/storage
and service cases, 33 package-boundary cases, 374 root integration cases,
and 18 serial VICE cases: 1,103 tests. The fresh accepted PRGs retained all
12 baseline hashes. See [review findings and artifact identities](05-findings.md).
